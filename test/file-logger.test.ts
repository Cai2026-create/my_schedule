import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createFileLogger } from "../src/adapters/file-logger.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { makeTempDir } from "./helpers.ts";

function readAll(dir: string): Array<Record<string, unknown>> {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".log"))
    .flatMap((name) =>
      readFileSync(join(dir, name), "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
}

describe("文件日志", () => {
  test("JSON Lines、按级别过滤、错误对象序列化", async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const clock = new FixedClock(parseLocalDateTime("2026-12-01 10:00"));
      const logger = createFileLogger({ dir, clock, minLevel: "info" });
      logger.info("hello", { foo: "bar" });
      logger.debug("hidden");
      logger.child("events").warn("careful", { err: new Error("boom") });

      const records = readAll(dir);
      assert.equal(records.length, 2);
      assert.equal(records[0]!.msg, "hello");
      assert.equal(records[0]!.module, "app");
      assert.equal(records[0]!.foo, "bar");
      assert.equal(records[1]!.module, "events");
      assert.equal(records[1]!.level, "warn");
      const err = records[1]!.err as { message: string };
      assert.equal(err.message, "boom");
      assert.ok(records[0]!.ts);
    } finally {
      cleanup();
    }
  });

  test("单文件超限后自动续号", async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const clock = new FixedClock(parseLocalDateTime("2026-12-01 10:00"));
      const logger = createFileLogger({
        dir,
        clock,
        maxFileBytes: 200,
        maxTotalBytes: 10 * 1024 * 1024,
      });
      for (let i = 0; i < 30; i += 1) {
        logger.info("line", { i, padding: "x".repeat(30) });
      }
      const files = readdirSync(dir).filter((name) => name.endsWith(".log"));
      assert.ok(files.length > 1, `应产生多个文件，实际 ${files.length}`);
      assert.equal(readAll(dir).length, 30);
    } finally {
      cleanup();
    }
  });

  test("过期文件会被清理", async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const clock = new FixedClock(parseLocalDateTime("2026-12-01 10:00"));
      const logger = createFileLogger({ dir, clock, retentionDays: 1 });
      logger.info("day one");
      clock.advance(10 * 86_400_000);
      logger.info("day ten");
      logger.cleanup();

      const files = readdirSync(dir).filter((name) => name.endsWith(".log"));
      assert.equal(files.length, 1);
      assert.equal(readAll(dir)[0]!.msg, "day ten");
    } finally {
      cleanup();
    }
  });

  test("日志写入失败不影响业务（目录不可用时静默）", async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const clock = new FixedClock(parseLocalDateTime("2026-12-01 10:00"));
      const logger = createFileLogger({
        dir: join(dir, "missing-parent", "logs"),
        clock,
        maxFileBytes: 10,
      });
      assert.doesNotThrow(() => logger.info("ok"));
    } finally {
      cleanup();
    }
  });
});
