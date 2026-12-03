import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { SqliteEventRepository } from "../src/adapters/sqlite/sqlite-repository.ts";
import type { EventRepository } from "../src/ports/repository.ts";
import type { ReminderRecord } from "../src/core/model.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { makeEvent } from "./helpers.ts";

const d1 = (hm: string) => parseLocalDateTime(`2026-12-01 ${hm}`);

function reminderOf(
  id: string,
  eventId: string,
  fireAt: number,
): ReminderRecord {
  return {
    id,
    eventId,
    kind: "relative",
    offsetMinutes: 30,
    dayOffset: null,
    timeOfDay: null,
    fireAt,
    firedAt: null,
    missed: false,
  };
}

const factories: Array<[string, () => EventRepository]> = [
  ["memory", () => new MemoryEventRepository()],
  ["sqlite", () => new SqliteEventRepository(":memory:")],
];

for (const [name, create] of factories) {
  describe(`仓库契约（${name}）`, () => {
    let repo: EventRepository;

    before(async () => {
      repo = create();
      await repo.init();
    });

    after(async () => {
      await repo.close();
    });

    test("创建与读取（含提醒）", async () => {
      const event = makeEvent("e1", d1("10:00"), d1("11:00"), {
        title: "数学作业",
        description: "讲义第 2 章",
        important: true,
      });
      await repo.create(event, [reminderOf("r1", "e1", d1("09:30"))]);

      const loaded = await repo.get("e1");
      assert.ok(loaded);
      assert.equal(loaded.event.title, "数学作业");
      assert.equal(loaded.reminders.length, 1);
      assert.equal(loaded.reminders[0]!.fireAt, d1("09:30"));

      assert.equal(await repo.get("missing"), null);
    });

    test("窗口查询使用半开区间", async () => {
      await repo.create(makeEvent("e2", d1("11:00"), null), []);
      const atEleven = await repo.listWindow({
        from: d1("11:00"),
        to: d1("12:00"),
        filter: { status: "todo", importantOnly: false },
      });
      assert.deepEqual(
        atEleven.map((row) => row.event.id),
        ["e2"],
      );

      const wide = await repo.listWindow({
        from: d1("09:00"),
        to: d1("12:00"),
        filter: { status: "todo", importantOnly: false },
      });
      assert.equal(wide.length, 2);
    });

    test("关键词匹配标题和描述", async () => {
      const byTitle = await repo.search({
        keyword: "数学",
        filter: { status: "all", importantOnly: false },
        limit: 10,
        offset: 0,
      });
      assert.equal(byTitle.total, 1);
      assert.equal(byTitle.items[0]!.event.id, "e1");

      const byDesc = await repo.search({
        keyword: "第 2 章",
        filter: { status: "all", importantOnly: false },
        limit: 10,
        offset: 0,
      });
      assert.equal(byDesc.total, 1);

      const escaping = await repo.search({
        keyword: "100%",
        filter: { status: "all", importantOnly: false },
        limit: 10,
        offset: 0,
      });
      assert.equal(escaping.total, 0);
    });

    test("important 过滤与分页", async () => {
      await repo.create(
        makeEvent("e3", d1("13:00"), null, {
          title: "实验报告",
          description: "数学实验",
        }),
        [],
      );
      const important = await repo.search({
        keyword: "数学",
        filter: { status: "all", importantOnly: true },
        limit: 10,
        offset: 0,
      });
      assert.equal(important.total, 1);
      assert.equal(important.items[0]!.event.id, "e1");

      const page = await repo.search({
        keyword: "数学",
        filter: { status: "all", importantOnly: false },
        limit: 1,
        offset: 1,
      });
      assert.equal(page.total, 2);
      assert.equal(page.items.length, 1);
    });

    test("待处理提醒只取未完成、未删除、未投递", async () => {
      await repo.create(makeEvent("e4", d1("15:00"), null), [
        reminderOf("r4", "e4", d1("14:00")),
      ]);
      await repo.create(
        makeEvent("e5", d1("16:00"), null, {
          status: "done",
          completedAt: d1("12:00"),
        }),
        [reminderOf("r5", "e5", d1("15:00"))],
      );
      await repo.create(
        makeEvent("e6", d1("17:00"), null, { deletedAt: d1("09:00") }),
        [reminderOf("r6", "e6", d1("16:00"))],
      );

      const due = await repo.listDueReminders(d1("23:59"));
      assert.deepEqual(
        due.map((item) => item.reminder.id),
        ["r1", "r4"],
      );

      await repo.markReminderFired("r4", d1("14:00"), false);
      const after = await repo.listDueReminders(d1("23:59"));
      assert.deepEqual(
        after.map((item) => item.reminder.id),
        ["r1"],
      );
    });

    test("更新会全量替换提醒", async () => {
      const loaded = await repo.get("e1");
      assert.ok(loaded);
      await repo.update(
        { ...loaded.event, title: "数学作业（改）" },
        [reminderOf("r1b", "e1", d1("09:00"))],
      );
      const again = await repo.get("e1");
      assert.equal(again!.event.title, "数学作业（改）");
      assert.deepEqual(
        again!.reminders.map((item) => item.id),
        ["r1b"],
      );
    });

    test("counts 区分未删除/完成/回收站", async () => {
      const counts = await repo.counts();
      assert.equal(counts.live, 5);
      assert.equal(counts.done, 1);
      assert.equal(counts.deleted, 1);
    });

    test("软删除、按截止时间列出并硬删除", async () => {
      const loaded = await repo.get("e2");
      assert.ok(loaded);
      await repo.update(
        { ...loaded.event, deletedAt: d1("12:00") },
        loaded.reminders,
      );

      const visible = await repo.listWindow({
        from: d1("00:00"),
        to: d1("23:59"),
        filter: { status: "all", importantOnly: false },
      });
      assert.equal(
        visible.some((row) => row.event.id === "e2"),
        false,
      );

      const deleted = await repo.listDeletedBefore(d1("13:00"));
      assert.deepEqual(
        deleted.map((row) => row.event.id).sort(),
        ["e2", "e6"],
      );

      const completed = await repo.listCompletedBefore(d1("23:00"));
      assert.deepEqual(
        completed.map((row) => row.event.id),
        ["e5"],
      );

      const removed = await repo.hardDelete(["e2", "e6"]);
      assert.equal(removed, 2);
      assert.equal(await repo.get("e2"), null);
      assert.deepEqual((await repo.counts()).deleted, 0);
      await repo.vacuum();
    });
  });
}
