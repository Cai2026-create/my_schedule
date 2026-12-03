/** 议程用例：周视图与任意时间窗口（未来 30 天复用 listRange）。 */

import { DomainError } from "../core/errors.ts";
import {
  DEFAULT_FILTER,
  type EventFilter,
  type EventRecord,
  type EventWithReminders,
  type ReminderRecord,
} from "../core/model.ts";
import { isOverdue } from "../core/rules.ts";
import { normalizeFilter } from "../core/query.ts";
import {
  effectiveEnd,
  weekWindow,
  type TimeWindow,
} from "../core/time.ts";
import type { Clock } from "../ports/clock.ts";
import type { EventRepository } from "../ports/repository.ts";

export interface AgendaItem {
  event: EventRecord;
  reminders: ReminderRecord[];
  /** 有效结束时刻（时间点事件 = 开始时刻）。 */
  effectiveEnd: number;
  overdue: boolean;
  /** 距开始还有多久（可为负）。 */
  startsInMs: number;
}

export class AgendaService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;

  constructor(repo: EventRepository, clock: Clock) {
    this.repo = repo;
    this.clock = clock;
  }

  /** 所在自然周（周一 00:00 起）。 */
  async listWeek(
    anchor: number,
    filter: EventFilter = DEFAULT_FILTER,
  ): Promise<AgendaItem[]> {
    return this.listWindow(weekWindow(anchor), filter);
  }

  /** 任意半开窗口 [from, to)。 */
  async listWindow(
    window: TimeWindow,
    filter: EventFilter = DEFAULT_FILTER,
  ): Promise<AgendaItem[]> {
    if (!Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.to)) {
      throw new DomainError("VALIDATION", "时间窗口无效");
    }
    if (window.from >= window.to) {
      throw new DomainError("VALIDATION", "时间窗口的结束必须晚于开始");
    }
    const rows = await this.repo.listWindow({
      from: window.from,
      to: window.to,
      filter: normalizeFilter(filter),
    });
    return rows.map((row) => this.toItem(row));
  }

  private toItem(row: EventWithReminders): AgendaItem {
    const now = this.clock.now();
    return {
      ...row,
      effectiveEnd: effectiveEnd(row.event),
      overdue: isOverdue(row.event, now),
      startsInMs: row.event.startAt - now,
    };
  }
}
