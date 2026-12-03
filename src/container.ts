/** 组装根：把适配器接到端口上，供 UI / HTTP / 脚本共用。 */

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createFileLogger } from "./adapters/file-logger.ts";
import { jsonEventCodec } from "./adapters/json-codec.ts";
import { SqliteEventRepository } from "./adapters/sqlite/sqlite-repository.ts";
import { AgendaService } from "./app/agenda.ts";
import { EventService } from "./app/events.ts";
import { MaintenanceService } from "./app/maintenance.ts";
import { ReminderService } from "./app/reminders.ts";
import { SearchService } from "./app/search.ts";
import { TransferService } from "./app/transfer.ts";
import type { Clock } from "./ports/clock.ts";
import { systemClock } from "./ports/clock.ts";
import type { Logger, LogLevel } from "./ports/logger.ts";
import type { Notifier } from "./ports/notifier.ts";
import { NullNotifier } from "./ports/notifier.ts";
import type { EventRepository } from "./ports/repository.ts";

export interface CreateAppOptions {
  /** 数据根目录，默认 %LOCALAPPDATA%\Agenda。 */
  dataDir?: string;
  /** 数据库文件，默认 <dataDir>/agenda.db；测试可传 :memory:。 */
  dbPath?: string;
  clock?: Clock;
  logger?: Logger;
  notifier?: Notifier;
  logLevel?: LogLevel;
  /** 永久删除前的备份目录，默认 <dataDir>/backups。 */
  backupDir?: string;
}

export interface App {
  dataDir: string;
  dbPath: string;
  clock: Clock;
  logger: Logger;
  notifier: Notifier;
  repo: EventRepository;
  events: EventService;
  agenda: AgendaService;
  search: SearchService;
  reminders: ReminderService;
  transfer: TransferService;
  maintenance: MaintenanceService;
  close(): Promise<void>;
}

export function defaultDataDir(): string {
  const base =
    process.platform === "win32"
      ? process.env.LOCALAPPDATA ?? homedir()
      : join(homedir(), ".local", "share");
  return join(base, "Agenda");
}

export async function createApp(
  options: CreateAppOptions = {},
): Promise<App> {
  const dataDir = options.dataDir ?? defaultDataDir();
  mkdirSync(dataDir, { recursive: true });

  const dbPath = options.dbPath ?? join(dataDir, "agenda.db");
  const clock = options.clock ?? systemClock;
  const logger =
    options.logger ??
    createFileLogger({
      dir: join(dataDir, "logs"),
      minLevel: options.logLevel ?? "info",
      clock,
    });
  const notifier = options.notifier ?? new NullNotifier();
  const backupDir = options.backupDir ?? join(dataDir, "backups");

  const repo = new SqliteEventRepository(dbPath);
  await repo.init();

  const events = new EventService(repo, clock, logger);
  const agenda = new AgendaService(repo, clock);
  const search = new SearchService(repo, clock);
  const reminders = new ReminderService(repo, clock, notifier, logger);
  const transfer = new TransferService(repo, clock, logger, jsonEventCodec);
  const maintenance = new MaintenanceService(repo, clock, logger, jsonEventCodec, {
    backupDir,
  });

  logger.info("app.started", { dataDir, dbPath, backupDir });

  return {
    dataDir,
    dbPath,
    clock,
    logger,
    notifier,
    repo,
    events,
    agenda,
    search,
    reminders,
    transfer,
    maintenance,
    async close() {
      logger.info("app.stopped");
      await repo.close();
    },
  };
}
