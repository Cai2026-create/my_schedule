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

async function isAgendaServer(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: boolean; service?: string };
    return body.ok === true && body.service === "agenda";
  } catch {
    return false;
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

const url = browserUrl(host, port);

let running: Awaited<ReturnType<typeof startHttpServer>>;
try {
  running = await startHttpServer(app, { host, port });
} catch (error) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  const message = error instanceof Error ? error.message : String(error);
  if (code === "EADDRINUSE") {
    // 端口上已经有一个 Agenda：直接打开它，而不是报错。
    if (await isAgendaServer(url)) {
      console.log(`Agenda 已经在运行：${url}`);
      console.log("已经帮你打开浏览器；要再开一个实例请设置 AGENDA_PORT。");
      openBrowser(url);
      await app.close();
      process.exit(0);
    }
    console.error(
      `启动失败：${host}:${port} 已被其他程序占用。\n` +
        `换一个端口再试，例如：set AGENDA_PORT=2719`,
    );
  } else if (code === "EACCES") {
    console.error(`启动失败：没有权限监听 ${host}:${port}。`);
  } else {
    console.error(`启动失败（${host}:${port}）：${message}`);
  }
  app.logger.error("http.start_failed", { host, port, err: error });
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
