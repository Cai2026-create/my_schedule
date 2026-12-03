/** 编解码端口：导入导出格式可替换（JSON 先行，以后可加 CSV/ICS）。 */

import type {
  EventRecord,
  EventStatus,
  EventWithReminders,
  ReminderKind,
  ReminderRecord,
} from "../core/model.ts";

export type ExportedEvent = EventRecord & { reminders: ReminderRecord[] };

export interface ExportDocument {
  format: string;
  version: number;
  exportedAt: string;
  events: ExportedEvent[];
}

export interface DecodedReminder {
  id?: string;
  kind: ReminderKind;
  offsetMinutes: number | null;
  dayOffset: number | null;
  timeOfDay: string | null;
  fireAt: number;
  firedAt: number | null;
  missed: boolean;
}

export interface DecodedEvent {
  id?: string;
  title: string;
  description: string;
  startAt: number;
  endAt: number | null;
  important: boolean;
  status: EventStatus;
  completedAt: number | null;
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
  reminders: DecodedReminder[];
}

export interface DecodeError {
  index: number;
  message: string;
}

export interface DecodeResult {
  events: DecodedEvent[];
  errors: DecodeError[];
}

export interface EventCodec {
  encode(items: readonly EventWithReminders[], now: number): ExportDocument;
  stringify(document: ExportDocument): string;
  decode(text: string): DecodeResult;
}
