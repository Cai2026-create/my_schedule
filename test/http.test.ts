/** HTTP API 集成测试：真实监听 127.0.0.1:0，走 fetch 全链路。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHttpServer } from "../src/adapters/http/server.ts";
import type { RunningHttpServer } from "../src/adapters/http/server.ts";
import { createApp } from "../src/container.ts";
import type { App } from "../src/container.ts";
import { FixedClock } from "../src/ports/clock.ts";
import type { NotificationPayload, Notifier } from "../src/ports/notifier.ts";

/** 本地 2026-12-03（周四）09:00。 */
const T0 = new Date(2026, 11, 3, 9, 0, 0).getTime();

interface Harness {
  app: App;
  http: RunningHttpServer;
  dir: string;
  close(): Promise<void>;
}

async function setup(
  options: { maxBodyBytes?: number; notifier?: Notifier } = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "agenda-http-"));
  const clock = new FixedClock(T0);
  const app = await createApp({
    dataDir: dir,
    dbPath: ":memory:",
    clock,
    notifier: options.notifier,
  });
  const http = await startHttpServer(app, {
    port: 0,
    host: "127.0.0.1",
    maxBodyBytes: options.maxBodyBytes,
  });
  return {
    app,
    http,
    dir,
    async close() {
      await http.close();
      await app.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows 上偶尔还有句柄未释放，临时目录交给系统清。
      }
    },
  };
}

interface CallResult<T> {
  status: number;
  body: T;
}

async function call<T>(
  harness: Harness,
  path: string,
  init: RequestInit = {},
): Promise<CallResult<T>> {
  const response = await fetch(`${harness.http.url}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "数学作业",
    description: "第三章习题",
    startAt: "2026-12-04T10:00:00+08:00",
    endAt: "2026-12-04T11:30:00+08:00",
    important: true,
    reminders: [{ kind: "relative", offsetMinutes: 60 }],
    ...overrides,
  };
}

test("健康检查返回 ok", async () => {
  const h = await setup();
  try {
    const { status, body } = await call<{ ok: boolean; now: number }>(
      h,
      "/api/health",
    );
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.now, T0);
  } finally {
    await h.close();
  }
});

test("创建事件、按 id 查询、周视图可见", async () => {
  const h = await setup();
  try {
    const created = await call<{
      event: { id: string; status: string; important: boolean };
      reminders: Array<{ fireAt: number; missed: boolean }>;
    }>(h, "/api/events", { method: "POST", body: JSON.stringify(createBody()) });
    assert.equal(created.status, 201);
    assert.equal(created.body.event.status, "todo");
    assert.equal(created.body.event.important, true);
    assert.equal(created.body.reminders.length, 1);
    assert.equal(
      created.body.reminders[0]?.fireAt,
      Date.parse("2026-12-04T10:00:00+08:00") - 3_600_000,
    );

    const id = created.body.event.id;
    const got = await call<{ event: { id: string } }>(h, `/api/events/${id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.event.id, id);

    const week = await call<Array<{ event: { id: string }; overdue: boolean }>>(
      h,
      "/api/agenda/week?anchor=2026-12-03T12:00:00%2B08:00",
    );
    assert.equal(week.status, 200);
    assert.equal(week.body.length, 1);
    assert.equal(week.body[0]?.event.id, id);
    assert.equal(week.body[0]?.overdue, false);

    const window = await call<unknown[]>(
      h,
      "/api/events?from=2026-12-01T00:00:00%2B08:00&to=2026-12-08T00:00:00%2B08:00&status=all",
    );
    assert.equal(window.body.length, 1);
  } finally {
    await h.close();
  }
});

test("PATCH 修改标题、重要标记与时间", async () => {
  const h = await setup();
  try {
    const created = await call<{ event: { id: string } }>(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(createBody()),
    });
    const id = created.body.event.id;
    const patched = await call<{
      event: { title: string; important: boolean; startAt: number };
      reminders: Array<{ fireAt: number }>;
    }>(h, `/api/events/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: "数学作业（改）",
        important: false,
        startAt: "2026-12-04T09:00:00+08:00",
      }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.event.title, "数学作业（改）");
    assert.equal(patched.body.event.important, false);
    assert.equal(
      patched.body.event.startAt,
      Date.parse("2026-12-04T09:00:00+08:00"),
    );
    assert.equal(patched.body.reminders[0]?.fireAt, Date.parse("2026-12-04T08:00:00+08:00"));
  } finally {
    await h.close();
  }
});

test("完成、撤回、软删除与恢复", async () => {
  const h = await setup();
  try {
    const created = await call<{ event: { id: string } }>(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(createBody()),
    });
    const id = created.body.event.id;

    const done = await call<{ event: { status: string; completedAt: number | null } }>(
      h,
      `/api/events/${id}/complete`,
      { method: "POST" },
    );
    assert.equal(done.body.event.status, "done");
    assert.equal(done.body.event.completedAt, T0);

    const reopened = await call<{ event: { status: string; completedAt: number | null } }>(
      h,
      `/api/events/${id}/reopen`,
      { method: "POST" },
    );
    assert.equal(reopened.body.event.status, "todo");
    assert.equal(reopened.body.event.completedAt, null);

    const deleted = await call<{ event: { deletedAt: number | null } }>(
      h,
      `/api/events/${id}`,
      { method: "DELETE" },
    );
    assert.equal(deleted.body.event.deletedAt, T0);

    const stillGet = await call<{ event: { id: string } }>(h, `/api/events/${id}`);
    assert.equal(stillGet.status, 200);

    const restored = await call<{ event: { deletedAt: number | null } }>(
      h,
      `/api/events/${id}/restore`,
      { method: "POST" },
    );
    assert.equal(restored.body.event.deletedAt, null);
  } finally {
    await h.close();
  }
});

test("搜索与未来 N 天", async () => {
  const h = await setup();
  try {
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(createBody()),
    });
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify({
        title: "买菜",
        startAt: "2026-12-06T18:00:00+08:00",
      }),
    });

    const search = await call<{
      keyword: string;
      total: number;
      items: Array<{ event: { title: string } }>;
    }>(h, "/api/search?q=%E6%95%B0%E5%AD%A6");
    assert.equal(search.status, 200);
    assert.equal(search.body.total, 1);
    assert.equal(search.body.items[0]?.event.title, "数学作业");

    const upcoming = await call<Array<{ event: { title: string } }>>(
      h,
      "/api/agenda/upcoming?days=30",
    );
    assert.equal(upcoming.status, 200);
    assert.equal(upcoming.body.length, 2);
  } finally {
    await h.close();
  }
});

test("非法入参返回 400，不存在的资源返回 404", async () => {
  const h = await setup();
  try {
    const badCreate = await call<{ error: { code: string } }>(h, "/api/events", {
      method: "POST",
      body: JSON.stringify({}),
    });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.body.error.code, "VALIDATION");

    const badDate = await call<{ error: { code: string } }>(
      h,
      "/api/agenda/week?anchor=not-a-date",
    );
    assert.equal(badDate.status, 400);

    const emptySearch = await call<{ error: { code: string } }>(h, "/api/search");
    assert.equal(emptySearch.status, 400);

    const missing = await call<{ error: { code: string } }>(h, "/api/events/nope");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "NOT_FOUND");

    const unknown = await call<{ error: { code: string } }>(h, "/api/nope");
    assert.equal(unknown.status, 404);
  } finally {
    await h.close();
  }
});

test("导出后按 append 导入，事件数量翻倍", async () => {
  const h = await setup();
  try {
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(createBody()),
    });
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify({
        title: "买菜",
        startAt: "2026-12-06T18:00:00+08:00",
      }),
    });

    const exported = await call<{ format: string; events: unknown[] }>(
      h,
      "/api/export",
    );
    assert.equal(exported.status, 200);
    assert.equal(exported.body.format, "agenda/events");
    assert.equal(exported.body.events.length, 2);

    const imported = await call<{
      mode: string;
      imported: number;
      failures: unknown[];
    }>(h, "/api/import?mode=append", {
      method: "POST",
      body: JSON.stringify(exported.body),
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.body.mode, "append");
    assert.equal(imported.body.imported, 2);
    assert.equal(imported.body.failures.length, 0);

    const again = await call<{ events: unknown[] }>(h, "/api/export");
    assert.equal(again.body.events.length, 4);
  } finally {
    await h.close();
  }
});

test("提醒 tick 到点后投递一次", async () => {
  const h = await setup();
  try {
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(
        createBody({
          title: "考试",
          startAt: "2026-12-03T10:00:00+08:00",
          endAt: "2026-12-03T12:00:00+08:00",
          reminders: [{ kind: "relative", offsetMinutes: 30 }],
        }),
      ),
    });

    (h.app.clock as FixedClock).advance(31 * 60_000);
    const first = await call<{ delivered: unknown[]; missed: unknown[] }>(
      h,
      "/api/reminders/tick",
      { method: "POST" },
    );
    assert.equal(first.status, 200);
    assert.equal(first.body.delivered.length, 1);
    assert.equal(first.body.missed.length, 0);

    const second = await call<{ delivered: unknown[] }>(h, "/api/reminders/tick", {
      method: "POST",
    });
    assert.equal(second.body.delivered.length, 0);
  } finally {
    await h.close();
  }
});

test("清理接口：完成事件 13 个月后可预览并永久删除", async () => {
  const h = await setup();
  try {
    const created = await call<{ event: { id: string } }>(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(createBody()),
    });
    const id = created.body.event.id;
    await call(h, `/api/events/${id}/complete`, { method: "POST" });

    (h.app.clock as FixedClock).advance(400 * 24 * 60 * 60 * 1000);

    const preview = await call<{ count: number; items: unknown[] }>(
      h,
      "/api/maintenance/preview?kind=archive",
    );
    assert.equal(preview.status, 200);
    assert.equal(preview.body.count, 1);

    const purged = await call<{
      count: number;
      dryRun: boolean;
      backupPath: string | null;
    }>(h, "/api/maintenance/purge", {
      method: "POST",
      body: JSON.stringify({ kind: "archive", dryRun: false }),
    });
    assert.equal(purged.status, 200);
    assert.equal(purged.body.dryRun, false);
    assert.equal(purged.body.count, 1);
    assert.ok(purged.body.backupPath);

    const gone = await call(h, `/api/events/${id}`);
    assert.equal(gone.status, 404);
  } finally {
    await h.close();
  }
});

test("并发 tick 只投递一次", async () => {
  class SlowNotifier implements Notifier {
    readonly sent: NotificationPayload[] = [];
    async deliver(payload: NotificationPayload): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 40));
      this.sent.push(payload);
    }
  }
  const slow = new SlowNotifier();

  const h = await setup({ notifier: slow });
  try {
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify(
        createBody({
          title: "并发提醒",
          startAt: "2026-12-03T10:00:00+08:00",
          reminders: [{ kind: "relative", offsetMinutes: 30 }],
        }),
      ),
    });
    (h.app.clock as FixedClock).advance(31 * 60_000);

    const [a, b] = await Promise.all([
      call<{ delivered: unknown[] }>(h, "/api/reminders/tick", { method: "POST" }),
      call<{ delivered: unknown[] }>(h, "/api/reminders/tick", { method: "POST" }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal((slow as unknown as { sent: unknown[] }).sent.length, 1);
    assert.equal(a.body.delivered.length, 1);
    assert.equal(b.body.delivered.length, 1);
  } finally {
    await h.close();
  }
});

test("请求体超限返回 413 JSON，服务仍健康", async () => {
  const h = await setup({ maxBodyBytes: 64 });
  try {
    const oversized = "x".repeat(500);
    const { status, body } = await call<{ error: { code: string } }>(
      h,
      "/api/events",
      {
        method: "POST",
        body: JSON.stringify({ title: oversized, startAt: T0 }),
      },
    );
    assert.equal(status, 413);
    assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");

    const health = await call<{ ok: boolean }>(h, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
  } finally {
    await h.close();
  }
});

test("非法百分号编码返回 400", async () => {
  const h = await setup();
  try {
    const single = await call<{ error: { code: string } }>(
      h,
      "/api/events/%ZZ",
    );
    assert.equal(single.status, 400);
    assert.equal(single.body.error.code, "VALIDATION");

    const action = await call<{ error: { code: string } }>(
      h,
      "/api/events/%E0%A4%A/complete",
      { method: "POST" },
    );
    assert.equal(action.status, 400);
    assert.equal(action.body.error.code, "VALIDATION");
  } finally {
    await h.close();
  }
});

test("query 接受 epoch 数字字符串，纯日期按本地时区", async () => {
  const h = await setup();
  try {
    await call(h, "/api/events", {
      method: "POST",
      body: JSON.stringify({
        title: "凌晨事件",
        startAt: "2026-12-07T00:30:00+08:00",
      }),
    });

    const byEpoch = await call<unknown[]>(
      h,
      `/api/events?from=${T0}&to=${new Date(2026, 11, 8).getTime()}`,
    );
    assert.equal(byEpoch.status, 200);
    assert.equal(byEpoch.body.length, 1);

    const byDate = await call<unknown[]>(
      h,
      "/api/events?from=2026-12-07&to=2026-12-08",
    );
    assert.equal(byDate.status, 200);
    assert.equal(byDate.body.length, 1);

    const invalid = await call<{ error: { code: string } }>(
      h,
      "/api/events?from=2026-02-30&to=2026-03-02",
    );
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, "VALIDATION");
  } finally {
    await h.close();
  }
});

test("HEAD 按 GET 处理，未知方法返回 405 + Allow", async () => {
  const h = await setup();
  try {
    const head = await fetch(`${h.http.url}/api/health`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const wrong = await fetch(`${h.http.url}/api/events`, { method: "PUT" });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get("allow"), "GET, HEAD, POST");
    const body = (await wrong.json()) as { error: { code: string } };
    assert.equal(body.error.code, "METHOD_NOT_ALLOWED");
  } finally {
    await h.close();
  }
});

test("静态页面、脚本与样式可访问，未知资源 404", async () => {
  const h = await setup();
  try {
    const home = await fetch(`${h.http.url}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /text\/html/);
    const html = await home.text();
    assert.match(html, /日程/);
    assert.match(html, /\/assets\/app\.js/);

    const script = await fetch(`${h.http.url}/assets/app.js`);
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type") ?? "", /javascript/);
    assert.match(await script.text(), /function renderWeek/);

    const style = await fetch(`${h.http.url}/assets/styles.css`);
    assert.equal(style.status, 200);
    assert.match(await style.text(), /--accent/);

    const missing = await fetch(`${h.http.url}/assets/nope.js`);
    assert.equal(missing.status, 404);

    const traversal = await fetch(`${h.http.url}/%2e%2e/package.json`);
    assert.equal(traversal.status, 404);
  } finally {
    await h.close();
  }
});
