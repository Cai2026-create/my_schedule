import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "../src/core/errors.ts";
import {
  applyStatus,
  isOverdue,
  normalizeEventFields,
  normalizeReminder,
} from "../src/core/rules.ts";
import { normalizeFilter } from "../src/core/query.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { makeEvent, rejectsCode } from "./helpers.ts";

const start = parseLocalDateTime("2026-12-04 18:00");

test("标题必填、去空格、限长", async () => {
  const fields = normalizeEventFields({ title: "  高数作业  ", startAt: start });
  assert.equal(fields.title, "高数作业");
  assert.equal(fields.description, "");
  assert.equal(fields.important, false);
  assert.equal(fields.endAt, null);

  await rejectsCode(
    async () => normalizeEventFields({ title: "   ", startAt: start }),
    "VALIDATION",
  );
  await rejectsCode(
    async () => normalizeEventFields({ title: "x".repeat(201), startAt: start }),
    "VALIDATION",
  );
});

test("结束时间不能早于开始", async () => {
  await rejectsCode(
    async () =>
      normalizeEventFields({
        title: "实验",
        startAt: start,
        endAt: start - 1,
      }),
    "VALIDATION",
  );
});

test("提醒数量上限", async () => {
  const reminders = Array.from({ length: 11 }, (_, i) => ({
    kind: "relative" as const,
    offsetMinutes: i + 1,
  }));
  await rejectsCode(
    async () =>
      normalizeEventFields({ title: "实验", startAt: start, reminders }),
    "VALIDATION",
  );
});

test("相对提醒：fireAt 早于开始，offset 必须为正", async () => {
  const reminder = normalizeReminder(
    { kind: "relative", offsetMinutes: 90 },
    start,
  );
  assert.equal(reminder.fireAt, start - 90 * 60_000);
  assert.equal(reminder.offsetMinutes, 90);

  await rejectsCode(
    async () => normalizeReminder({ kind: "relative", offsetMinutes: 0 }, start),
    "VALIDATION",
  );
  await rejectsCode(
    async () =>
      normalizeReminder({ kind: "relative", offsetMinutes: 525_601 }, start),
    "VALIDATION",
  );
});

test("绝对提醒：提前一天 08:00", async () => {
  const reminder = normalizeReminder(
    { kind: "absolute", dayOffset: 1, timeOfDay: "08:00" },
    start,
  );
  assert.equal(
    reminder.fireAt,
    parseLocalDateTime("2026-12-03 08:00"),
  );
});

test("绝对提醒必须早于开始时间", async () => {
  await rejectsCode(
    async () =>
      normalizeReminder(
        { kind: "absolute", dayOffset: 0, timeOfDay: "18:00" },
        start,
      ),
    "VALIDATION",
  );
  await rejectsCode(
    async () =>
      normalizeReminder(
        { kind: "absolute", dayOffset: 0, timeOfDay: "25:00" },
        start,
      ),
    "VALIDATION",
  );
});

test("筛选条件校验", async () => {
  assert.deepEqual(normalizeFilter(undefined), {
    status: "todo",
    importantOnly: false,
  });
  assert.deepEqual(normalizeFilter({ status: "all", importantOnly: true }), {
    status: "all",
    importantOnly: true,
  });
  await rejectsCode(
    async () => normalizeFilter({ status: "bogus" as never }),
    "VALIDATION",
  );
});

test("逾期只看未完成且未删除", () => {
  const now = parseLocalDateTime("2026-12-05 00:00");
  const overdue = makeEvent("a", parseLocalDateTime("2026-12-04 18:00"), null);
  assert.equal(isOverdue(overdue, now), true);
  assert.equal(isOverdue({ ...overdue, status: "done" }, now), false);
  assert.equal(isOverdue({ ...overdue, deletedAt: now }, now), false);
  assert.equal(
    isOverdue(makeEvent("b", parseLocalDateTime("2026-12-06 18:00"), null), now),
    false,
  );
});

test("完成/撤回维护 completedAt", () => {
  const now = parseLocalDateTime("2026-12-05 00:00");
  const event = makeEvent("a", start, null);
  const done = applyStatus(event, "done", now);
  assert.equal(done.status, "done");
  assert.equal(done.completedAt, now);
  const again = applyStatus(done, "done", now + 1000);
  assert.equal(again.completedAt, now);
  const reopened = applyStatus(done, "todo", now + 2000);
  assert.equal(reopened.status, "todo");
  assert.equal(reopened.completedAt, null);
});

test("DomainError 带 code", () => {
  const error = new DomainError("NOT_FOUND", "不存在");
  assert.equal(error.code, "NOT_FOUND");
  assert.equal(error.message, "不存在");
});
