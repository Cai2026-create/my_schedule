/** 测试报告（agenda-test-report.md）中 P0/P2/P3 缺陷的回归测试。 */

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { jsonEventCodec, stringifyExport } from "../src/adapters/json-codec.ts";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { SqliteEventRepository } from "../src/adapters/sqlite/sqlite-repository.ts";
import { AgendaService } from "../src/app/agenda.ts";
import { EventService } from "../src/app/events.ts";
import { MaintenanceService } from "../src/app/maintenance.ts";
import { ReminderService } from "../src/app/reminders.ts";
import { SearchService } from "../src/app/search.ts";
import { TransferService } from "../src/app/transfer.ts";
import type { ReminderRecord } from "../src/core/model.ts";
import { parseLocalDateTime, weekWindow } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import type { NotificationPayload } from "../src/ports/notifier.ts";
import { RecordingNotifier } from "../src/ports/notifier.ts";
import type { EventRepository } from "../src/ports/repository.ts";
import { makeEvent, makeTempDir, rejectsCode } from "./helpers.ts";

function at(text: string): number {
  return parseLocalDateTime(text);
}

function setup(clockAt = "2026-12-03 09:00") {
  const clock = new FixedClock(at(clockAt));
  const repo = new MemoryEventRepository();
  const notifier = new RecordingNotifier();
  const events = new EventService(repo, clock, nullLogger);
  const reminders = new ReminderService(repo, clock, notifier, nullLogger);
  const agenda = new AgendaService(repo, clock);
  const search = new SearchService(repo, clock);
  return { clock, repo, notifier, events, reminders, agenda, search };
}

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

describe("P0 未来提醒", () => {
  test("fireAt 之前 tick 不得投递，也不得写 firedAt", async () => {
    const { clock, repo, notifier, events, reminders } = setup();
    const created = await events.create({
      title: "考试",
      startAt: at("2026-12-04 14:00"),
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });

    const first = await reminders.tick();
    assert.equal(first.delivered.length, 0);
    assert.equal(notifier.sent.length, 0);
    assert.equal((await repo.get(created.event.id))!.reminders[0]!.firedAt, null);

    clock.set(at("2026-12-04 13:00"));
    const second = await reminders.tick();
    assert.equal(second.delivered.length, 1);
    assert.equal(notifier.sent.length, 1);
  });

  test("fireAt == now 投递；宽限边界内投递、超 1ms 过期", async () => {
    const early = setup("2026-12-03 08:00");
    await early.events.create({
      title: "边界",
      startAt: at("2026-12-03 10:00"),
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    early.clock.set(at("2026-12-03 09:00"));
    assert.equal((await early.reminders.tick()).delivered.length, 1);

    const grace = setup("2026-12-03 08:00");
    await grace.events.create({
      title: "宽限",
      startAt: at("2026-12-03 10:00"),
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    grace.clock.set(at("2026-12-04 09:00")); // fireAt + 24h
    assert.equal((await grace.reminders.tick()).delivered.length, 1);

    const expired = setup("2026-12-03 08:00");
    await expired.events.create({
      title: "过期",
      startAt: at("2026-12-03 10:00"),
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    expired.clock.set(at("2026-12-04 09:00") + 1);
    const result = await expired.reminders.tick();
    assert.equal(result.delivered.length, 0);
    assert.equal(result.expired.length, 1);
  });

  test("单条通知失败不阻塞后续提醒", async () => {
    const clock = new FixedClock(at("2026-12-03 09:00"));
    const repo = new MemoryEventRepository();
    const sent: NotificationPayload[] = [];
    const notifier = {
      async deliver(payload: NotificationPayload): Promise<void> {
        if (payload.eventId === "a") throw new Error("boom");
        sent.push(payload);
      },
    };
    const events = new EventService(repo, clock, nullLogger);
    const reminders = new ReminderService(repo, clock, notifier, nullLogger);
    await repo.create(makeEvent("a", at("2026-12-03 10:00"), null), [
      reminderOf("ra", "a", at("2026-12-03 09:00")),
    ]);
    await repo.create(makeEvent("b", at("2026-12-03 10:00"), null), [
      reminderOf("rb", "b", at("2026-12-03 09:00")),
    ]);

    const result = await reminders.tick();
    assert.equal(result.failed.length, 1);
    assert.equal(result.delivered.length, 1);
    assert.equal(sent.length, 1);
    assert.equal((await repo.get("a"))!.reminders[0]!.firedAt, null);
    assert.ok((await repo.get("b"))!.reminders[0]!.firedAt !== null);
  });
});

describe("P2 输入与适配器一致性", () => {
  test("done 无 completedAt 的导入会回填，可被归档清理", async () => {
    const clock = new FixedClock(at("2026-12-03 09:00"));
    const source = new MemoryEventRepository();
    await source.create(
      makeEvent("done", at("2026-11-01 10:00"), null, {
        status: "done",
        completedAt: null,
      }),
      [],
    );
    const sourceTransfer = new TransferService(
      source,
      clock,
      nullLogger,
      jsonEventCodec,
    );
    const document = await sourceTransfer.exportDocument();

    const target = new MemoryEventRepository();
    const targetTransfer = new TransferService(
      target,
      clock,
      nullLogger,
      jsonEventCodec,
    );
    const result = await targetTransfer.import(
      stringifyExport(document),
      "replace",
    );
    assert.equal(result.imported, 1);
    const loaded = await target.get("done");
    assert.ok(loaded);
    assert.ok(loaded.event.completedAt !== null);
    assert.equal((await target.listCompletedBefore(clock.now() + 1)).length, 1);
  });

  test("Unicode 大小写搜索：内存与 SQLite 结果一致", async () => {
    const clock = new FixedClock(at("2026-12-03 09:00"));
    const memory = new MemoryEventRepository();
    await memory.create(
      makeEvent("u1", at("2026-12-05 10:00"), null, {
        title: "Ärger mit dem Formular",
      }),
      [],
    );
    const sqlite = new SqliteEventRepository(":memory:");
    await sqlite.init();
    try {
      await sqlite.create(
        makeEvent("u1", at("2026-12-05 10:00"), null, {
          title: "Ärger mit dem Formular",
        }),
        [],
      );
      for (const repo of [memory, sqlite] as EventRepository[]) {
        const service = new SearchService(repo, clock);
        assert.equal((await service.search("ärger")).total, 1);
        assert.equal((await service.search("ÄRGER")).total, 1);
      }
    } finally {
      await sqlite.close();
    }
  });

  test("NaN/Infinity 分页参数抛 VALIDATION", async () => {
    const { search } = setup();
    await rejectsCode(
      async () => search.search("x", undefined, { limit: Number.NaN }),
      "VALIDATION",
    );
    await rejectsCode(
      async () => search.search("x", undefined, { offset: Number.POSITIVE_INFINITY }),
      "VALIDATION",
    );
  });

  test("非法日历日期与时刻被拒绝，而不是静默进位", () => {
    for (const text of [
      "2026-02-30 10:00",
      "2026-13-01 10:00",
      "2026-00-10 10:00",
      "2026-12-01 24:00",
      "2026-12-01 23:60",
    ]) {
      assert.throws(
        () => parseLocalDateTime(text),
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          (error as { code?: unknown }).code === "VALIDATION",
        text,
      );
    }
  });

  test("endAt === startAt 归一化为时间点，窗口起点可命中", async () => {
    const { events, agenda } = setup();
    const created = await events.create({
      title: "零长度",
      startAt: at("2026-12-07 00:00"),
      endAt: at("2026-12-07 00:00"),
    });
    assert.equal(created.event.endAt, null);
    const week = weekWindow(at("2026-12-09 12:00"));
    const items = await agenda.listWindow(week);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.event.id, created.event.id);
  });

  test("内存仓库拒绝重复提醒 id（与 SQLite 主键一致）", async () => {
    const repo = new MemoryEventRepository();
    await repo.create(makeEvent("a", at("2026-12-03 10:00"), null), [
      reminderOf("dup", "a", at("2026-12-03 09:00")),
    ]);
    await rejectsCode(
      async () =>
        repo.create(makeEvent("b", at("2026-12-04 10:00"), null), [
          reminderOf("dup", "b", at("2026-12-04 09:00")),
        ]),
      "CONFLICT",
    );

    const sqlite = new SqliteEventRepository(":memory:");
    await sqlite.init();
    try {
      await sqlite.create(makeEvent("a", at("2026-12-03 10:00"), null), [
        reminderOf("dup", "a", at("2026-12-03 09:00")),
      ]);
      await rejectsCode(
        async () =>
          sqlite.create(makeEvent("b", at("2026-12-04 10:00"), null), [
            reminderOf("dup", "b", at("2026-12-04 09:00")),
          ]),
        "CONFLICT",
      );
    } finally {
      await sqlite.close();
    }
  });

  test("agenda/search 对非法筛选状态抛 VALIDATION", async () => {
    const { agenda, search } = setup();
    const bogus = { status: "bogus" } as never;
    await rejectsCode(
      async () => agenda.listWindow(weekWindow(at("2026-12-09 12:00")), bogus),
      "VALIDATION",
    );
    await rejectsCode(async () => search.search("x", bogus), "VALIDATION");
  });

  test("超出 Date 范围的时间戳被拒绝", async () => {
    const { events } = setup();
    await rejectsCode(
      async () =>
        events.create({
          title: "越界",
          startAt: 8_640_000_000_000_001,
        }),
      "VALIDATION",
    );
  });
});

describe("P3 清理与校验", () => {
  test("空集合永久删除不要求备份目录", async () => {
    const repo = new MemoryEventRepository();
    const clock = new FixedClock(at("2026-12-03 09:00"));
    const service = new MaintenanceService(repo, clock, nullLogger, jsonEventCodec);
    const result = await service.purgeArchive(at("2025-01-01 00:00"), {
      dryRun: false,
    });
    assert.equal(result.count, 0);
    assert.equal(result.backupPath, null);
  });

  test("同一毫秒内两次清理不会覆盖备份", async () => {
    const { dir, cleanup } = makeTempDir();
    try {
      const repo = new MemoryEventRepository();
      const clock = new FixedClock(at("2026-12-03 09:00"));
      const service = new MaintenanceService(
        repo,
        clock,
        nullLogger,
        jsonEventCodec,
        { backupDir: dir },
      );
      await repo.create(
        makeEvent("one", at("2025-01-01 10:00"), null, {
          status: "done",
          completedAt: at("2025-01-01 10:00"),
        }),
        [],
      );
      await service.purgeArchive(at("2025-06-01 00:00"), { dryRun: false });
      await repo.create(
        makeEvent("two", at("2025-01-02 10:00"), null, {
          status: "done",
          completedAt: at("2025-01-02 10:00"),
        }),
        [],
      );
      await service.purgeArchive(at("2025-06-01 00:00"), { dryRun: false });
      assert.equal(readdirSync(dir).length, 2);
    } finally {
      cleanup();
    }
  });

  test("reminders: [null] 抛 DomainError 而不是 TypeError", async () => {
    const { events } = setup();
    await rejectsCode(
      async () =>
        events.create({
          title: "坏提醒",
          startAt: at("2026-12-03 10:00"),
          reminders: [null] as never,
        }),
      "VALIDATION",
    );
  });
});

describe("导入与适配器消息一致性", () => {
  test("append 导入旧 done 缺 completedAt 时按源 updatedAt 回填，可立即归档", async () => {
    const clock = new FixedClock(at("2026-12-03 09:00"));
    const source = new MemoryEventRepository();
    await source.create(
      makeEvent("old-done", at("2025-10-01 10:00"), null, {
        status: "done",
        completedAt: null,
        createdAt: at("2025-10-01 09:00"),
        updatedAt: at("2025-10-01 10:00"),
      }),
      [],
    );
    const document = await new TransferService(
      source,
      clock,
      nullLogger,
      jsonEventCodec,
    ).exportDocument();

    const target = new MemoryEventRepository();
    const result = await new TransferService(
      target,
      clock,
      nullLogger,
      jsonEventCodec,
    ).import(stringifyExport(document), "append");
    assert.equal(result.imported, 1);

    const [loaded] = await target.listAll();
    assert.equal(loaded!.event.completedAt, at("2025-10-01 10:00"));
    assert.notEqual(loaded!.event.completedAt, clock.now());

    const maintenance = new MaintenanceService(
      target,
      clock,
      nullLogger,
      jsonEventCodec,
    );
    assert.equal(
      (await maintenance.previewArchive(at("2025-12-03 09:00"))).count,
      1,
    );
  });

  test("提醒 id 冲突：内存与 SQLite 抛相同的中文 CONFLICT 消息", async () => {
    const expected = "提醒 ID 已存在，不能与其他事件重复";

    const memory = new MemoryEventRepository();
    await memory.create(makeEvent("e1", at("2026-12-05 10:00"), null), [
      reminderOf("r1", "e1", at("2026-12-05 09:30")),
    ]);
    await assert.rejects(
      () =>
        memory.create(makeEvent("e2", at("2026-12-06 10:00"), null), [
          reminderOf("r1", "e2", at("2026-12-06 09:30")),
        ]),
      (error: unknown) =>
        error instanceof Error &&
        (error as { code?: string }).code === "CONFLICT" &&
        error.message === expected,
    );

    const sqlite = new SqliteEventRepository(":memory:");
    await sqlite.init();
    try {
      await sqlite.create(makeEvent("e1", at("2026-12-05 10:00"), null), [
        reminderOf("r1", "e1", at("2026-12-05 09:30")),
      ]);
      await assert.rejects(
        () =>
          sqlite.create(makeEvent("e2", at("2026-12-06 10:00"), null), [
            reminderOf("r1", "e2", at("2026-12-06 09:30")),
          ]),
        (error: unknown) =>
          error instanceof Error &&
          (error as { code?: string }).code === "CONFLICT" &&
          error.message === expected,
      );
    } finally {
      await sqlite.close();
    }
  });

  test("标题与描述按可见字符计数，200 个 emoji 合法、201 个拒绝", async () => {
    const { events } = setup();
    const emoji = "😀";

    const created = await events.create({
      title: emoji.repeat(200),
      description: emoji.repeat(200),
      startAt: at("2026-12-05 10:00"),
    });
    assert.equal(created.event.title.length, 400); // UTF-16 单元仍是 400
    assert.equal(created.event.title, emoji.repeat(200));

    await rejectsCode(
      async () =>
        events.create({
          title: emoji.repeat(201),
          startAt: at("2026-12-05 10:00"),
        }),
      "VALIDATION",
    );

    const combined = "e\u0301".repeat(200);
    const accented = await events.create({
      title: combined,
      startAt: at("2026-12-05 11:00"),
    });
    assert.equal(accented.event.title.length, 400);
  });
});
