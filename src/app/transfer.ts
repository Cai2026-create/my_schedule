/** 导入导出用例：merge（按 id + updatedAt）/ append（全部新建）/ replace（先清空）。 */

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DomainError } from "../core/errors.ts";
import type {
  EventRecord,
  EventWithReminders,
  ReminderRecord,
} from "../core/model.ts";
import type { Clock } from "../ports/clock.ts";
import type { DecodedEvent, EventCodec, ExportDocument } from "../ports/codec.ts";
import type { Logger } from "../ports/logger.ts";
import type { EventRepository } from "../ports/repository.ts";

export type ImportMode = "merge" | "append" | "replace";

export interface ImportFailure {
  index: number;
  message: string;
}

export interface ImportResult {
  mode: ImportMode;
  imported: number;
  skipped: number;
  /** replace 模式下清掉的事件数。 */
  deleted: number;
  backupPath: string | null;
  failures: ImportFailure[];
}

export interface ImportOptions {
  /** replace 前自动备份的目录；不填则不备份（危险）。 */
  backupDir?: string;
}

export interface ExportResult {
  path: string;
  count: number;
}

export interface TransferServiceOptions {
  newId?: () => string;
}

function fileStamp(ts: number): string {
  return new Date(ts).toISOString().replace(/[:.]/g, "-");
}

export class TransferService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly codec: EventCodec;
  private readonly newId: () => string;

  constructor(
    repo: EventRepository,
    clock: Clock,
    logger: Logger,
    codec: EventCodec,
    options: TransferServiceOptions = {},
  ) {
    this.repo = repo;
    this.clock = clock;
    this.logger = logger.child("transfer");
    this.codec = codec;
    this.newId = options.newId ?? randomUUID;
  }

  async exportDocument(includeDeleted = false): Promise<ExportDocument> {
    const items = await this.repo.listAll(includeDeleted);
    return this.codec.encode(items, this.clock.now());
  }

  async exportToFile(
    filePath: string,
    includeDeleted = false,
  ): Promise<ExportResult> {
    const document = await this.exportDocument(includeDeleted);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, this.codec.stringify(document), "utf8");
    this.logger.info("transfer.exported", {
      path: filePath,
      count: document.events.length,
      includeDeleted,
    });
    return { path: filePath, count: document.events.length };
  }

  async import(
    text: string,
    mode: ImportMode = "merge",
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    if (mode !== "merge" && mode !== "append" && mode !== "replace") {
      throw new DomainError("VALIDATION", `未知导入模式: ${String(mode)}`);
    }
    const decoded = this.codec.decode(text);
    const now = this.clock.now();
    const failures: ImportFailure[] = decoded.errors.map((error) => ({
      index: error.index,
      message: error.message,
    }));

    let deleted = 0;
    let backupPath: string | null = null;

    if (mode === "replace") {
      const all = await this.repo.listAll(true);
      if (options.backupDir && all.length > 0) {
        backupPath = join(
          options.backupDir,
          `before-import-${fileStamp(now)}.json`,
        );
        mkdirSync(options.backupDir, { recursive: true });
        writeFileSync(
          backupPath,
          this.codec.stringify(this.codec.encode(all, now)),
          "utf8",
        );
      }
      deleted = await this.repo.hardDelete(all.map((item) => item.event.id));
    }

    let imported = 0;
    let skipped = 0;

    for (let index = 0; index < decoded.events.length; index += 1) {
      const item = decoded.events[index];
      try {
        if (mode === "append") {
          await this.repo.create(
            ...this.recordOf(item, now, { forceNewIds: true, touch: true }),
          );
          imported += 1;
          continue;
        }

        if (mode === "replace") {
          await this.repo.create(
            ...this.recordOf(item, now, { forceNewIds: false, touch: false }),
          );
          imported += 1;
          continue;
        }

        // merge
        if (!item.id) {
          await this.repo.create(
            ...this.recordOf(item, now, { forceNewIds: true, touch: true }),
          );
          imported += 1;
          continue;
        }
        const existing = await this.repo.get(item.id);
        if (!existing) {
          await this.repo.create(
            ...this.recordOf(item, now, { forceNewIds: false, touch: false }),
          );
          imported += 1;
          continue;
        }
        const [record, recordReminders] = this.recordOf(item, now, {
          forceNewIds: false,
          touch: false,
        });
        if (existing.event.updatedAt >= record.updatedAt) {
          skipped += 1;
          continue;
        }
        await this.repo.update(record, recordReminders);
        imported += 1;
      } catch (error) {
        failures.push({
          index,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.logger.info("transfer.imported", {
      mode,
      imported,
      skipped,
      deleted,
      failures: failures.length,
      backupPath,
    });

    return { mode, imported, skipped, deleted, backupPath, failures };
  }

  private recordOf(
    item: DecodedEvent,
    now: number,
    options: { forceNewIds: boolean; touch: boolean },
  ): [EventRecord, ReminderRecord[]] {
    const eventId =
      options.forceNewIds || !item.id ? this.newId() : item.id;
    const createdAt = item.createdAt > 0 ? item.createdAt : now;
    // 源数据里的最后更新时间；append 会重写 updatedAt，但完成时间不能用“导入时刻”冒充。
    const sourceUpdatedAt =
      item.updatedAt > 0 ? item.updatedAt : item.createdAt > 0 ? item.createdAt : now;
    const updatedAt = options.touch ? now : sourceUpdatedAt;

    const event: EventRecord = {
      id: eventId,
      title: item.title,
      description: item.description,
      startAt: item.startAt,
      endAt: item.endAt,
      important: item.important,
      status: item.status,
      // done 必须有 completedAt，否则永远进不了归档清理；缺失时回填源数据的 updatedAt。
      completedAt:
        item.status === "done"
          ? (item.completedAt ?? sourceUpdatedAt)
          : item.completedAt,
      deletedAt: item.deletedAt,
      createdAt,
      updatedAt,
    };

    const reminders: ReminderRecord[] = item.reminders.map((reminder) => ({
      id:
        options.forceNewIds || !reminder.id ? this.newId() : reminder.id,
      eventId,
      kind: reminder.kind,
      offsetMinutes: reminder.offsetMinutes,
      dayOffset: reminder.dayOffset,
      timeOfDay: reminder.timeOfDay,
      fireAt: reminder.fireAt,
      firedAt: reminder.firedAt,
      // 导入时已过期且从未投递的提醒标记为 missed，避免立刻弹出旧提醒。
      missed:
        reminder.firedAt === null && reminder.fireAt < now
          ? true
          : reminder.missed,
    }));

    return [event, reminders];
  }
}
