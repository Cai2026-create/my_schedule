import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AgendaService } from "../src/app/agenda.ts";
import { EventService } from "../src/app/events.ts";
import { MemoryEventRepository } from "../src/adapters/memory-repository.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { nullLogger } from "../src/ports/logger.ts";
import { rejectsCode } from "./helpers.ts";

const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));
const repo = new MemoryEventRepository();
const events = new EventService(repo, clock, nullLogger);
const agenda = new AgendaService(repo, clock);

describe("议程窗口", () => {
  test("周视图从周一到下周一", async () => {
    await events.create({
      title: "周一早课",
      startAt: parseLocalDateTime("2026-11-30 09:00"),
    });
    await events.create({
      title: "周日晚",
      startAt: parseLocalDateTime("2026-12-06 23:00"),
    });
    await events.create({
      title: "下周一",
      startAt: parseLocalDateTime("2026-12-07 00:00"),
    });

    const week = await agenda.listWeek(clock.now());
    assert.deepEqual(
      week.map((item) => item.event.title),
      ["周一早课", "周日晚"],
    );
  });

  test("跨天事件出现在两天里", async () => {
    await events.create({
      title: "通宵实验",
      startAt: parseLocalDateTime("2026-12-08 22:00"),
      endAt: parseLocalDateTime("2026-12-09 04:00"),
    });
    const day1 = await agenda.listWindow({
      from: parseLocalDateTime("2026-12-08 00:00"),
      to: parseLocalDateTime("2026-12-09 00:00"),
    });
    const day2 = await agenda.listWindow({
      from: parseLocalDateTime("2026-12-09 00:00"),
      to: parseLocalDateTime("2026-12-10 00:00"),
    });
    assert.equal(day1.length, 1);
    assert.equal(day2.length, 1);
  });

  test("逾期与倒计时", async () => {
    const created = await events.create({
      title: "早该完成",
      startAt: parseLocalDateTime("2026-12-02 09:00"),
    });
    const week = await agenda.listWeek(clock.now());
    const item = week.find((row) => row.event.id === created.event.id);
    assert.ok(item);
    assert.equal(item.overdue, true);
    assert.ok(item.startsInMs < 0);
  });

  test("非法窗口被拒绝", async () => {
    await rejectsCode(
      async () =>
        agenda.listWindow({
          from: parseLocalDateTime("2026-12-03 00:00"),
          to: parseLocalDateTime("2026-12-02 00:00"),
        }),
      "VALIDATION",
    );
  });
});
