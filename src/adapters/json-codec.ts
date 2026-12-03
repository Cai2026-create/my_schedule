/**
 * JSON 导入导出格式。
 *
 * 导出带 format/version，导入按条目校验：坏一条只跳过一条，不整单失败。
 * fireAt 是物化值，导入时按 startAt + 提醒规格重算，避免手改 JSON 后不一致。
 */

import { DomainError } from "../core/errors.ts";
import {
  MAX_REMINDERS_PER_EVENT,
  type EventWithReminders,
  type ReminderKind,
} from "../core/model.ts";
import {
  normalizeEventFields,
  normalizeReminder,
} from "../core/rules.ts";
import type {
  DecodedEvent,
  DecodedReminder,
  DecodeError,
  DecodeResult,
  EventCodec,
  ExportDocument,
} from "../ports/codec.ts";

export const EXPORT_FORMAT = "agenda/events";
export const EXPORT_VERSION = 1;

export function encodeExport(
  items: readonly EventWithReminders[],
  now: number,
): ExportDocument {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date(now).toISOString(),
    events: items.map(({ event, reminders }) => ({
      ...event,
      reminders: reminders.map((reminder) => ({ ...reminder })),
    })),
  };
}

export function stringifyExport(document: ExportDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

export function decodeExport(text: string): DecodeResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new DomainError(
      "VALIDATION",
      `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof raw !== "object" || raw === null) {
    throw new DomainError("VALIDATION", "导入文件不是 JSON 对象");
  }
  const doc = raw as Record<string, unknown>;
  if (doc.format !== EXPORT_FORMAT) {
    throw new DomainError(
      "VALIDATION",
      `不支持的文件格式: ${String(doc.format)}`,
    );
  }
  if (doc.version !== EXPORT_VERSION) {
    throw new DomainError(
      "VALIDATION",
      `不支持的版本: ${String(doc.version)}（当前支持 ${EXPORT_VERSION}）`,
    );
  }
  if (!Array.isArray(doc.events)) {
    throw new DomainError("VALIDATION", "events 必须是数组");
  }

  const events: DecodedEvent[] = [];
  const errors: DecodeError[] = [];
  doc.events.forEach((item, index) => {
    try {
      events.push(decodeEvent(item));
    } catch (error) {
      errors.push({
        index,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return { events, errors };
}

function decodeEvent(raw: unknown): DecodedEvent {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("不是对象");
  }
  const item = raw as Record<string, unknown>;

  const fields = normalizeEventFields({
    title: item.title as string,
    description: item.description as string | undefined,
    startAt: item.startAt as number,
    endAt: (item.endAt ?? null) as number | null,
    important: item.important as boolean | undefined,
  });

  const status = item.status;
  if (status !== "todo" && status !== "done") {
    throw new Error(`status 无效: ${String(status)}`);
  }

  const completedAt = nullableInteger(item.completedAt, "completedAt");
  const deletedAt = nullableInteger(item.deletedAt, "deletedAt");
  const createdAt = optionalInteger(item.createdAt, "createdAt", 0);
  const updatedAt = optionalInteger(item.updatedAt, "updatedAt", createdAt);

  const rawReminders = item.reminders ?? [];
  if (!Array.isArray(rawReminders)) {
    throw new Error("reminders 必须是数组");
  }
  if (rawReminders.length > MAX_REMINDERS_PER_EVENT) {
    throw new Error(`提醒最多 ${MAX_REMINDERS_PER_EVENT} 个`);
  }
  const reminders = rawReminders.map((reminder, index) => {
    try {
      return decodeReminder(reminder, fields.startAt);
    } catch (error) {
      throw new Error(
        `第 ${index + 1} 个提醒无效: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });

  return {
    id: optionalId(item.id),
    ...fields,
    status,
    completedAt,
    deletedAt,
    createdAt,
    updatedAt,
    reminders,
  };
}

function decodeReminder(raw: unknown, startAt: number): DecodedReminder {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("不是对象");
  }
  const item = raw as Record<string, unknown>;
  const normalized = normalizeReminder(
    {
      kind: item.kind as ReminderKind,
      offsetMinutes: (item.offsetMinutes ?? null) as number | null,
      dayOffset: (item.dayOffset ?? null) as number | null,
      timeOfDay: (item.timeOfDay ?? null) as string | null,
    },
    startAt,
  );
  const missed = item.missed === undefined ? false : Boolean(item.missed);
  return {
    id: optionalId(item.id),
    ...normalized,
    firedAt: nullableInteger(item.firedAt, "firedAt"),
    missed,
  };
}

function optionalId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("id 必须是非空字符串");
  }
  return value;
}

function nullableInteger(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${field} 必须是整数`);
  }
  return value;
}

function optionalInteger(
  value: unknown,
  field: string,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${field} 必须是整数`);
  }
  return value;
}

/** 默认 JSON 编解码器。 */
export const jsonEventCodec: EventCodec = {
  encode: encodeExport,
  stringify: stringifyExport,
  decode: decodeExport,
};
