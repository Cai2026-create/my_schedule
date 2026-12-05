/**
 * 提醒用例：一次 tick 处理三类待办。
 *
 * - delivered：准点或小延迟（<= graceMs）投递；
 * - missed：写入时已过期 / 改时间后错过的，汇总补报一次，不弹单条；
 * - expired：延迟超过 graceMs，只记日志、不打扰。
 *
 * 处理完都会写 firedAt，保证重启/重复 tick 不会重复提醒。
 */

import type { EventRecord, ReminderRecord } from "../core/model.ts";
import { formatLocalDateTime } from "../core/time.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import type { Notifier } from "../ports/notifier.ts";
import type { EventRepository } from "../ports/repository.ts";
import { DEFAULT_CONFIG } from "../config.ts";

export interface ReminderTickResult {
  delivered: ReminderRecord[];
  missed: ReminderRecord[];
  expired: ReminderRecord[];
  /** 本次投递失败的提醒（不写 firedAt，下次 tick 重试）。 */
  failed: ReminderRecord[];
}

export interface ReminderServiceOptions {
  graceMs?: number;
}

export class ReminderService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;
  private readonly notifier: Notifier;
  private readonly logger: Logger;
  private readonly graceMs: number;
  /** 单飞：同一进程内并发 tick 复用同一个 Promise，避免重复投递同一条提醒。 */
  private inFlight: Promise<ReminderTickResult> | null = null;

  constructor(
    repo: EventRepository,
    clock: Clock,
    notifier: Notifier,
    logger: Logger,
    options: ReminderServiceOptions = {},
  ) {
    this.repo = repo;
    this.clock = clock;
    this.notifier = notifier;
    this.logger = logger.child("reminders");
    this.graceMs = options.graceMs ?? DEFAULT_CONFIG.reminderGraceMs;
  }

  tick(): Promise<ReminderTickResult> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runTick().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runTick(): Promise<ReminderTickResult> {
    const now = this.clock.now();
    const pending = await this.repo.listDueReminders(now);
    const result: ReminderTickResult = {
      delivered: [],
      missed: [],
      expired: [],
      failed: [],
    };

    for (const { reminder, event } of pending) {
      // 防御：仓库已按 fire_at 过滤，这里再挡一次，避免未来提醒被提前消耗。
      if (reminder.fireAt > now) continue;
      try {
        const lateBy = now - reminder.fireAt;
        if (!reminder.missed && lateBy <= this.graceMs) {
          await this.notifier.deliver(this.payload(event, reminder));
          await this.repo.markReminderFired(reminder.id, now, false);
          result.delivered.push(reminder);
          this.logger.info("reminder.delivered", {
            eventId: event.id,
            reminderId: reminder.id,
            fireAt: reminder.fireAt,
            lateByMs: lateBy,
          });
          continue;
        }

        if (reminder.missed) {
          await this.repo.markReminderFired(reminder.id, now, true);
          result.missed.push(reminder);
          this.logger.warn("reminder.missed_reported", {
            eventId: event.id,
            reminderId: reminder.id,
            fireAt: reminder.fireAt,
          });
          continue;
        }

        await this.repo.markReminderFired(reminder.id, now, true);
        result.expired.push(reminder);
        this.logger.warn("reminder.expired", {
          eventId: event.id,
          reminderId: reminder.id,
          fireAt: reminder.fireAt,
          lateByMs: lateBy,
        });
      } catch (error) {
        // 单条失败不影响其余提醒；不写 firedAt，下一轮重试。
        result.failed.push(reminder);
        this.logger.error("reminder.failed", {
          eventId: event.id,
          reminderId: reminder.id,
          fireAt: reminder.fireAt,
          err: error,
        });
      }
    }

    return result;
  }

  private payload(event: EventRecord, reminder: ReminderRecord) {
    const when = formatLocalDateTime(event.startAt);
    return {
      title: event.important ? "重要日程提醒" : "日程提醒",
      body:
        event.endAt === null
          ? `截止：${event.title}（${when}）`
          : `${event.title} 将于 ${when} 开始`,
      eventId: event.id,
      reminderId: reminder.id,
      important: event.important,
    };
  }
}
