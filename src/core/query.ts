/** 查询谓词：标题/描述匹配、状态与重要性筛选、LIKE 转义。 */

import {
  DEFAULT_FILTER,
  type EventFilter,
  type EventRecord,
  type StatusFilter,
} from "./model.ts";
import { DomainError } from "./errors.ts";

export function normalizeFilter(filter?: Partial<EventFilter>): EventFilter {
  const status = filter?.status ?? DEFAULT_FILTER.status;
  if (!isStatusFilter(status)) {
    throw new DomainError("VALIDATION", `未知筛选状态: ${String(status)}`);
  }
  if (
    filter?.importantOnly !== undefined &&
    typeof filter.importantOnly !== "boolean"
  ) {
    throw new DomainError("VALIDATION", "importantOnly 必须是布尔值");
  }
  const keyword = filter?.keyword?.trim();
  return {
    status,
    importantOnly: filter?.importantOnly ?? false,
    ...(keyword ? { keyword } : {}),
  };
}

export function normalizeKeyword(keyword?: string): string {
  return (keyword ?? "").trim().toLowerCase();
}

/** 标题或描述包含关键词（ASCII 不区分大小写，中文按原样子串匹配）。 */
export function matchesKeyword(
  event: Pick<EventRecord, "title" | "description">,
  keyword?: string,
): boolean {
  const kw = normalizeKeyword(keyword);
  if (!kw) return true;
  return (
    event.title.toLowerCase().includes(kw) ||
    event.description.toLowerCase().includes(kw)
  );
}

export function matchesFilter(
  event: Pick<EventRecord, "title" | "description" | "status" | "important">,
  filter: EventFilter,
): boolean {
  if (filter.status !== "all" && event.status !== filter.status) {
    return false;
  }
  if (filter.importantOnly && !event.important) {
    return false;
  }
  return matchesKeyword(event, filter.keyword);
}

/** 转义 LIKE 通配符，配合 ESCAPE '\' 使用。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function isStatusFilter(value: unknown): value is StatusFilter {
  return value === "todo" || value === "done" || value === "all";
}
