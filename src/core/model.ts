/**
 * 领域模型：只放类型与常量，不放任何 I/O。
 *
 * 时间统一用 epoch 毫秒（number）保存，展示时再转成本地时间。
 * endAt 为 null 表示"时间点"（例如作业截止），否则表示"时间段"（活动/考试）。
 */

export const TITLE_MAX_LENGTH = 200;
export const DESCRIPTION_MAX_LENGTH = 10_000;
export const MAX_REMINDERS_PER_EVENT = 10;

export type EventStatus = "todo" | "done";

export interface EventRecord {
  id: string;
  title: string;
  description: string;
  startAt: number;
  endAt: number | null;
  important: boolean;
  status: EventStatus;
  /** 完成时刻；撤回完成时清空。归档清理按它计算。 */
  completedAt: number | null;
  /** 非空表示在回收站。 */
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type ReminderKind = "relative" | "absolute";

export interface ReminderRecord {
  id: string;
  eventId: string;
  kind: ReminderKind;
  /** 相对提醒：提前多少分钟。 */
  offsetMinutes: number | null;
  /** 绝对提醒：相对事件日期的天数偏移（正数 = 提前，0 = 当天）。 */
  dayOffset: number | null;
  /** 绝对提醒：本地时刻 HH:MM。 */
  timeOfDay: string | null;
  /** 物化的触发时刻，调度器只查它。 */
  fireAt: number;
  /** 已处理时刻（投递或补报）；为空表示待处理。 */
  firedAt: number | null;
  /** 是否为"错过后的补报"，而不是准点投递。 */
  missed: boolean;
}

export interface ReminderInput {
  kind: ReminderKind;
  offsetMinutes?: number | null;
  dayOffset?: number | null;
  timeOfDay?: string | null;
}

export interface EventInput {
  title: string;
  description?: string;
  startAt: number;
  endAt?: number | null;
  important?: boolean;
  reminders?: ReminderInput[];
}

export interface EventPatch {
  title?: string;
  description?: string;
  startAt?: number;
  endAt?: number | null;
  important?: boolean;
  reminders?: ReminderInput[];
}

export interface EventWithReminders {
  event: EventRecord;
  reminders: ReminderRecord[];
}

export type StatusFilter = "todo" | "done" | "all";

export interface EventFilter {
  status: StatusFilter;
  importantOnly: boolean;
  keyword?: string;
}

export const DEFAULT_FILTER: EventFilter = {
  status: "todo",
  importantOnly: false,
};
