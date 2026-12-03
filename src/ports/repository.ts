/** 仓库端口：领域层只认这个接口，具体是 SQLite 还是内存由适配器决定。 */

import type {
  EventFilter,
  EventRecord,
  EventWithReminders,
  ReminderRecord,
} from "../core/model.ts";

export interface WindowQuery {
  from: number;
  to: number;
  filter: EventFilter;
}

export interface SearchQuery {
  keyword: string;
  filter: EventFilter;
  limit: number;
  offset: number;
}

export interface SearchResult {
  items: EventWithReminders[];
  total: number;
}

export interface DueReminder {
  reminder: ReminderRecord;
  event: EventRecord;
}

export interface RepositoryCounts {
  /** 未删除的事件总数（含已完成）。 */
  live: number;
  /** 已完成且未删除。 */
  done: number;
  /** 回收站中。 */
  deleted: number;
}

export interface EventRepository {
  init(): Promise<void>;
  close(): Promise<void>;

  create(event: EventRecord, reminders: ReminderRecord[]): Promise<void>;
  /** 全量替换该事件的提醒（先删后插）。 */
  update(event: EventRecord, reminders: ReminderRecord[]): Promise<void>;
  get(id: string): Promise<EventWithReminders | null>;

  listWindow(query: WindowQuery): Promise<EventWithReminders[]>;
  search(query: SearchQuery): Promise<SearchResult>;
  listAll(includeDeleted: boolean): Promise<EventWithReminders[]>;

  /** 到期待处理提醒：fireAt <= now、未投递、事件未删且未完成。 */
  listDueReminders(now: number): Promise<DueReminder[]>;
  markReminderFired(
    reminderId: string,
    firedAt: number,
    missed: boolean,
  ): Promise<void>;

  /** 已完成且 completedAt < cutoff，用于归档预览/清理。 */
  listCompletedBefore(cutoff: number): Promise<EventWithReminders[]>;
  /** 回收站中且 deletedAt < cutoff。 */
  listDeletedBefore(cutoff: number): Promise<EventWithReminders[]>;

  /** 硬删除（级联删除提醒），返回删除的事件数。 */
  hardDelete(ids: readonly string[]): Promise<number>;

  counts(): Promise<RepositoryCounts>;
  /** 真正释放磁盘空间（SQLite 的 DELETE 不会缩小文件）。 */
  vacuum(): Promise<void>;
}
