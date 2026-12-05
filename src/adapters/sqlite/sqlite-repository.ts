/**
 * SQLite 仓库（node:sqlite，零第三方依赖）。
 *
 * 设计要点：
 * - 查询直接用 SQL 过滤，绝不把全表读进内存；
 * - 时间窗口用半开区间谓词，跨天事件不会漏；
 * - 提醒与事件同事务写入，删除事件级联删提醒。
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../core/errors.ts";
import type {
  EventFilter,
  EventRecord,
  EventWithReminders,
  ReminderRecord,
} from "../../core/model.ts";
import { escapeLikePattern, normalizeKeyword } from "../../core/query.ts";
import type {
  DueReminder,
  EventRepository,
  RepositoryCounts,
  SearchQuery,
  SearchResult,
  WindowQuery,
} from "../../ports/repository.ts";

type SqlValue = string | number | null;
type Row = Record<string, unknown>;

const SCHEMA_URL = new URL(
  "../../../db/migrations/001_init.sql",
  import.meta.url,
);

const INSERT_EVENT_SQL = `
INSERT INTO events (
  id, title, description, start_at, end_at, important, status,
  completed_at, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const UPDATE_EVENT_SQL = `
UPDATE events SET
  title = ?, description = ?, start_at = ?, end_at = ?, important = ?,
  status = ?, completed_at = ?, deleted_at = ?, created_at = ?, updated_at = ?
WHERE id = ?
`;

const INSERT_REMINDER_SQL = `
INSERT INTO reminders (
  id, event_id, kind, offset_minutes, day_offset, time_of_day,
  fire_at, fired_at, missed
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return Number(value);
}

function rowToEvent(row: Row): EventRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    description: String(row.description ?? ""),
    startAt: Number(row.start_at),
    endAt: nullableNumber(row.end_at),
    important: Number(row.important) === 1,
    status: row.status === "done" ? "done" : "todo",
    completedAt: nullableNumber(row.completed_at),
    deletedAt: nullableNumber(row.deleted_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToReminder(row: Row, prefix = ""): ReminderRecord {
  const read = (name: string): unknown => row[`${prefix}${name}`];
  return {
    id: String(read("id")),
    eventId: String(read("event_id")),
    kind: read("kind") === "absolute" ? "absolute" : "relative",
    offsetMinutes: nullableNumber(read("offset_minutes")),
    dayOffset: nullableNumber(read("day_offset")),
    timeOfDay: read("time_of_day") === null ? null : String(read("time_of_day")),
    fireAt: Number(read("fire_at")),
    firedAt: nullableNumber(read("fired_at")),
    missed: Number(read("missed")) === 1,
  };
}

export class SqliteEventRepository implements EventRepository {
  private readonly path: string;
  private db: DatabaseSync | null = null;

  constructor(path: string) {
    this.path = path;
  }

  async init(): Promise<void> {
    if (this.db) return;
    const target = this.path === ":memory:" ? ":memory:" : resolve(this.path);
    if (target !== ":memory:") {
      mkdirSync(dirname(target), { recursive: true });
    }
    const db = new DatabaseSync(target);
    db.exec("PRAGMA foreign_keys = ON");
    if (target !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL");
    }
    // SQLite 内置 LIKE 只折叠 ASCII；用 JS 的 toLowerCase 保证与内存仓库一致的 Unicode 大小写语义。
    db.function("casefold", { deterministic: true }, (value: unknown) =>
      typeof value === "string" ? value.toLowerCase() : value,
    );
    db.exec(readFileSync(SCHEMA_URL, "utf8"));
    this.db = db;
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async create(event: EventRecord, reminders: ReminderRecord[]): Promise<void> {
    this.write(() => {
      this.connection()
        .prepare(INSERT_EVENT_SQL)
        .run(...eventParams(event));
      for (const reminder of reminders) {
        this.insertReminder(reminder);
      }
    });
  }

  async update(event: EventRecord, reminders: ReminderRecord[]): Promise<void> {
    this.write(() => {
      const result = this.connection()
        .prepare(UPDATE_EVENT_SQL)
        .run(
          event.title,
          event.description,
          event.startAt,
          event.endAt,
          event.important ? 1 : 0,
          event.status,
          event.completedAt,
          event.deletedAt,
          event.createdAt,
          event.updatedAt,
          event.id,
        );
      if (result.changes === 0) {
        throw new Error(`事件不存在: ${event.id}`);
      }
      this.connection()
        .prepare("DELETE FROM reminders WHERE event_id = ?")
        .run(event.id);
      for (const reminder of reminders) {
        this.insertReminder(reminder);
      }
    });
  }

  async get(id: string): Promise<EventWithReminders | null> {
    const row = this.connection()
      .prepare("SELECT * FROM events WHERE id = ?")
      .get(id) as Row | undefined;
    if (!row) return null;
    const event = rowToEvent(row);
    const reminders = this.remindersOf(event.id);
    return { event, reminders };
  }

  async listWindow(query: WindowQuery): Promise<EventWithReminders[]> {
    const filter = this.filterClause(query.filter);
    const sql = `
      SELECT * FROM events
      WHERE deleted_at IS NULL
        AND start_at < ?
        AND (CASE WHEN end_at IS NULL THEN start_at >= ? ELSE end_at > ? END)
        ${filter.sql}
      ORDER BY start_at ASC, created_at ASC, id ASC
    `;
    const rows = this.connection()
      .prepare(sql)
      .all(query.to, query.from, query.from, ...filter.params) as Row[];
    return this.attachReminders(rows.map(rowToEvent));
  }

  async search(query: SearchQuery): Promise<SearchResult> {
    const filter = this.filterClause({ ...query.filter, keyword: query.keyword });
    const where = `WHERE deleted_at IS NULL ${filter.sql}`;
    const totalRow = this.connection()
      .prepare(`SELECT COUNT(*) AS total FROM events ${where}`)
      .get(...filter.params) as Row;
    const rows = this.connection()
      .prepare(
        `SELECT * FROM events ${where}
         ORDER BY start_at ASC, created_at ASC, id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...filter.params, query.limit, query.offset) as Row[];
    return {
      items: await this.attachReminders(rows.map(rowToEvent)),
      total: Number(totalRow.total ?? 0),
    };
  }

  async listAll(includeDeleted: boolean): Promise<EventWithReminders[]> {
    const sql = includeDeleted
      ? "SELECT * FROM events ORDER BY start_at ASC, created_at ASC, id ASC"
      : "SELECT * FROM events WHERE deleted_at IS NULL ORDER BY start_at ASC, created_at ASC, id ASC";
    const rows = this.connection().prepare(sql).all() as Row[];
    return this.attachReminders(rows.map(rowToEvent));
  }

  async listDueReminders(now: number): Promise<DueReminder[]> {
    const rows = this.connection()
      .prepare(
        `SELECT
           r.id AS r_id, r.event_id AS r_event_id, r.kind AS r_kind,
           r.offset_minutes AS r_offset_minutes, r.day_offset AS r_day_offset,
           r.time_of_day AS r_time_of_day, r.fire_at AS r_fire_at,
           r.fired_at AS r_fired_at, r.missed AS r_missed,
           e.*
         FROM reminders r
         JOIN events e ON e.id = r.event_id
         WHERE r.fired_at IS NULL
           AND r.fire_at <= ?
           AND e.deleted_at IS NULL
           AND e.status = 'todo'
         ORDER BY r.fire_at ASC, r.id ASC`,
      )
      .all(now) as Row[];
    return rows.map((row) => ({
      event: rowToEvent(row),
      reminder: rowToReminder(row, "r_"),
    }));
  }

  async markReminderFired(
    reminderId: string,
    firedAt: number,
    missed: boolean,
  ): Promise<void> {
    const result = this.connection()
      .prepare("UPDATE reminders SET fired_at = ?, missed = ? WHERE id = ?")
      .run(firedAt, missed ? 1 : 0, reminderId);
    if (result.changes === 0) {
      throw new Error(`提醒不存在: ${reminderId}`);
    }
  }

  async listCompletedBefore(cutoff: number): Promise<EventWithReminders[]> {
    const rows = this.connection()
      .prepare(
        `SELECT * FROM events
         WHERE deleted_at IS NULL
           AND status = 'done'
           AND completed_at IS NOT NULL
           AND completed_at < ?
         ORDER BY completed_at ASC, id ASC`,
      )
      .all(cutoff) as Row[];
    return this.attachReminders(rows.map(rowToEvent));
  }

  async listDeletedBefore(cutoff: number): Promise<EventWithReminders[]> {
    const rows = this.connection()
      .prepare(
        `SELECT * FROM events
         WHERE deleted_at IS NOT NULL AND deleted_at < ?
         ORDER BY deleted_at ASC, id ASC`,
      )
      .all(cutoff) as Row[];
    return this.attachReminders(rows.map(rowToEvent));
  }

  async hardDelete(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return this.transaction(() => {
      let deleted = 0;
      const statement = this.connection().prepare(
        "DELETE FROM events WHERE id = ?",
      );
      for (const id of ids) {
        deleted += Number(statement.run(id).changes);
      }
      return deleted;
    });
  }

  async counts(): Promise<RepositoryCounts> {
    const row = this.connection()
      .prepare(
        `SELECT
           SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS live,
           SUM(CASE WHEN deleted_at IS NULL AND status = 'done' THEN 1 ELSE 0 END) AS done,
           SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted
         FROM events`,
      )
      .get() as Row;
    return {
      live: Number(row.live ?? 0),
      done: Number(row.done ?? 0),
      deleted: Number(row.deleted ?? 0),
    };
  }

  async vacuum(): Promise<void> {
    this.connection().exec("VACUUM");
  }

  // ---- 内部工具 ----

  private connection(): DatabaseSync {
    if (!this.db) {
      throw new Error("仓库尚未初始化，请先调用 init()");
    }
    return this.db;
  }

  /** 写事务：把 SQLite 约束错误翻译成领域错误，与内存仓库语义一致。 */
  private write(fn: () => void): void {
    try {
      this.transaction(fn);
    } catch (error) {
      if (error instanceof Error) {
        const message = error.message;
        if (/UNIQUE constraint failed: reminders\.id/i.test(message)) {
          throw new DomainError("CONFLICT", "提醒 ID 已存在，不能与其他事件重复");
        }
        if (/UNIQUE constraint failed: events\.id/i.test(message)) {
          throw new DomainError("CONFLICT", "事件 ID 已存在");
        }
        if (/FOREIGN KEY constraint failed/i.test(message)) {
          throw new DomainError("CONFLICT", "提醒关联的事件不存在");
        }
        if (/constraint failed/i.test(message)) {
          throw new DomainError("CONFLICT", `数据冲突: ${message}`);
        }
      }
      throw error;
    }
  }

  private transaction<T>(fn: () => T): T {
    const db = this.connection();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // 回滚失败时保留原始错误
      }
      throw error;
    }
  }

  private insertReminder(reminder: ReminderRecord): void {
    this.connection()
      .prepare(INSERT_REMINDER_SQL)
      .run(
        reminder.id,
        reminder.eventId,
        reminder.kind,
        reminder.offsetMinutes,
        reminder.dayOffset,
        reminder.timeOfDay,
        reminder.fireAt,
        reminder.firedAt,
        reminder.missed ? 1 : 0,
      );
  }

  private remindersOf(eventId: string): ReminderRecord[] {
    const rows = this.connection()
      .prepare(
        "SELECT * FROM reminders WHERE event_id = ? ORDER BY fire_at ASC, id ASC",
      )
      .all(eventId) as Row[];
    return rows.map((row) => rowToReminder(row));
  }

  private async attachReminders(
    events: EventRecord[],
  ): Promise<EventWithReminders[]> {
    if (events.length === 0) return [];
    const placeholders = events.map(() => "?").join(", ");
    const rows = this.connection()
      .prepare(
        `SELECT * FROM reminders
         WHERE event_id IN (${placeholders})
         ORDER BY fire_at ASC, id ASC`,
      )
      .all(...events.map((event) => event.id)) as Row[];
    const byEvent = new Map<string, ReminderRecord[]>();
    for (const row of rows) {
      const reminder = rowToReminder(row);
      const list = byEvent.get(reminder.eventId);
      if (list) {
        list.push(reminder);
      } else {
        byEvent.set(reminder.eventId, [reminder]);
      }
    }
    return events.map((event) => ({
      event,
      reminders: byEvent.get(event.id) ?? [],
    }));
  }

  private filterClause(filter: EventFilter): {
    sql: string;
    params: SqlValue[];
  } {
    let sql = "";
    const params: SqlValue[] = [];
    if (filter.status !== "all") {
      sql += " AND status = ?";
      params.push(filter.status);
    }
    if (filter.importantOnly) {
      sql += " AND important = 1";
    }
    const keyword = normalizeKeyword(filter.keyword);
    if (keyword) {
      const pattern = `%${escapeLikePattern(keyword)}%`;
      sql +=
        " AND (casefold(title) LIKE ? ESCAPE '\\' OR casefold(description) LIKE ? ESCAPE '\\')";
      params.push(pattern, pattern);
    }
    return { sql, params };
  }
}

function eventParams(event: EventRecord): SqlValue[] {
  return [
    event.id,
    event.title,
    event.description,
    event.startAt,
    event.endAt,
    event.important ? 1 : 0,
    event.status,
    event.completedAt,
    event.deletedAt,
    event.createdAt,
    event.updatedAt,
  ];
}
