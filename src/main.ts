/** HTTP 服务入口：创建应用、监听本机端口、处理退出信号。 */

import { spawn } from "node:child_process";
import { startHttpServer } from "./adapters/http/server.ts";
import { createApp } from "./container.ts";

function browserUrl(host: string, port: number): string {
  const target =
    host === "0.0.0.0" || host === "::" || host === "" ? "127.0.0.1" : host;
  const shown = target.includes(":") ? `[${target}]` : target;
  return `http://${shown}:${port}`;
}

type ExistingServer = "current" | "legacy";

/**
 * 端口被占用时判断上面是不是 Agenda。
 * - current：带 service 字段，或旧版 health 但已经能提供网页界面；
 * - legacy：旧版 Agenda（health 形状相同，但没有网页界面）；
 * - null：不是 Agenda。
 */
async function detectAgendaServer(url: string): Promise<ExistingServer | null> {
  try {
    const response = await fetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      ok?: boolean;
      service?: string;
      now?: number;
      uptimeMs?: number;
    };
    if (body.ok !== true) return null;
    if (body.service === "agenda") return "current";
    // 旧版 Agenda 的 health 还没有 service 字段：先看首页是不是网页版。
    if (typeof body.now !== "number" || typeof body.uptimeMs !== "number") {
      return null;
    }
    try {
      const page = await fetch(`${url}/`, {
        signal: AbortSignal.timeout(1500),
      });
      if (page.ok) {
        const html = await page.text();
        if (html.includes("/assets/app.js")) return "current";
      }
    } catch {
      // 首页不可用就按旧版处理
    }
    return "legacy";
  } catch {
    return null;
  }
}

function openBrowser(url: string): void {
  try {
    const child =
      process.platform === "win32"
        ? spawn("cmd", ["/c", "start", "", url], {
            stdio: "ignore",
            windowsHide: true,
            detached: true,
          })
        : spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
            stdio: "ignore",
            detached: true,
          });
    child.unref();
  } catch {
    // 打不开浏览器不影响服务本身
  }
}

const app = await createApp({
  dataDir: process.env.AGENDA_DATA_DIR,
  dbPath: process.env.AGENDA_DB_PATH,
});

const host = process.env.AGENDA_HOST ?? "127.0.0.1";
const rawPort = process.env.AGENDA_PORT;
const port =
  rawPort === undefined || rawPort.trim() === "" ? 2718 : Number(rawPort);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(
    `AGENDA_PORT 无效: ${JSON.stringify(rawPort)}（应为 0..65535 的整数）`,
  );
  await app.close();
  process.exit(1);
}

let listenPort = port;
let url = browserUrl(host, listenPort);
let running: Awaited<ReturnType<typeof startHttpServer>> | undefined;

for (let attempt = 0; attempt <= 10 && running === undefined; attempt += 1) {
  url = browserUrl(host, listenPort);
  try {
    running = await startHttpServer(app, { host, port: listenPort });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    const message = error instanceof Error ? error.message : String(error);
    if (code !== "EADDRINUSE") {
      if (code === "EACCES") {
        console.error(`启动失败：没有权限监听 ${host}:${listenPort}。`);
      } else {
        console.error(`启动失败（${host}:${listenPort}）：${message}`);
      }
      app.logger.error("http.start_failed", {
        host,
        port: listenPort,
        err: error,
      });
      await app.close();
      process.exit(1);
    }

    const existing = await detectAgendaServer(url);
    // 端口上已经有一个可用的 Agenda：直接打开它，而不是报错。
    if (existing === "current") {
      console.log(`Agenda 已经在运行：${url}`);
      if (process.env.AGENDA_OPEN !== "0") {
        console.log("已经帮你打开浏览器；要再开一个实例请设置 AGENDA_PORT。");
        openBrowser(url);
      } else {
        console.log("要再开一个实例请设置 AGENDA_PORT。");
      }
      await app.close();
      process.exit(0);
    }
    if (existing === "legacy" && attempt < 10) {
      console.warn(
        `端口 ${listenPort} 上有一个旧版 Agenda 在运行（没有网页界面），` +
          `已自动改用 ${listenPort + 1}。`,
      );
      console.warn("建议之后在任务管理器里结束旧的 node 进程，或关闭旧的命令行窗口。");
      listenPort += 1;
      continue;
    }
    if (existing === "legacy") {
      console.error(
        `端口 ${host}:${listenPort} 上有一个旧版 Agenda 在运行，但它没有网页界面。\n` +
          `请先关闭那个窗口（或在任务管理器里结束 node），再重新启动。`,
      );
    } else {
      console.error(
        `启动失败：${host}:${listenPort} 已被其他程序占用。\n` +
          `换一个端口再试，例如：set AGENDA_PORT=${listenPort + 1}`,
      );
    }
    app.logger.error("http.start_failed", {
      host,
      port: listenPort,
      err: error,
    });
    await app.close();
    process.exit(1);
  }
}

if (running === undefined) {
  console.error("启动失败：没有可用端口。");
  await app.close();
  process.exit(1);
}

app.logger.info("http.listening", { url: running.url, dbPath: app.dbPath });
console.log(`Agenda: ${url}  （Ctrl+C 停止）`);

if (process.env.AGENDA_OPEN !== "0" && process.stdout.isTTY) {
  openBrowser(url);
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.logger.info("http.shutdown", { signal });
  try {
    await running.close();
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
