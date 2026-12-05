/** 领域规则：校验、状态流转、提醒时刻计算、逾期判断。纯函数，无 I/O。 */

import { DomainError } from "./errors.ts";
import {
  DESCRIPTION_MAX_LENGTH,
  MAX_REMINDERS_PER_EVENT,
  TITLE_MAX_LENGTH,
  type EventInput,
  type EventPatch,
  type EventRecord,
  type EventStatus,
  type ReminderInput,
  type ReminderKind,
} from "./model.ts";
import {
  addLocalDays,
  combineLocalDateTime,
  effectiveEnd,
  startOfLocalDay,
} from "./time.ts";

export interface NormalizedEventFields {
  title: string;
  description: string;
  startAt: number;
  endAt: number | null;
  important: boolean;
}

export interface NormalizedReminder {
  kind: ReminderKind;
  offsetMinutes: number | null;
  dayOffset: number | null;
  timeOfDay: string | null;
  fireAt: number;
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_OFFSET_MINUTES = 525_600; // 一年
const MAX_DAY_OFFSET = 3_650;

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** JS Date 能表示的范围（超出后 getTime() 为 NaN）。 */
function isRepresentableTimestamp(value: number): boolean {
  return !Number.isNaN(new Date(value).getTime());
}

const graphemeSegmenter = new Intl.Segmenter("zh", {
  granularity: "grapheme",
});

/** 按用户可见字符计数：emoji（含 ZWJ 组合）和组合字符都算 1 个字。 */
export function countCharacters(text: string): number {
  return [...graphemeSegmenter.segment(text)].length;
}

/** 校验并归一化事件字段（不处理 reminders 的存储细节）。 */
export function normalizeEventFields(input: EventInput): NormalizedEventFields {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length === 0) {
    throw new DomainError("VALIDATION", "标题不能为空");
  }
  if (countCharacters(title) > TITLE_MAX_LENGTH) {
    throw new DomainError("VALIDATION", `标题不能超过 ${TITLE_MAX_LENGTH} 字`);
  }

  const description = input.description ?? "";
  if (typeof description !== "string") {
    throw new DomainError("VALIDATION", "描述必须是文本");
  }
  if (countCharacters(description) > DESCRIPTION_MAX_LENGTH) {
    throw new DomainError("VALIDATION", `描述不能超过 ${DESCRIPTION_MAX_LENGTH} 字`);
  }

  if (!isSafeInteger(input.startAt) || !isRepresentableTimestamp(input.startAt)) {
    throw new DomainError("VALIDATION", "开始时间无效");
  }
  const startAt = input.startAt;

  let endAt = input.endAt ?? null;
  if (endAt !== null) {
    if (!isSafeInteger(endAt) || !isRepresentableTimestamp(endAt)) {
      throw new DomainError("VALIDATION", "结束时间无效");
    }
    if (endAt < startAt) {
      throw new DomainError("VALIDATION", "结束时间不能早于开始时间");
    }
    // 零长度区间没有额外信息，统一视为时间点，避免窗口起点包含性不一致。
    if (endAt === startAt) endAt = null;
  }

  if (input.important !== undefined && typeof input.important !== "boolean") {
    throw new DomainError("VALIDATION", "重要标记必须是布尔值");
  }

  if (input.reminders !== undefined) {
    if (!Array.isArray(input.reminders)) {
      throw new DomainError("VALIDATION", "提醒必须是数组");
    }
    if (input.reminders.length > MAX_REMINDERS_PER_EVENT) {
      throw new DomainError(
        "VALIDATION",
        `每条日程最多 ${MAX_REMINDERS_PER_EVENT} 个提醒`,
      );
    }
  }

  return {
    title,
    description,
    startAt,
    endAt,
    important: Boolean(input.important),
  };
}

/**
 * 校验提醒输入并计算触发时刻。
 *
 * - 相对：提前 offsetMinutes 分钟；
 * - 绝对：事件日期前 dayOffset 天的 timeOfDay（本地时刻），
 *   dayOffset 为正表示提前，0 表示当天。
 *
 * 触发时刻必须早于事件开始时间。
 */
export function normalizeReminder(
  input: ReminderInput,
  startAt: number,
): NormalizedReminder {
  if (!input || typeof input !== "object") {
    throw new DomainError("VALIDATION", "提醒必须是对象");
  }
  if (input.kind !== "relative" && input.kind !== "absolute") {
    throw new DomainError("VALIDATION", "提醒类型无效");
  }

  let offsetMinutes: number | null = null;
  let dayOffset: number | null = null;
  let timeOfDay: string | null = null;
  let fireAt: number;

  if (input.kind === "relative") {
    if (!isSafeInteger(input.offsetMinutes) || input.offsetMinutes <= 0) {
      throw new DomainError("VALIDATION", "相对提醒需要正整数分钟数");
    }
    if (input.offsetMinutes > MAX_OFFSET_MINUTES) {
      throw new DomainError("VALIDATION", "相对提醒不能超过一年");
    }
    if (input.dayOffset != null || input.timeOfDay != null) {
      throw new DomainError("VALIDATION", "相对提醒不能携带绝对时间字段");
    }
    offsetMinutes = input.offsetMinutes;
    fireAt = startAt - offsetMinutes * 60_000;
  } else {
    if (input.offsetMinutes != null) {
      throw new DomainError("VALIDATION", "绝对提醒不能携带相对偏移");
    }
    const offset = input.dayOffset ?? 0;
    if (!isSafeInteger(offset) || Math.abs(offset) > MAX_DAY_OFFSET) {
      throw new DomainError("VALIDATION", "绝对提醒的天数偏移无效");
    }
    const tod = input.timeOfDay;
    if (typeof tod !== "string" || !TIME_OF_DAY.test(tod)) {
      throw new DomainError("VALIDATION", "绝对提醒的时刻必须是 HH:MM");
    }
    dayOffset = offset;
    timeOfDay = tod;
    const [hh, mm] = tod.split(":").map(Number) as [number, number];
    const base = new Date(addLocalDays(startOfLocalDay(startAt), -offset));
    fireAt = combineLocalDateTime(
      base.getFullYear(),
      base.getMonth() + 1,
      base.getDate(),
      hh,
      mm,
    );
  }

  if (fireAt >= startAt) {
    throw new DomainError("VALIDATION", "提醒时间必须早于日程开始时间");
  }

  return { kind: input.kind, offsetMinutes, dayOffset, timeOfDay, fireAt };
}

/** 未完成且已过有效结束时刻。 */
export function isOverdue(
  event: Pick<EventRecord, "status" | "deletedAt" | "startAt" | "endAt">,
  now: number,
): boolean {
  return (
    event.deletedAt === null &&
    event.status === "todo" &&
    effectiveEnd(event) < now
  );
}

/** 状态流转：完成时写入 completedAt（幂等），撤回时清空。 */
export function applyStatus(
  event: EventRecord,
  status: EventStatus,
  now: number,
): EventRecord {
  if (event.status === status) {
    return event;
  }
  return {
    ...event,
    status,
    completedAt: status === "done" ? (event.completedAt ?? now) : null,
    updatedAt: now,
  };
}

export function hasOwn<T extends object>(obj: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** 把补丁合并到现有事件字段上（reminders 单独处理）。 */
export function mergeEventFields(
  current: EventRecord,
  patch: EventPatch,
): EventInput {
  return {
    title: hasOwn(patch, "title") ? patch.title : current.title,
    description: hasOwn(patch, "description")
      ? patch.description
      : current.description,
    startAt: hasOwn(patch, "startAt") ? patch.startAt : current.startAt,
    endAt: hasOwn(patch, "endAt") ? patch.endAt : current.endAt,
    important: hasOwn(patch, "important") ? patch.important : current.important,
  };
}

/** 两个提醒的"规格"是否相同（不含 fireAt / 投递状态）。 */
export function sameReminderSpec(
  a: Pick<ReminderRecordLike, "kind" | "offsetMinutes" | "dayOffset" | "timeOfDay">,
  b: Pick<ReminderRecordLike, "kind" | "offsetMinutes" | "dayOffset" | "timeOfDay">,
): boolean {
  return (
    a.kind === b.kind &&
    a.offsetMinutes === b.offsetMinutes &&
    a.dayOffset === b.dayOffset &&
    a.timeOfDay === b.timeOfDay
  );
}

interface ReminderRecordLike {
  kind: ReminderKind;
  offsetMinutes: number | null;
  dayOffset: number | null;
  timeOfDay: string | null;
}
