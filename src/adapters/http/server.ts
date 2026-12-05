/**
 * 本地 HTTP API：给桌面 UI / 手机浏览器用的 JSON 接口。
 *
 * 只绑定 127.0.0.1，无鉴权；请求/响应都用 epoch 毫秒，时间入参也接受 ISO 字符串。
 * 路由:
 *   GET    /api/health
 *   GET    /api/events?from&to&status&important&keyword
 *   GET    /api/events/:id
 *   POST   /api/events
 *   PATCH  /api/events/:id
 *   DELETE /api/events/:id            软删除
 *   POST   /api/events/:id/complete
 *   POST   /api/events/:id/reopen
 *   POST   /api/events/:id/restore
 *   GET    /api/agenda/week?anchor&status&important&keyword
 *   GET    /api/agenda/upcoming?days=30&status&important&keyword
 *   GET    /api/search?q&limit&offset&status&important
 *   POST   /api/reminders/tick
 *   GET    /api/export?includeDeleted=1
 *   POST   /api/import?mode=merge|append|replace
 *   GET    /api/maintenance/preview?kind=archive|recycle&before
 *   POST   /api/maintenance/purge       body { kind, before?, dryRun? }
 */

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DomainError } from "../../core/errors.ts";
import type {
  EventFilter,
  EventInput,
  EventPatch,
  ReminderInput,
  StatusFilter,
} from "../../core/model.ts";
import { DAY_MS, addLocalDays } from "../../core/time.ts";
import { monthsAgo } from "../../config.ts";
import type { App } from "../../container.ts";
import type { ImportMode } from "../../app/transfer.ts";

export const DEFAULT_PORT = 2718;
const DEFAULT_BODY_LIMIT = 20 * 1024 * 1024;
const DEFAULT_ARCHIVE_MONTHS = 12;
const DEFAULT_RECYCLE_DAYS = 30;

/** 静态页面目录：agenda/web。 */
const WEB_ROOT = resolve(
  fileURLToPath(new URL("../../../web/", import.meta.url)),
);
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function serveStaticFile(
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new DomainError("VALIDATION", "路径编码无效");
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = resolve(WEB_ROOT, relative);
  if (filePath !== WEB_ROOT && !filePath.startsWith(WEB_ROOT + sep)) {
    return false;
  }
  let data: Buffer;
  try {
    data = await readFile(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
  res.statusCode = 200;
  res.setHeader(
    "Content-Type",
    MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream",
  );
  res.setHeader("Content-Length", data.length);
  res.setHeader("Cache-Control", "no-cache");
  res.end(data);
  return true;
}

export interface HttpServerOptions {
  host?: string;
  port?: number;
  maxBodyBytes?: number;
}

export interface RunningHttpServer {
  server: Server;
  port: number;
  url: string;
  close(): Promise<void>;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 纯日期按本地时区解释；不存在的日期（如 2 月 30 日）直接报错。 */
function parseLocalDateOnly(text: string, name: string): number | null {
  const match = DATE_ONLY.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day).getTime();
  const date = new Date(parsed);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new DomainError("VALIDATION", `${name} 不是合法日期`);
  }
  return parsed;
}

/** epoch 毫秒（数字或数字字符串）、本地日期、或 ISO 字符串 -> 安全整数时间戳。 */
function toTimestamp(value: unknown, name: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const text = value.trim();
    if (/^-?\d+$/.test(text)) {
      const parsed = Number(text);
      if (Number.isSafeInteger(parsed)) return parsed;
    } else {
      const dateOnly = parseLocalDateOnly(text, name);
      if (dateOnly !== null) return dateOnly;
      const parsed = Date.parse(text);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
  }
  throw new DomainError(
    "VALIDATION",
    `${name} 必须是 epoch 毫秒、本地日期或 ISO 时间字符串`,
  );
}

function optionalTimestamp(value: string | null, name: string): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  return toTimestamp(value, name);
}

function parseBooleanParam(value: string | null, name: string): boolean | undefined {
  if (value === null) return undefined;
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new DomainError("VALIDATION", `${name} 只接受 true/false/1/0`);
}

function readFilter(params: URLSearchParams): EventFilter {
  const filter: EventFilter = {};
  const status = params.get("status");
  if (status !== null) filter.status = status as StatusFilter;
  const important = parseBooleanParam(params.get("important"), "important");
  if (important !== undefined) filter.importantOnly = important;
  const keyword = params.get("keyword");
  if (keyword !== null && keyword.trim() !== "") filter.keyword = keyword;
  return filter;
}

function readIntParam(
  params: URLSearchParams,
  name: string,
  fallback: number,
): number {
  const raw = params.get(name);
  if (raw === null || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new DomainError("VALIDATION", `${name} 必须是数字`);
  }
  return Math.trunc(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("VALIDATION", "请求体必须是 JSON 对象");
  }
  return value as Record<string, unknown>;
}

function parseReminderInputs(value: unknown): ReminderInput[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new DomainError("VALIDATION", "reminders 必须是数组");
  }
  return value.map((entry) => {
    const record = asRecord(entry);
    const input: ReminderInput = {
      kind: record.kind as ReminderInput["kind"],
    };
    if (record.offsetMinutes !== undefined) {
      input.offsetMinutes = record.offsetMinutes as number;
    }
    if (record.dayOffset !== undefined) {
      input.dayOffset = record.dayOffset as number;
    }
    if (record.timeOfDay !== undefined) {
      input.timeOfDay = record.timeOfDay as string;
    }
    return input;
  });
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        fail(
          new DomainError(
            "PAYLOAD_TOO_LARGE",
            `请求体超过上限 ${limit} 字节`,
          ),
        );
        // 不 destroy：排空剩余数据后仍能正常写出 413 响应。
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => fail(error));
  });
}

async function readJsonObject(
  req: IncomingMessage,
  limit: number,
): Promise<Record<string, unknown>> {
  const text = await readBody(req, limit);
  if (text.trim() === "") return {};
  try {
    return asRecord(JSON.parse(text));
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("VALIDATION", "请求体不是合法 JSON");
  }
}

function statusFor(code: string): number {
  switch (code) {
    case "VALIDATION":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
      return 409;
    case "DELETED":
      return 410;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "METHOD_NOT_ALLOWED":
      return 405;
    default:
      return 500;
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof DomainError) {
    sendJson(res, statusFor(error.code), {
      error: { code: error.code, message: error.message },
    });
    return;
  }
  sendJson(res, 500, {
    error: { code: "INTERNAL", message: "服务器内部错误" },
  });
}

function handleOptions(res: ServerResponse): void {
  res.statusCode = 204;
  res.end();
}

function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new DomainError("VALIDATION", "路径参数编码无效");
  }
}

/** 已知路径允许的方法；用于把“路径存在但方法不对”区分成 405。 */
function allowedMethodsFor(path: string): string[] | null {
  if (path === "/api/health") return ["GET", "HEAD"];
  if (path === "/api/events") return ["GET", "HEAD", "POST"];
  if (/^\/api\/events\/[^/]+$/.test(path)) {
    return ["GET", "HEAD", "PATCH", "DELETE"];
  }
  if (/^\/api\/events\/[^/]+\/(complete|reopen|restore)$/.test(path)) {
    return ["POST"];
  }
  if (path === "/api/agenda/week" || path === "/api/agenda/upcoming") {
    return ["GET", "HEAD"];
  }
  if (path === "/api/search" || path === "/api/export") {
    return ["GET", "HEAD"];
  }
  if (path === "/api/import" || path === "/api/reminders/tick") {
    return ["POST"];
  }
  if (path === "/api/maintenance/preview") return ["GET", "HEAD"];
  if (path === "/api/maintenance/purge") return ["POST"];
  return null;
}

async function route(
  app: App,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  bodyLimit: number,
): Promise<void> {
  // HEAD 按 GET 路由；Node 会自动丢弃响应体。
  const method = req.method === "HEAD" ? "GET" : (req.method ?? "GET");
  const path = url.pathname;
  const params = url.searchParams;

  // 非 /api 路径作为静态页面；找不到再返回 404。
  if (!path.startsWith("/api/")) {
    if (method === "GET" && (await serveStaticFile(res, path))) return;
    throw new DomainError("NOT_FOUND", "页面不存在");
  }

  // --- 基础 ---
  if (method === "GET" && path === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      service: "agenda",
      now: app.clock.now(),
      uptimeMs: Math.round(process.uptime() * 1000),
    });
    return;
  }

  // --- 事件集合 ---
  if (path === "/api/events" && method === "GET") {
    const from = toTimestamp(params.get("from"), "from");
    const to = toTimestamp(params.get("to"), "to");
    sendJson(res, 200, await app.agenda.listWindow({ from, to }, readFilter(params)));
    return;
  }

  if (path === "/api/events" && method === "POST") {
    const body = await readJsonObject(req, bodyLimit);
    const input: EventInput = {
      title: body.title as string,
      description: body.description as string | undefined,
      startAt: toTimestamp(body.startAt, "startAt"),
      endAt:
        body.endAt === undefined || body.endAt === null
          ? undefined
          : toTimestamp(body.endAt, "endAt"),
      important: body.important as boolean | undefined,
      reminders: parseReminderInputs(body.reminders),
    };
    sendJson(res, 201, await app.events.create(input));
    return;
  }

  // --- 周视图 / 未来 N 天 ---
  if (path === "/api/agenda/week" && method === "GET") {
    const anchor = optionalTimestamp(params.get("anchor"), "anchor") ?? app.clock.now();
    sendJson(res, 200, await app.agenda.listWeek(anchor, readFilter(params)));
    return;
  }

  if (path === "/api/agenda/upcoming" && method === "GET") {
    const days = readIntParam(params, "days", 30);
    if (days < 1 || days > 366) {
      throw new DomainError("VALIDATION", "days 必须在 1..366 之间");
    }
    const from = optionalTimestamp(params.get("from"), "from") ?? app.clock.now();
    sendJson(
      res,
      200,
      await app.agenda.listWindow(
        { from, to: addLocalDays(from, days) },
        readFilter(params),
      ),
    );
    return;
  }

  // --- 搜索 ---
  if (path === "/api/search" && method === "GET") {
    const keyword = params.get("q") ?? "";
    const result = await app.search.search(keyword, readFilter(params), {
      limit: readIntParam(params, "limit", 50),
      offset: readIntParam(params, "offset", 0),
    });
    sendJson(res, 200, result);
    return;
  }

  // --- 提醒 ---
  if (path === "/api/reminders/tick" && method === "POST") {
    sendJson(res, 200, await app.reminders.tick());
    return;
  }

  // --- 导入导出 ---
  if (path === "/api/export" && method === "GET") {
    const includeDeleted = parseBooleanParam(
      params.get("includeDeleted"),
      "includeDeleted",
    ) ?? false;
    sendJson(res, 200, await app.transfer.exportDocument(includeDeleted));
    return;
  }

  if (path === "/api/import" && method === "POST") {
    const mode = (params.get("mode") ?? "merge") as ImportMode;
    const body = await readJsonObject(req, bodyLimit);
    const document = body.events !== undefined ? body : asRecord(body.document);
    sendJson(res, 200, await app.transfer.import(JSON.stringify(document), mode));
    return;
  }

  // --- 清理 ---
  if (path === "/api/maintenance/preview" && method === "GET") {
    const kind = params.get("kind");
    const now = app.clock.now();
    if (kind === "archive") {
      const before =
        optionalTimestamp(params.get("before"), "before") ??
        monthsAgo(now, DEFAULT_ARCHIVE_MONTHS);
      sendJson(res, 200, await app.maintenance.previewArchive(before));
      return;
    }
    if (kind === "recycle") {
      const before =
        optionalTimestamp(params.get("before"), "before") ??
        now - DEFAULT_RECYCLE_DAYS * DAY_MS;
      sendJson(res, 200, await app.maintenance.previewRecycle(before));
      return;
    }
    throw new DomainError("VALIDATION", "kind 必须是 archive 或 recycle");
  }

  if (path === "/api/maintenance/purge" && method === "POST") {
    const body = await readJsonObject(req, bodyLimit);
    const kind = body.kind;
    if (kind !== "archive" && kind !== "recycle") {
      throw new DomainError("VALIDATION", "kind 必须是 archive 或 recycle");
    }
    const now = app.clock.now();
    const before =
      body.before === undefined || body.before === null
        ? kind === "archive"
          ? monthsAgo(now, DEFAULT_ARCHIVE_MONTHS)
          : now - DEFAULT_RECYCLE_DAYS * DAY_MS
        : toTimestamp(body.before, "before");
    const dryRun = body.dryRun === undefined ? true : body.dryRun;
    if (typeof dryRun !== "boolean") {
      throw new DomainError("VALIDATION", "dryRun 必须是布尔值");
    }
    const options = { dryRun };
    const result =
      kind === "archive"
        ? await app.maintenance.purgeArchive(before, options)
        : await app.maintenance.purgeRecycle(before, options);
    sendJson(res, 200, result);
    return;
  }

  // --- 单个事件 ---
  const single = /^\/api\/events\/([^/]+)$/.exec(path);
  if (single) {
    const id = decodeId(single[1] ?? "");

    if (method === "GET") {
      sendJson(res, 200, await app.events.get(id));
      return;
    }
    if (method === "PATCH") {
      const body = await readJsonObject(req, bodyLimit);
      const patch: EventPatch = {};
      if (Object.hasOwn(body, "title")) patch.title = body.title as string;
      if (Object.hasOwn(body, "description")) {
        patch.description = body.description as string;
      }
      if (Object.hasOwn(body, "startAt")) {
        patch.startAt = toTimestamp(body.startAt, "startAt");
      }
      if (Object.hasOwn(body, "endAt")) {
        patch.endAt =
          body.endAt === null ? null : toTimestamp(body.endAt, "endAt");
      }
      if (Object.hasOwn(body, "important")) {
        patch.important = body.important as boolean;
      }
      if (Object.hasOwn(body, "reminders")) {
        patch.reminders = parseReminderInputs(body.reminders);
      }
      sendJson(res, 200, await app.events.update(id, patch));
      return;
    }
    if (method === "DELETE") {
      sendJson(res, 200, await app.events.softDelete(id));
      return;
    }
  }

  const action = /^\/api\/events\/([^/]+)\/(complete|reopen|restore)$/.exec(path);
  if (action && method === "POST") {
    const id = decodeId(action[1] ?? "");
    const verb = action[2];
    const result =
      verb === "complete"
        ? await app.events.complete(id)
        : verb === "reopen"
          ? await app.events.reopen(id)
          : await app.events.restore(id);
    sendJson(res, 200, result);
    return;
  }

  const allowed = allowedMethodsFor(path);
  if (allowed) {
    res.setHeader("Allow", allowed.join(", "));
    throw new DomainError("METHOD_NOT_ALLOWED", "方法不允许");
  }

  throw new DomainError("NOT_FOUND", "接口不存在");
}

export async function startHttpServer(
  app: App,
  options: HttpServerOptions = {},
): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? DEFAULT_PORT;
  const bodyLimit = options.maxBodyBytes ?? DEFAULT_BODY_LIMIT;

  const server = createServer((req, res) => {
    const startedAt = Date.now();
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      handleOptions(res);
      return;
    }

    res.on("finish", () => {
      app.logger.info("http.request", {
        method: req.method ?? "GET",
        path,
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });

    const url = new URL(req.url ?? "/", "http://localhost");
    route(app, req, res, url, bodyLimit).catch((error: unknown) => {
      if (!(error instanceof DomainError)) {
        app.logger.error("http.error", { path, err: error });
      }
      if (!res.headersSent) sendError(res, error);
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort =
    address !== null && typeof address === "object" ? address.port : port;

  return {
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
