import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { jsonEventCodec, stringifyExport } from "../src/adapters/json-codec.ts";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { EventService } from "../src/app/events.ts";
import { TransferService } from "../src/app/transfer.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { makeTempDir, rejectsCode } from "./helpers.ts";

function ids(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}-${(n += 1)}`;
}

async function setup(prefix: string) {
  const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));
  const repo = new MemoryEventRepository();
  const events = new EventService(repo, clock, nullLogger, {
    newId: ids(`${prefix}e`),
  });
  const transfer = new TransferService(repo, clock, nullLogger, jsonEventCodec, {
    newId: ids(`${prefix}t`),
  });
  return { clock, repo, events, transfer };
}

describe("导入导出", () => {
  test("append：保留原数据并生成新 id", async () => {
    const source = await setup("s");
    const target = await setup("d");
    const a = await source.events.create({
      title: "A",
      startAt: parseLocalDateTime("2026-12-04 10:00"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    await source.events.create({
      title: "B",
      startAt: parseLocalDateTime("2026-12-05 10:00"),
    });

    const document = await source.transfer.exportDocument();
    assert.equal(document.events.length, 2);

    const result = await target.transfer.import(
      stringifyExport(document),
      "append",
    );
    assert.equal(result.imported, 2);
    assert.equal(result.failures.length, 0);
    assert.equal((await target.repo.counts()).live, 2);

    const all = await target.repo.listAll(false);
    const copies = all.filter((item) => item.event.title === "A");
    assert.equal(copies.length, 1);
    assert.notEqual(copies[0]!.event.id, a.event.id);
  });

  test("merge：重复导入跳过，较新版本覆盖", async () => {
    const source = await setup("s");
    const target = await setup("d");
    const created = await source.events.create({
      title: "旧标题",
      startAt: parseLocalDateTime("2026-12-04 10:00"),
    });
    const document = await source.transfer.exportDocument();

    const first = await target.transfer.import(
      stringifyExport(document),
      "merge",
    );
    assert.equal(first.imported, 1);
    const second = await target.transfer.import(
      stringifyExport(document),
      "merge",
    );
    assert.equal(second.skipped, 1);
    assert.equal((await target.repo.counts()).live, 1);

    source.clock.advance(1000);
    await source.events.update(created.event.id, { title: "新标题" });
    const newer = await source.transfer.exportDocument();
    const third = await target.transfer.import(stringifyExport(newer), "merge");
    assert.equal(third.imported, 1);
    assert.equal((await target.repo.get(created.event.id))!.event.title, "新标题");
  });

  test("replace：先备份再清空", async () => {
    const source = await setup("s");
    const target = await setup("d");
    await target.events.create({
      title: "将被清掉 1",
      startAt: parseLocalDateTime("2026-12-04 10:00"),
    });
    await target.events.create({
      title: "将被清掉 2",
      startAt: parseLocalDateTime("2026-12-05 10:00"),
    });
    await source.events.create({
      title: "只保留我",
      startAt: parseLocalDateTime("2026-12-06 10:00"),
    });
    const document = await source.transfer.exportDocument();

    const { dir, cleanup } = makeTempDir();
    try {
      const result = await target.transfer.import(
        stringifyExport(document),
        "replace",
        { backupDir: dir },
      );
      assert.equal(result.deleted, 2);
      assert.equal(result.imported, 1);
      assert.ok(result.backupPath);
      const backup = JSON.parse(readFileSync(result.backupPath!, "utf8"));
      assert.equal(backup.events.length, 2);
      assert.equal((await target.repo.counts()).live, 1);
      assert.deepEqual(
        (await target.repo.listAll(false)).map((item) => item.event.title),
        ["只保留我"],
      );
    } finally {
      cleanup();
    }
  });

  test("坏条目只跳过自己", async () => {
    const source = await setup("s");
    const target = await setup("d");
    await source.events.create({
      title: "好的",
      startAt: parseLocalDateTime("2026-12-04 10:00"),
    });
    const document = await source.transfer.exportDocument();
    const bad = { ...document.events[0]!, id: "bad", title: "" };
    document.events.push(bad);

    const result = await target.transfer.import(
      stringifyExport(document),
      "merge",
    );
    assert.equal(result.imported, 1);
    assert.equal(result.failures.length, 1);
    assert.equal((await target.repo.counts()).live, 1);
  });

  test("坏文件整体报错", async () => {
    const { transfer } = await setup("x");
    await rejectsCode(async () => transfer.import("{oops", "merge"), "VALIDATION");
    await rejectsCode(
      async () =>
        transfer.import(
          JSON.stringify({ format: "other", version: 1, events: [] }),
          "merge",
        ),
      "VALIDATION",
    );
  });

  test("导出到文件", async () => {
    const { events, transfer } = await setup("f");
    await events.create({
      title: "落盘",
      startAt: parseLocalDateTime("2026-12-04 10:00"),
    });
    const { dir, cleanup } = makeTempDir();
    try {
      const path = join(dir, "nested", "events.json");
      const result = await transfer.exportToFile(path);
      assert.equal(result.count, 1);
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      assert.equal(parsed.format, "agenda/events");
      assert.equal(readdirSync(join(dir, "nested")).length, 1);
    } finally {
      cleanup();
    }
  });
});
