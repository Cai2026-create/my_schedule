/**
 * 清理用例：已完成归档与回收站，两段式（预览 -> 执行）。
 *
 * 安全约束：非 dryRun 必须配置备份目录；先导出再硬删，最后 VACUUM。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DomainError } from "../core/errors.ts";
import type { EventWithReminders } from "../core/model.ts";
import type { Clock } from "../ports/clock.ts";
import type { EventCodec } from "../ports/codec.ts";
import type { Logger } from "../ports/logger.ts";
import type { EventRepository } from "../ports/repository.ts";

export type PurgeKind = "archive" | "recycle";

export interface PurgePreviewItem {
  id: string;
  title: string;
  /** 归档看 completedAt，回收站看 deletedAt。 */
  at: number;
}

export interface PurgePreview {
  kind: PurgeKind;
  cutoff: number;
  count: number;
  items: PurgePreviewItem[];
}

export interface PurgeResult {
  kind: PurgeKind;
  dryRun: boolean;
  count: number;
  backupPath: string | null;
}

export interface PurgeOptions {
  dryRun?: boolean;
}

export interface MaintenanceServiceOptions {
  /** 永久删除前导出备份的目录。未配置时拒绝执行。 */
  backupDir?: string;
  vacuumAfterPurge?: boolean;
}

const PREVIEW_LIMIT = 50;

function fileStamp(ts: number): string {
  return new Date(ts).toISOString().replace(/[:.]/g, "-");
}

export class MaintenanceService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly codec: EventCodec;
  private readonly backupDir: string | undefined;
  private readonly vacuumAfterPurge: boolean;

  constructor(
    repo: EventRepository,
    clock: Clock,
    logger: Logger,
    codec: EventCodec,
    options: MaintenanceServiceOptions = {},
  ) {
    this.repo = repo;
    this.clock = clock;
    this.logger = logger.child("maintenance");
    this.codec = codec;
    this.backupDir = options.backupDir;
    this.vacuumAfterPurge = options.vacuumAfterPurge ?? true;
  }

  async previewArchive(before: number): Promise<PurgePreview> {
    const items = await this.repo.listCompletedBefore(before);
    return this.preview("archive", before, items);
  }

  async previewRecycle(before: number): Promise<PurgePreview> {
    const items = await this.repo.listDeletedBefore(before);
    return this.preview("recycle", before, items);
  }

  /** 默认 dryRun：调用方必须显式传 { dryRun: false } 才会真删。 */
  async purgeArchive(
    before: number,
    options: PurgeOptions = {},
  ): Promise<PurgeResult> {
    const items = await this.repo.listCompletedBefore(before);
    return this.purge("archive", before, items, options);
  }

  async purgeRecycle(
    before: number,
    options: PurgeOptions = {},
  ): Promise<PurgeResult> {
    const items = await this.repo.listDeletedBefore(before);
    return this.purge("recycle", before, items, options);
  }

  private preview(
    kind: PurgeKind,
    cutoff: number,
    items: readonly EventWithReminders[],
  ): PurgePreview {
    this.assertCutoff(cutoff);
    const previewItems = items.slice(0, PREVIEW_LIMIT).map(({ event }) => ({
      id: event.id,
      title: event.title,
      at: (kind === "archive" ? event.completedAt : event.deletedAt) ?? 0,
    }));
    return { kind, cutoff, count: items.length, items: previewItems };
  }

  private async purge(
    kind: PurgeKind,
    cutoff: number,
    items: readonly EventWithReminders[],
    options: PurgeOptions,
  ): Promise<PurgeResult> {
    this.assertCutoff(cutoff);
    const dryRun = options.dryRun ?? true;
    const now = this.clock.now();

    if (dryRun) {
      this.logger.info("maintenance.purge_previewed", {
        kind,
        cutoff,
        count: items.length,
      });
      return { kind, dryRun: true, count: items.length, backupPath: null };
    }

    if (items.length === 0) {
      // 无事可删：不需要备份目录，也不写备份文件。
      this.logger.info("maintenance.purge_empty", { kind, cutoff });
      return { kind, dryRun: false, count: 0, backupPath: null };
    }

    if (!this.backupDir) {
      throw new DomainError(
        "CONFLICT",
        "未配置备份目录，已拒绝执行永久删除",
      );
    }

    let backupPath: string | null = null;
    {
      backupPath = join(
        this.backupDir,
        `purge-${kind}-${fileStamp(now)}-${randomUUID().slice(0, 8)}.json`,
      );
      mkdirSync(this.backupDir, { recursive: true });
      writeFileSync(
        backupPath,
        this.codec.stringify(this.codec.encode(items, now)),
        "utf8",
      );
    }

    const deleted = await this.repo.hardDelete(
      items.map((item) => item.event.id),
    );

    if (deleted > 0 && this.vacuumAfterPurge) {
      await this.repo.vacuum();
    }

    this.logger.info("maintenance.purged", {
      kind,
      cutoff,
      count: deleted,
      backupPath,
      vacuumed: deleted > 0 && this.vacuumAfterPurge,
    });

    return { kind, dryRun: false, count: deleted, backupPath };
  }

  private assertCutoff(cutoff: number): void {
    if (!Number.isSafeInteger(cutoff)) {
      throw new DomainError("VALIDATION", "清理截止时间无效");
    }
  }
}
