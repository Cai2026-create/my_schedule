/** 内存仓库：与 SQLite 仓库保持同一套语义，测试与降级用。 */

import { DomainError } from "../core/errors.ts";
import type {
  EventRecord,
  EventWithReminders,
  ReminderRecord,
} from "../core/model.ts";
import { matchesFilter } from "../core/query.ts";
import { isInWindow } from "../core/time.ts";
import type {
  DueReminder,
  EventRepository,
  RepositoryCounts,
  SearchQuery,
  SearchResult,
  WindowQuery,
} from "../ports/repository.ts";

interface StoredEvent {
  event: EventRecord;
  reminders: ReminderRecord[];
}

function cloneEvent(event: EventRecord): EventRecord {
  return { ...event };
}

function cloneReminder(reminder: ReminderRecord): ReminderRecord {
  return { ...reminder };
}

function compareEvents(a: EventRecord, b: EventRecord): number {
  if (a.startAt !== b.startAt) return a.startAt - b.startAt;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class MemoryEventRepository implements EventRepository {
  private readonly events = new Map<string, StoredEvent>();

  async init(): Promise<void> {}

  async close(): Promise<void> {
    this.events.clear();
  }

  async create(event: EventRecord, reminders: ReminderRecord[]): Promise<void> {
    if (this.events.has(event.id)) {
      throw new DomainError("CONFLICT", `事件已存在: ${event.id}`);
    }
    this.assertReminderIdsFree(event.id, reminders);
    this.events.set(event.id, {
      event: cloneEvent(event),
      reminders: reminders.map(cloneReminder),
    });
  }

  /** 与 SQLite 的主键约束保持一致：提醒 id 全局唯一。 */
  private assertReminderIdsFree(
    ownerId: string,
    reminders: readonly ReminderRecord[],
  ): void {
    const seen = new Set<string>();
    for (const reminder of reminders) {
      if (seen.has(reminder.id)) {
        throw new DomainError("CONFLICT", `提醒 id 重复: ${reminder.id}`);
      }
      seen.add(reminder.id);
      for (const [eventId, stored] of this.events) {
        if (eventId === ownerId) continue;
        if (stored.reminders.some((item) => item.id === reminder.id)) {
          throw new DomainError(
            "CONFLICT",
            `提醒 id 已被事件 ${eventId} 使用: ${reminder.id}`,
          );
        }
      }
    }
  }

  async update(event: EventRecord, reminders: ReminderRecord[]): Promise<void> {
    if (!this.events.has(event.id)) {
      throw new Error(`事件不存在: ${event.id}`);
    }
    this.assertReminderIdsFree(event.id, reminders);
    this.events.set(event.id, {
      event: cloneEvent(event),
      reminders: reminders.map(cloneReminder),
    });
  }

  async get(id: string): Promise<EventWithReminders | null> {
    const stored = this.events.get(id);
    if (!stored) return null;
    return {
      event: cloneEvent(stored.event),
      reminders: stored.reminders.map(cloneReminder),
    };
  }

  async listWindow(query: WindowQuery): Promise<EventWithReminders[]> {
    const result: EventWithReminders[] = [];
    for (const stored of this.events.values()) {
      if (stored.event.deletedAt !== null) continue;
      if (!isInWindow(stored.event, query.from, query.to)) continue;
      if (!matchesFilter(stored.event, query.filter)) continue;
      result.push(this.snapshot(stored));
    }
    return result.sort((a, b) => compareEvents(a.event, b.event));
  }

  async search(query: SearchQuery): Promise<SearchResult> {
    const filter = { ...query.filter, keyword: query.keyword };
    const matched: EventWithReminders[] = [];
    for (const stored of this.events.values()) {
      if (stored.event.deletedAt !== null) continue;
      if (!matchesFilter(stored.event, filter)) continue;
      matched.push(this.snapshot(stored));
    }
    matched.sort((a, b) => compareEvents(a.event, b.event));
    const items = matched.slice(query.offset, query.offset + query.limit);
    return { items, total: matched.length };
  }

  async listAll(includeDeleted: boolean): Promise<EventWithReminders[]> {
    const result: EventWithReminders[] = [];
    for (const stored of this.events.values()) {
      if (!includeDeleted && stored.event.deletedAt !== null) continue;
      result.push(this.snapshot(stored));
    }
    return result.sort((a, b) => compareEvents(a.event, b.event));
  }

  async listDueReminders(now: number): Promise<DueReminder[]> {
    const due: DueReminder[] = [];
    for (const stored of this.events.values()) {
      if (stored.event.deletedAt !== null) continue;
      if (stored.event.status !== "todo") continue;
      for (const reminder of stored.reminders) {
        if (reminder.firedAt !== null) continue;
        if (reminder.fireAt > now) continue;
        due.push({
          reminder: cloneReminder(reminder),
          event: cloneEvent(stored.event),
        });
      }
    }
    return due.sort((a, b) => a.reminder.fireAt - b.reminder.fireAt);
  }

  async markReminderFired(
    reminderId: string,
    firedAt: number,
    missed: boolean,
  ): Promise<void> {
    for (const stored of this.events.values()) {
      const reminder = stored.reminders.find((r) => r.id === reminderId);
      if (reminder) {
        reminder.firedAt = firedAt;
        reminder.missed = missed;
        return;
      }
    }
    throw new Error(`提醒不存在: ${reminderId}`);
  }

  async listCompletedBefore(cutoff: number): Promise<EventWithReminders[]> {
    const result: EventWithReminders[] = [];
    for (const stored of this.events.values()) {
      const { event } = stored;
      if (event.deletedAt !== null) continue;
      if (event.status !== "done" || event.completedAt === null) continue;
      if (event.completedAt >= cutoff) continue;
      result.push(this.snapshot(stored));
    }
    return result.sort((a, b) => compareEvents(a.event, b.event));
  }

  async listDeletedBefore(cutoff: number): Promise<EventWithReminders[]> {
    const result: EventWithReminders[] = [];
    for (const stored of this.events.values()) {
      const { event } = stored;
      if (event.deletedAt === null || event.deletedAt >= cutoff) continue;
      result.push(this.snapshot(stored));
    }
    return result.sort((a, b) => compareEvents(a.event, b.event));
  }

  async hardDelete(ids: readonly string[]): Promise<number> {
    let deleted = 0;
    for (const id of ids) {
      if (this.events.delete(id)) deleted += 1;
    }
    return deleted;
  }

  async counts(): Promise<RepositoryCounts> {
    let live = 0;
    let done = 0;
    let deleted = 0;
    for (const { event } of this.events.values()) {
      if (event.deletedAt !== null) {
        deleted += 1;
      } else {
        live += 1;
        if (event.status === "done") done += 1;
      }
    }
    return { live, done, deleted };
  }

  async vacuum(): Promise<void> {}

  private snapshot(stored: StoredEvent): EventWithReminders {
    return {
      event: cloneEvent(stored.event),
      reminders: stored.reminders.map(cloneReminder),
    };
  }
}
