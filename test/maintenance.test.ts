import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { jsonEventCodec } from "../src/adapters/json-codec.ts";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { MaintenanceService } from "../src/app/maintenance.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { makeEvent, makeTempDir, rejectsCode } from "./helpers.ts";

const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));

describe("清理", () => {
  test("预览 -> dryRun -> 真删（带备份）", async () => {
    const repo = new MemoryEventRepository();
    const old = parseLocalDateTime("2025-01-01 10:00");
    await repo.create(
      makeEvent("old", old, null, { status: "done", completedAt: old }),
      [],
    );
    const cutoff = parseLocalDateTime("2025-06-01 00:00");

    const { dir, cleanup } = makeTempDir();
    try {
      const service = new MaintenanceService(
        repo,
        clock,
        nullLogger,
        jsonEventCodec,
        { backupDir: dir },
      );

      const preview = await service.previewArchive(cutoff);
      assert.equal(preview.count, 1);
      assert.equal(preview.items[0]!.title, "事件-old");

      const dry = await service.purgeArchive(cutoff);
      assert.equal(dry.dryRun, true);
      assert.equal(dry.count, 1);
      assert.ok(await repo.get("old"));

      const real = await service.purgeArchive(cutoff, { dryRun: false });
      assert.equal(real.count, 1);
      assert.ok(real.backupPath);
      assert.equal(
        JSON.parse(readFileSync(real.backupPath!, "utf8")).events.length,
        1,
      );
      assert.equal(await repo.get("old"), null);
    } finally {
      cleanup();
    }
  });

  test("没有备份目录时拒绝永久删除", async () => {
    const repo = new MemoryEventRepository();
    const old = parseLocalDateTime("2025-01-01 10:00");
    await repo.create(
      makeEvent("old", old, null, { status: "done", completedAt: old }),
      [],
    );
    const service = new MaintenanceService(repo, clock, nullLogger, jsonEventCodec);
    await rejectsCode(
      async () =>
        service.purgeArchive(parseLocalDateTime("2025-06-01 00:00"), {
          dryRun: false,
        }),
      "CONFLICT",
    );
    assert.ok(await repo.get("old"));
  });

  test("回收站清理", async () => {
    const repo = new MemoryEventRepository();
    const old = parseLocalDateTime("2025-01-01 10:00");
    await repo.create(
      makeEvent("trash", old, null, { deletedAt: old }),
      [],
    );
    const cutoff = parseLocalDateTime("2025-06-01 00:00");
    const service = new MaintenanceService(repo, clock, nullLogger, jsonEventCodec);

    const preview = await service.previewRecycle(cutoff);
    assert.equal(preview.kind, "recycle");
    assert.equal(preview.count, 1);

    const { dir, cleanup } = makeTempDir();
    try {
      const withBackup = new MaintenanceService(
        repo,
        clock,
        nullLogger,
        jsonEventCodec,
        { backupDir: dir },
      );
      const result = await withBackup.purgeRecycle(cutoff, { dryRun: false });
      assert.equal(result.count, 1);
      assert.equal(await repo.get("trash"), null);
    } finally {
      cleanup();
    }
  });
});
