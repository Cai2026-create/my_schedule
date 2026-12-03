import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { EventService } from "../src/app/events.ts";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { rejectsCode } from "./helpers.ts";

function ids(): () => string {
  let n = 0;
  return () => `id-${(n += 1)}`;
}

describe("事件用例", () => {
  const clock = new FixedClock(parseLocalDateTime("2026-12-01 09:00"));
  const repo = new MemoryEventRepository();
  const events = new EventService(repo, clock, nullLogger, { newId: ids() });
  const start = parseLocalDateTime("2026-12-05 18:00");

  afterEach(() => clock.set(parseLocalDateTime("2026-12-01 09:00")));

  test("创建：默认未完成、提醒按规格计算", async () => {
    const created = await events.create({
      title: "  高数作业  ",
      description: "第 3 章",
      startAt: start,
      important: true,
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    assert.equal(created.event.title, "高数作业");
    assert.equal(created.event.status, "todo");
    assert.equal(created.reminders.length, 1);
    assert.equal(created.reminders[0]!.fireAt, start - 3_600_000);
    assert.equal(created.reminders[0]!.missed, false);
  });

  test("创建：时间点事件 endAt 为 null", async () => {
    const created = await events.create({ title: "交表", startAt: start });
    assert.equal(created.event.endAt, null);
  });

  test("创建：结束早于开始被拒绝", async () => {
    await rejectsCode(
      async () =>
        events.create({
          title: "实验",
          startAt: start,
          endAt: start - 1,
        }),
      "VALIDATION",
    );
  });

  test("创建：已过期的提醒直接标 missed", async () => {
    const created = await events.create({
      title: "过期提醒",
      startAt: start,
      reminders: [{ kind: "relative", offsetMinutes: 60 * 24 * 7 }],
    });
    assert.equal(created.reminders[0]!.missed, true);
  });

  test("改到未来会重新武装提醒", async () => {
    const created = await events.create({
      title: "搬时间",
      startAt: start,
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    const reminderId = created.reminders[0]!.id;
    await repo.markReminderFired(reminderId, clock.now(), false);

    const moved = await events.update(created.event.id, {
      startAt: start + 86_400_000,
    });
    assert.equal(moved.reminders[0]!.fireAt, start + 86_400_000 - 3_600_000);
    assert.equal(moved.reminders[0]!.firedAt, null);
    assert.equal(moved.reminders[0]!.missed, false);
  });

  test("已投递的提醒改到过去仍保留 firedAt", async () => {
    clock.set(parseLocalDateTime("2026-12-01 09:00"));
    const created = await events.create({
      title: "已提醒过",
      startAt: parseLocalDateTime("2026-12-05 18:00"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    clock.set(parseLocalDateTime("2026-12-05 18:30"));
    await repo.markReminderFired(created.reminders[0]!.id, clock.now(), false);

    const moved = await events.update(created.event.id, {
      startAt: parseLocalDateTime("2026-12-05 19:00"),
    });
    assert.equal(
      moved.reminders[0]!.fireAt,
      parseLocalDateTime("2026-12-05 18:30"),
    );
    assert.equal(moved.reminders[0]!.firedAt, clock.now());
  });

  test("改到过去且从未投递的提醒标 missed", async () => {
    clock.set(parseLocalDateTime("2026-12-01 09:00"));
    const created = await events.create({
      title: "改早了",
      startAt: parseLocalDateTime("2026-12-10 18:00"),
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });
    const moved = await events.update(created.event.id, {
      startAt: parseLocalDateTime("2026-12-01 08:00"),
    });
    assert.equal(moved.reminders[0]!.missed, true);
  });

  test("不传 reminders 时保留原提醒；传空数组则清空", async () => {
    const created = await events.create({
      title: "保留提醒",
      startAt: start,
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    const kept = await events.update(created.event.id, { title: "改名" });
    assert.equal(kept.reminders.length, 1);

    const cleared = await events.update(created.event.id, { reminders: [] });
    assert.equal(cleared.reminders.length, 0);
  });

  test("完成与撤回", async () => {
    const created = await events.create({ title: "完成任务", startAt: start });
    const done = await events.complete(created.event.id);
    assert.equal(done.event.status, "done");
    assert.equal(done.event.completedAt, clock.now());

    const reopened = await events.reopen(created.event.id);
    assert.equal(reopened.event.status, "todo");
    assert.equal(reopened.event.completedAt, null);
  });

  test("软删除后不可修改、可恢复", async () => {
    const created = await events.create({ title: "可恢复", startAt: start });
    const deleted = await events.softDelete(created.event.id);
    assert.ok(deleted.event.deletedAt);

    await rejectsCode(
      async () => events.update(created.event.id, { title: "改不了" }),
      "DELETED",
    );

    const restored = await events.restore(created.event.id);
    assert.equal(restored.event.deletedAt, null);
    const updated = await events.update(created.event.id, { title: "能改了" });
    assert.equal(updated.event.title, "能改了");
  });

  test("不存在的 id 返回 NOT_FOUND", async () => {
    await rejectsCode(async () => events.get("nope"), "NOT_FOUND");
  });
});
