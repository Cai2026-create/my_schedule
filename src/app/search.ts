/** 搜索用例：标题+描述子串匹配，分页返回。 */

import { DomainError } from "../core/errors.ts";
import {
  DEFAULT_FILTER,
  type EventFilter,
  type EventRecord,
  type ReminderRecord,
} from "../core/model.ts";
import { isOverdue } from "../core/rules.ts";
import { normalizeFilter } from "../core/query.ts";
import type { Clock } from "../ports/clock.ts";
import type { EventRepository } from "../ports/repository.ts";

export interface SearchHit {
  event: EventRecord;
  reminders: ReminderRecord[];
  overdue: boolean;
}

export interface SearchResponse {
  keyword: string;
  items: SearchHit[];
  total: number;
  limit: number;
  offset: number;
}

export interface SearchPaging {
  limit?: number;
  offset?: number;
}

const MAX_LIMIT = 200;

export class SearchService {
  private readonly repo: EventRepository;
  private readonly clock: Clock;

  constructor(repo: EventRepository, clock: Clock) {
    this.repo = repo;
    this.clock = clock;
  }

  async search(
    keyword: string,
    filter: EventFilter = DEFAULT_FILTER,
    paging: SearchPaging = {},
  ): Promise<SearchResponse> {
    const trimmed = keyword.trim();
    if (trimmed.length === 0) {
      throw new DomainError("VALIDATION", "请输入搜索关键词");
    }
    if (!Number.isFinite(paging.limit ?? 50)) {
      throw new DomainError("VALIDATION", "limit 必须是有限数字");
    }
    if (!Number.isFinite(paging.offset ?? 0)) {
      throw new DomainError("VALIDATION", "offset 必须是有限数字");
    }
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(paging.limit ?? 50)),
    );
    const offset = Math.max(0, Math.trunc(paging.offset ?? 0));
    const result = await this.repo.search({
      keyword: trimmed,
      filter: normalizeFilter(filter),
      limit,
      offset,
    });
    const now = this.clock.now();
    return {
      keyword: trimmed,
      items: result.items.map(({ event, reminders }) => ({
        event,
        reminders,
        overdue: isOverdue(event, now),
      })),
      total: result.total,
      limit,
      offset,
    };
  }
}
