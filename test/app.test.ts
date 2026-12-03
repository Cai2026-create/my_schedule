import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/container.ts";
import { parseLocalDateTime } from "../src/core/time.ts";
import { FixedClock } from "../src/ports/clock.ts";
import { RecordingNotifier } from "../src/ports/notifier.ts";
import { makeTempDir } from "./helpers.ts";

test("端到端：创建 -> 周视图 -> 提醒 -> 导出 -> 重启后仍在", async () => {
  const { dir, cleanup } = makeTempDir();
  const clock = new FixedClock(parseLocalDateTime("2026-12-03 09:00"));
  const notifier = new RecordingNotifier();

  try {
    let app = await createApp({
      dataDir: dir,
      clock,
      notifier,
      logLevel: "error",
    });

    const created = await app.events.create({
      title: "高数作业",
      description: "第 3 章",
      startAt: parseLocalDateTime("2026-12-04 18:00"),
      important: true,
      reminders: [{ kind: "relative", offsetMinutes: 60 }],
    });

    assert.equal((await app.agenda.listWeek(clock.now())).length, 1);
    assert.equal((await app.search.search("高数")).total, 1);

    clock.set(parseLocalDateTime("2026-12-04 17:00"));
    const tick = await app.reminders.tick();
    assert.equal(tick.delivered.length, 1);
    assert.equal(notifier.sent.length, 1);

    const exportResult = await app.transfer.exportToFile(join(dir, "backup.json"));
    assert.equal(exportResult.count, 1);

    await app.close();

    app = await createApp({ dataDir: dir, clock, logLevel: "error" });
    const loaded = await app.events.get(created.event.id);
    assert.equal(loaded.event.title, "高数作业");
    assert.equal(loaded.reminders[0]!.firedAt, clock.now());
    assert.equal((await app.search.search("高数")).total, 1);
    await app.close();
  } finally {
    cleanup();
  }
});
