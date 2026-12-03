/**
 * 时间工具：全部按"本地时间"计算（国内无夏令时，直接可用）。
 * 存储层用 epoch 毫秒，这里负责周边界、日边界与格式化。
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export interface TimeWindow {
  from: number;
  to: number;
}

/** 本地当天 00:00。 */
export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * 按"本地日历日"加减天数，保留时分秒。
 * 用 Date 构造器而不是 +86400000，跨月/跨年/夏令时都不会错。
 */
export function addLocalDays(ts: number, days: number): number {
  const d = new Date(ts);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + days,
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    d.getMilliseconds(),
  ).getTime();
}

/** 本周一 00:00（周一为一周起点）。 */
export function startOfLocalWeek(ts: number): number {
  const dayStart = startOfLocalDay(ts);
  const d = new Date(dayStart);
  const offset = (d.getDay() + 6) % 7; // 周一 = 0，周日 = 6
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime();
}

/** 给定任意时刻，返回它所在自然周 [周一 00:00, 下周一 00:00)。 */
export function weekWindow(anchor: number): TimeWindow {
  const from = startOfLocalWeek(anchor);
  return { from, to: addLocalDays(from, 7) };
}

/** 由本地年月日时分构造时间戳。month 为 1-12。 */
export function combineLocalDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

/** 解析 "YYYY-MM-DD HH:mm" 或 "YYYY-MM-DDTHH:mm" 为本地时间戳。 */
export function parseLocalDateTime(text: string): number {
  const m = LOCAL_DATE_TIME.exec(text.trim());
  if (!m) {
    throw new Error(`无法解析本地时间: ${text}`);
  }
  const [, y, mo, d, h, mi] = m;
  return combineLocalDateTime(Number(y), Number(mo), Number(d), Number(h), Number(mi));
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 格式化为 "YYYY-MM-DD HH:mm"（本地）。 */
export function formatLocalDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours(),
  )}:${pad2(d.getMinutes())}`;
}

/** 格式化为 "YYYY-MM-DD"（本地）。 */
export function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 两个时刻是否落在同一个本地自然日。 */
export function isSameLocalDay(a: number, b: number): boolean {
  return startOfLocalDay(a) === startOfLocalDay(b);
}

/** 有效结束时刻：时间点事件等于开始时刻。 */
export function effectiveEnd(event: { startAt: number; endAt: number | null }): number {
  return event.endAt ?? event.startAt;
}

/**
 * 窗口重叠判断（周视图与 30 天列表共用）。
 *
 * 区间约定为半开区间 [from, to)：
 * - 时间段：start < to 且 end > from；
 * - 时间点：start 落在 [from, to) 内。
 *
 * 不能用 "start BETWEEN from AND to"，否则跨天事件会漏。
 */
export function isInWindow(
  event: { startAt: number; endAt: number | null },
  from: number,
  to: number,
): boolean {
  if (event.startAt >= to) return false;
  if (event.endAt !== null) return event.endAt > from;
  return event.startAt >= from;
}
