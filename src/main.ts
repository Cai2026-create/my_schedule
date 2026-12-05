/** HTTP 服务入口：创建应用、监听本机端口、处理退出信号。 */

import { startHttpServer } from "./adapters/http/server.ts";
import { createApp } from "./container.ts";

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
    console.error(`启动失败：${host}:${port} 已被占用，换一个 AGENDA_PORT 再试。`);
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
console.log(`Agenda API: ${running.url}`);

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
