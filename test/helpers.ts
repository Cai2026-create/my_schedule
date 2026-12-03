/** 测试小工具。 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventRecord } from "../src/core/model.ts";
import type { DomainError } from "../src/core/errors.ts";

export function makeTempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "agenda-test-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function makeEvent(
  id: string,
  startAt: number,
  endAt: number | null,
  overrides: Partial<EventRecord> = {},
): EventRecord {
  return {
    id,
    title: `事件-${id}`,
    description: "",
    startAt,
    endAt,
    important: false,
    status: "todo",
    completedAt: null,
    deletedAt: null,
    createdAt: startAt - 86_400_000,
    updatedAt: startAt - 86_400_000,
    ...overrides,
  };
}

export async function rejectsCode(
  fn: () => Promise<unknown>,
  code: DomainError["code"],
): Promise<void> {
  const assert = await import("node:assert/strict");
  await assert.rejects(fn, (error: unknown) => {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code: unknown }).code === code
    );
  });
}
