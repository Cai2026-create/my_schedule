import assert from "node:assert/strict";
import test from "node:test";
import {
  addLocalDays,
  effectiveEnd,
  formatLocalDate,
  formatLocalDateTime,
  isInWindow,
  isSameLocalDay,
  parseLocalDateTime,
  startOfLocalDay,
  startOfLocalWeek,
  weekWindow,
} from "../src/core/time.ts";

test("周窗口从周一 00:00 开始", () => {
  const thursday = parseLocalDateTime("2026-12-03 16:00");
  const monday = startOfLocalWeek(thursday);
  assert.equal(formatLocalDateTime(monday), "2026-11-30 00:00");

  const window = weekWindow(thursday);
  assert.equal(formatLocalDateTime(window.from), "2026-11-30 00:00");
  assert.equal(formatLocalDateTime(window.to), "2026-12-07 00:00");
});

test("周日仍属于本周", () => {
  const sunday = parseLocalDateTime("2026-12-06 23:59");
  assert.equal(formatLocalDate(startOfLocalWeek(sunday)), "2026-11-30");
});

test("addLocalDays 跨月跨年正确", () => {
  const ts = parseLocalDateTime("2026-12-31 23:30");
  assert.equal(formatLocalDateTime(addLocalDays(ts, 1)), "2027-01-01 23:30");
  assert.equal(formatLocalDateTime(addLocalDays(ts, -31)), "2026-11-30 23:30");
});

test("解析与格式化可往返", () => {
  const ts = parseLocalDateTime("2026-03-05 08:07");
  assert.equal(formatLocalDateTime(ts), "2026-03-05 08:07");
  assert.equal(formatLocalDate(ts), "2026-03-05");
  assert.equal(
    parseLocalDateTime("2026-03-05T08:07"),
    ts,
  );
});

test("isInWindow 使用半开区间", () => {
  const event = {
    startAt: parseLocalDateTime("2026-12-01 10:00"),
    endAt: parseLocalDateTime("2026-12-01 11:00"),
  };
  const from = parseLocalDateTime("2026-12-01 09:00");
  const to = parseLocalDateTime("2026-12-01 12:00");
  assert.equal(isInWindow(event, from, to), true);
  assert.equal(isInWindow(event, to, addLocalDays(to, 1)), false);
  // 正好在窗口结束开始的点事件不属于本窗口
  const point = { startAt: to, endAt: null };
  assert.equal(isInWindow(point, from, to), false);
  assert.equal(isInWindow(point, to, addLocalDays(to, 1)), true);
});

test("跨天事件在第二天窗口也能查到", () => {
  const event = {
    startAt: parseLocalDateTime("2026-12-01 22:00"),
    endAt: parseLocalDateTime("2026-12-02 02:00"),
  };
  const day2 = {
    from: parseLocalDateTime("2026-12-02 00:00"),
    to: parseLocalDateTime("2026-12-03 00:00"),
  };
  assert.equal(isInWindow(event, day2.from, day2.to), true);
});

test("时间点事件的有效结束等于开始", () => {
  const start = parseLocalDateTime("2026-12-01 10:00");
  assert.equal(effectiveEnd({ startAt: start, endAt: null }), start);
});

test("isSameLocalDay 与 startOfLocalDay", () => {
  const a = parseLocalDateTime("2026-12-01 00:01");
  const b = parseLocalDateTime("2026-12-01 23:59");
  const c = parseLocalDateTime("2026-12-02 00:00");
  assert.equal(isSameLocalDay(a, b), true);
  assert.equal(isSameLocalDay(b, c), false);
  assert.equal(formatLocalDateTime(startOfLocalDay(b)), "2026-12-01 00:00");
});
