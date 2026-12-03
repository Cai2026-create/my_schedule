/**
 * 冒烟脚本：真实 SQLite + 真实文件日志走一遍主流程。
 * 运行：node src/smoke.ts
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./container.ts";
import { parseLocalDateTime } from "./core/time.ts";
import { FixedClock } from "./ports/clock.ts";
import { RecordingNotifier } from "./ports/notifier.ts";

const dir = mkdtempSync(join(tmpdir(), "agenda-smoke-"));
const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));
const notifier = new RecordingNotifier();

try {
  const app = await createApp({
    dataDir: dir,
    clock,
    notifier,
    logLevel: "debug",
  });

  const created = await app.events.create({
    title: "高数作业（第 3 章）",
    description: "习题 3.1 - 3.8，周五前提交",
    startAt: parseLocalDateTime("2026-12-04 18:00"),
    important: true,
    reminders: [{ kind: "relative", offsetMinutes: 60 }],
  });

  const week = await app.agenda.listWeek(clock.now());
  const search = await app.search.search("高数");
  const upcoming = await app.agenda.listWindow({
    from: clock.now(),
    to: clock.now() + 30 * 24 * 60 * 60 * 1000,
  });

  clock.set(parseLocalDateTime("2026-12-04 17:00"));
  const tick = await app.reminders.tick();

  const exportPath = join(dir, "export.json");
  const exported = await app.transfer.exportToFile(exportPath);
  const imported = await app.transfer.import(
    readFileSync(exportPath, "utf8"),
    "append",
  );

  const done = await app.events.complete(created.event.id);
  const counts = await app.repo.counts();

  console.log(
    JSON.stringify(
      {
        week: week.length,
        search: search.total,
        upcoming: upcoming.length,
        notified: notifier.sent.length,
        tickDelivered: tick.delivered.length,
        exported: exported.count,
        imported: imported.imported,
        done: done.event.status,
        counts,
      },
      null,
      2,
    ),
  );

  await app.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
