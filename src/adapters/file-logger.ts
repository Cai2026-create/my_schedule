/**
 * 文件日志适配器：JSON Lines，按天分文件，单文件超限自动续号。
 *
 * 行格式：{ ts, level, module, msg, ...fields }
 * 清理策略：默认保留 14 天；总量超过 100MB 时从最旧的开始删。
 */

import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../config.ts";
import { DAY_MS, formatLocalDate } from "../core/time.ts";
import type { Clock } from "../ports/clock.ts";
import { systemClock } from "../ports/clock.ts";
import type { Logger, LogFields, LogLevel } from "../ports/logger.ts";
import { levelEnabled } from "../ports/logger.ts";

const FILE_RE = /^agenda-\d{4}-\d{2}-\d{2}(?:-\d+)?\.log$/;

export interface FileLoggerOptions {
  dir: string;
  minLevel?: LogLevel;
  retentionDays?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  clock?: Clock;
}

interface SinkOptions {
  dir: string;
  retentionDays: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  clock: Clock;
}

function serializeFields(fields: LogFields | undefined): LogFields {
  if (!fields) return {};
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] =
      value instanceof Error
        ? { name: value.name, message: value.message, stack: value.stack }
        : value;
  }
  return out;
}

class LogSink {
  private readonly dir: string;
  private readonly retentionDays: number;
  private readonly maxFileBytes: number;
  private readonly maxTotalBytes: number;
  private readonly clock: Clock;

  private currentDate = "";
  private index = 0;
  private bytes = 0;
  private writes = 0;

  constructor(options: SinkOptions) {
    this.dir = options.dir;
    this.retentionDays = options.retentionDays;
    this.maxFileBytes = options.maxFileBytes;
    this.maxTotalBytes = options.maxTotalBytes;
    this.clock = options.clock;
    mkdirSync(this.dir, { recursive: true });
    this.syncToday();
    this.cleanup();
  }

  write(
    level: LogLevel,
    module: string,
    message: string,
    fields?: LogFields,
  ): void {
    try {
      const now = this.clock.now();
      this.syncToday();
      const line = `${JSON.stringify({
        ts: new Date(now).toISOString(),
        level,
        module,
        msg: message,
        ...serializeFields(fields),
      })}\n`;
      const size = Buffer.byteLength(line, "utf8");
      if (this.bytes > 0 && this.bytes + size > this.maxFileBytes) {
        this.index += 1;
        this.bytes = 0;
      }
      appendFileSync(this.filePath(this.currentDate, this.index), line, "utf8");
      this.bytes += size;
      this.writes += 1;
      if (this.writes % 200 === 0) this.cleanup();
    } catch {
      // 日志失败不能拖垮业务，静默丢弃。
    }
  }

  cleanup(retentionDays = this.retentionDays): void {
    try {
      const now = this.clock.now();
      const cutoff = now - retentionDays * DAY_MS;
      const current = this.filePath(this.currentDate, this.index);
      const entries: Array<{ path: string; mtime: number; size: number }> = [];

      for (const name of readdirSync(this.dir)) {
        if (!FILE_RE.test(name)) continue;
        const path = join(this.dir, name);
        if (path === current) continue;
        try {
          const stat = statSync(path);
          entries.push({ path, mtime: stat.mtimeMs, size: stat.size });
        } catch {
          // 文件可能刚被其他进程删掉，忽略。
        }
      }

      let total = 0;
      for (const entry of entries) {
        if (entry.mtime < cutoff) {
          rmSync(entry.path, { force: true });
        } else {
          total += entry.size;
        }
      }

      if (total <= this.maxTotalBytes) return;
      entries.sort((a, b) => a.mtime - b.mtime);
      let remaining = total;
      for (const entry of entries) {
        if (remaining <= this.maxTotalBytes * 0.9) break;
        if (!rmSyncSafe(entry.path)) continue;
        remaining -= entry.size;
      }
    } catch {
      // 清理失败不影响写日志。
    }
  }

  private syncToday(): void {
    const today = formatLocalDate(this.clock.now());
    if (today === this.currentDate) return;
    this.currentDate = today;

    let maxIndex = 0;
    try {
      for (const name of readdirSync(this.dir)) {
        if (!name.startsWith(`agenda-${today}`) || !FILE_RE.test(name)) continue;
        const suffix = name.slice(`agenda-${today}`.length, -4);
        const index = suffix === "" ? 0 : Number(suffix.slice(1));
        if (Number.isInteger(index)) maxIndex = Math.max(maxIndex, index);
      }
    } catch {
      maxIndex = 0;
    }
    this.index = maxIndex;
    this.bytes = this.sizeOf(this.filePath(today, maxIndex));
  }

  private filePath(date: string, index: number): string {
    const suffix = index === 0 ? "" : `-${index}`;
    return join(this.dir, `agenda-${date}${suffix}.log`);
  }

  private sizeOf(path: string): number {
    try {
      return statSync(path).size;
    } catch {
      return 0;
    }
  }
}

function rmSyncSafe(path: string): boolean {
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

export class FileLogger implements Logger {
  readonly module: string;
  private readonly sink: LogSink;
  private readonly minLevel: LogLevel;

  constructor(sink: LogSink, module: string, minLevel: LogLevel) {
    this.sink = sink;
    this.module = module;
    this.minLevel = minLevel;
  }

  debug(message: string, fields?: LogFields): void {
    if (levelEnabled("debug", this.minLevel)) {
      this.sink.write("debug", this.module, message, fields);
    }
  }

  info(message: string, fields?: LogFields): void {
    if (levelEnabled("info", this.minLevel)) {
      this.sink.write("info", this.module, message, fields);
    }
  }

  warn(message: string, fields?: LogFields): void {
    if (levelEnabled("warn", this.minLevel)) {
      this.sink.write("warn", this.module, message, fields);
    }
  }

  error(message: string, fields?: LogFields): void {
    if (levelEnabled("error", this.minLevel)) {
      this.sink.write("error", this.module, message, fields);
    }
  }

  child(module: string): Logger {
    return new FileLogger(this.sink, module, this.minLevel);
  }

  /** 手动触发清理（设置页“清理日志”）。 */
  cleanup(retentionDays?: number): void {
    this.sink.cleanup(retentionDays);
  }
}

export function createFileLogger(options: FileLoggerOptions): FileLogger {
  const clock = options.clock ?? systemClock;
  const sink = new LogSink({
    dir: options.dir,
    retentionDays: options.retentionDays ?? DEFAULT_CONFIG.logRetentionDays,
    maxFileBytes: options.maxFileBytes ?? DEFAULT_CONFIG.logMaxFileBytes,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_CONFIG.logMaxTotalBytes,
    clock,
  });
  return new FileLogger(sink, "app", options.minLevel ?? "info");
}
