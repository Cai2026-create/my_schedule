import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { EventService } from "../src/app/events.ts";
import { SearchService } from "../src/app/search.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { rejectsCode } from "./helpers.ts";

const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));
const repo = new MemoryEventRepository();
const events = new EventService(repo, clock, nullLogger);
const search = new SearchService(repo, clock);

describe("搜索", () => {
  test("匹配描述、标记重要、分页", async () => {
    const a = await events.create({
      title: "数学作业",
      description: "讲义第 3 章，周五交",
      startAt: parseLocalDateTime("2026-12-04 18:00"),
      important: true,
    });
    await events.create({
      title: "写实验报告",
      description: "数学实验数据整理",
      startAt: parseLocalDateTime("2026-12-06 18:00"),
    });
    await events.create({
      title: "英语听力",
      description: "数学无关",
      startAt: parseLocalDateTime("2026-12-07 18:00"),
    });

    const all = await search.search("数学");
    assert.equal(all.total, 3);

    const important = await search.search("数学", {
      status: "all",
      importantOnly: true,
    });
    assert.equal(important.total, 1);
    assert.equal(important.items[0]!.event.id, a.event.id);

    const page1 = await search.search("数学", undefined, { limit: 2 });
    assert.equal(page1.items.length, 2);
    const page2 = await search.search("数学", undefined, {
      limit: 2,
      offset: 2,
    });
    assert.equal(page2.items.length, 1);
  });

  test("默认只搜未完成", async () => {
    const done = await events.create({
      title: "已完成的数学作业",
      startAt: parseLocalDateTime("2026-12-01 18:00"),
    });
    await events.complete(done.event.id);

    const found = await search.search("数学");
    assert.equal(
      found.items.some((item) => item.event.id === done.event.id),
      false,
    );

    const all = await search.search("数学", { status: "all", importantOnly: false });
    assert.equal(
      all.items.some((item) => item.event.id === done.event.id),
      true,
    );
  });

  test("空关键词与 limit 边界", async () => {
    await rejectsCode(async () => search.search("   "), "VALIDATION");
    const result = await search.search("数学", undefined, { limit: 999 });
    assert.equal(result.limit, 200);
  });

  test("搜索结果显示逾期状态", async () => {
    const overdue = await events.create({
      title: "逾期数学作业",
      startAt: parseLocalDateTime("2026-12-02 18:00"),
    });
    const found = await search.search("逾期");
    const hit = found.items.find((item) => item.event.id === overdue.event.id);
    assert.ok(hit);
    assert.equal(hit.overdue, true);
  });
});
