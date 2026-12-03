import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { EventService } from "../src/app/events.ts";
import { ReminderService } from "../src/app/reminders.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { RecordingNotifier } from "../src/ports/notifier.ts";

function setup() {
  const clock = new FixedClock(parseLocalDateTime("2026-12-09 10:00"));
  const repo = new MemoryEventRepository();
  const notifier = new RecordingNotifier();
  const events = new EventService(repo, clock, nullLogger);
  const reminders = new ReminderService(repo, clock, notifier, nullLogger);
  return { clock, repo, notifier, events, reminders };
}

describe("提醒", () => {
  test("准点投递，且不会重复", async () => {
    const { clock, notifier, events, reminders } = setup();
    await events.create({
      title: "开会",
      startAt: parseLocalDateTime("2026-12-09 10:30"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });

    const first = await reminders.tick();
    assert.equal(first.delivered.length, 1);
    assert.equal(notifier.sent.length, 1);
    assert.match(notifier.sent[0]!.title, /日程提醒/);

    const second = await reminders.tick();
    assert.equal(second.delivered.length, 0);
    assert.equal(notifier.sent.length, 1);
    clock.advance(1000);
  });

  test("重要日程提醒标题不同", async () => {
    const { notifier, events, reminders } = setup();
    notifier.sent.length = 0;
    await events.create({
      title: "考试",
      startAt: parseLocalDateTime("2026-12-09 10:30"),
      important: true,
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    await reminders.tick();
    assert.equal(notifier.sent[0]!.title, "重要日程提醒");
    assert.equal(notifier.sent[0]!.important, true);
  });

  test("创建时已过期：不弹单条，汇总为 missed", async () => {
    const { notifier, events, reminders } = setup();
    notifier.sent.length = 0;
    await events.create({
      title: "已经错过",
      startAt: parseLocalDateTime("2026-12-09 09:00"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    const tick = await reminders.tick();
    assert.equal(tick.delivered.length, 0);
    assert.equal(tick.missed.length, 1);
    assert.equal(notifier.sent.length, 0);
  });

  test("超过补报窗口只记 expired", async () => {
    const { clock, notifier, events, reminders } = setup();
    notifier.sent.length = 0;
    clock.set(parseLocalDateTime("2026-12-08 10:00"));
    await events.create({
      title: "迟到太久",
      startAt: parseLocalDateTime("2026-12-10 10:00"),
      reminders: [{ kind: "relative", offsetMinutes: 25 * 60 }],
    });
    // fireAt = 12-09 09:00，比 clock 早 25 小时
    clock.set(parseLocalDateTime("2026-12-10 10:00"));
    const tick = await reminders.tick();
    assert.equal(tick.delivered.length, 0);
    assert.equal(tick.expired.length, 1);
    assert.equal(notifier.sent.length, 0);
  });

  test("已完成/已删除事件不再提醒", async () => {
    const { notifier, events, reminders } = setup();
    notifier.sent.length = 0;
    const done = await events.create({
      title: "已完成",
      startAt: parseLocalDateTime("2026-12-09 10:30"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    await events.complete(done.event.id);
    const deleted = await events.create({
      title: "已删除",
      startAt: parseLocalDateTime("2026-12-09 10:30"),
      reminders: [{ kind: "relative", offsetMinutes: 30 }],
    });
    await events.softDelete(deleted.event.id);

    const tick = await reminders.tick();
    assert.equal(tick.delivered.length, 0);
    assert.equal(notifier.sent.length, 0);
  });
});
