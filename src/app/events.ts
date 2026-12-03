/** 事件用例：创建、修改、完成/撤回、软删除/恢复。 */

import { randomUUID } from "node:crypto";
import { DomainError } from "../core/errors.ts";
import type {
  EventInput,
  EventPatch,
  EventRecord,
  EventStatus,
  EventWithReminders,
  ReminderInput,
  ReminderRecord,
} from "../core/model.ts";
import {
  applyStatus,
  hasOwn,
  mergeEventFields,
  normalizeEventFields,
  normalizeReminder,
} from "../core/rules.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import type { EventRepository } from "../ports/repository.ts";

export interface EventServiceOptions {
  newId?: () => string;
}

export class EventService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly newId: () => string;

  constructor(
    repo: EventRepository,
    clock: Clock,
    logger: Logger,
    options: EventServiceOptions = {},
  ) {
    this.repo = repo;
    this.clock = clock;
    this.logger = logger.child("events");
    this.newId = options.newId ?? randomUUID;
  }

  async create(input: EventInput): Promise<EventWithReminders> {
    const now = this.clock.now();
    const fields = normalizeEventFields(input);
    const eventId = this.newId();
    const reminders = (input.reminders ?? []).map((reminder) =>
      this.makeReminder(eventId, reminder, fields.startAt, now),
    );
    const event: EventRecord = {
      id: eventId,
      ...fields,
      status: "todo",
      completedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.create(event, reminders);
    this.logger.info("event.created", {
      eventId,
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      important: event.important,
      reminderCount: reminders.length,
    });
    return { event, reminders };
  }

  async update(id: string, patch: EventPatch): Promise<EventWithReminders> {
    const current = await this.require(id);
    const now = this.clock.now();
    const fields = normalizeEventFields(
      mergeEventFields(current.event, patch),
    );

    let reminders: ReminderRecord[];
    if (hasOwn(patch, "reminders")) {
      reminders = (patch.reminders ?? []).map((reminder) =>
        this.makeReminder(id, reminder, fields.startAt, now),
      );
    } else {
      reminders = current.reminders.map((reminder) =>
        this.rebaseReminder(reminder, fields.startAt, now),
      );
    }

    const event: EventRecord = {
      ...current.event,
      ...fields,
      updatedAt: now,
    };
    await this.repo.update(event, reminders);
    this.logger.info("event.updated", {
      eventId: id,
      startAt: event.startAt,
      endAt: event.endAt,
      important: event.important,
      reminderCount: reminders.length,
    });
    return { event, reminders };
  }

  async setStatus(
    id: string,
    status: EventStatus,
  ): Promise<EventWithReminders> {
    const current = await this.require(id);
    if (current.event.status === status) {
      return current;
    }
    const now = this.clock.now();
    const event = applyStatus(current.event, status, now);
    await this.repo.update(event, current.reminders);
    this.logger.info("event.status", {
      eventId: id,
      status,
      completedAt: event.completedAt,
    });
    return { event, reminders: current.reminders };
  }

  async complete(id: string): Promise<EventWithReminders> {
    return this.setStatus(id, "done");
  }

  async reopen(id: string): Promise<EventWithReminders> {
    return this.setStatus(id, "todo");
  }

  /** 软删除：进回收站，可恢复。 */
  async softDelete(id: string): Promise<EventWithReminders> {
    const current = await this.require(id);
    if (current.event.deletedAt !== null) {
      return current;
    }
    const now = this.clock.now();
    const event: EventRecord = {
      ...current.event,
      deletedAt: now,
      updatedAt: now,
    };
    await this.repo.update(event, current.reminders);
    this.logger.info("event.soft_deleted", { eventId: id });
    return { event, reminders: current.reminders };
  }

  async restore(id: string): Promise<EventWithReminders> {
    const current = await this.require(id, true);
    if (current.event.deletedAt === null) {
      return current;
    }
    const now = this.clock.now();
    const event: EventRecord = {
      ...current.event,
      deletedAt: null,
      updatedAt: now,
    };
    await this.repo.update(event, current.reminders);
    this.logger.info("event.restored", { eventId: id });
    return { event, reminders: current.reminders };
  }

  async get(id: string): Promise<EventWithReminders> {
    return this.require(id, true);
  }

  private async require(
    id: string,
    allowDeleted = false,
  ): Promise<EventWithReminders> {
    const found = await this.repo.get(id);
    if (!found) {
      throw new DomainError("NOT_FOUND", "日程不存在");
    }
    if (!allowDeleted && found.event.deletedAt !== null) {
      throw new DomainError("DELETED", "日程在回收站中，请先恢复");
    }
    return found;
  }

  private makeReminder(
    eventId: string,
    input: ReminderInput,
    startAt: number,
    now: number,
  ): ReminderRecord {
    const normalized = normalizeReminder(input, startAt);
    return {
      id: this.newId(),
      eventId,
      ...normalized,
      firedAt: null,
      // 严格早于 now 才算错过；恰好等于 now 仍应投递。
      missed: normalized.fireAt < now,
    };
  }

  /** 事件时间变化后重算提醒；时间没变则原样保留（避免重复提醒）。 */
  private rebaseReminder(
    reminder: ReminderRecord,
    startAt: number,
    now: number,
  ): ReminderRecord {
    const normalized = normalizeReminder(
      {
        kind: reminder.kind,
        offsetMinutes: reminder.offsetMinutes,
        dayOffset: reminder.dayOffset,
        timeOfDay: reminder.timeOfDay,
      },
      startAt,
    );
    if (normalized.fireAt === reminder.fireAt) {
      return reminder;
    }
    if (normalized.fireAt > now) {
      // 挪到未来：重新武装
      return {
        ...reminder,
        fireAt: normalized.fireAt,
        firedAt: null,
        missed: false,
      };
    }
    if (reminder.firedAt !== null) {
      // 已经投递过，只更新时间，不重复打扰
      return { ...reminder, fireAt: normalized.fireAt };
    }
    // 新时刻已过且从未投递：不补发，等补报窗口汇总
    return { ...reminder, fireAt: normalized.fireAt, missed: true };
  }
}
