# Agenda

> **说明：本仓库的代码由 AI 生成。** 由 DeepSeek Harness 中的编码代理（deepseek-flash）根据作者需求编写，作者负责需求定义、评审与测试。使用前请自行评估适用性。

个人日程管理核心（课外活动、作业截止、考试）。当前只完成**核心层**：数据模型、SQLite 持久化、查询、提醒计算、导入导出、清理与日志。界面与系统通知适配器尚未实现。

## 运行

需要 Node.js 24+（项目不使用任何第三方依赖，`node:sqlite` 内置）。

```bash
node --test test/          # 全量测试
node src/smoke.ts          # 端到端冒烟（临时目录，不碰真实数据）
```

在受限沙箱里如果 `node --test test/` 报 `spawn EPERM`，改用单进程模式：

```bash
node --test --test-isolation=none "test/*.test.ts"
```

## 目录

```
src/
  core/        # 纯领域：模型、时间、规则、查询谓词（不依赖 IO）
  ports/       # 接口：Repository、Clock、Logger、Notifier、Codec
  app/         # 用例：events、agenda、search、reminders、transfer、maintenance
  adapters/    # 实现：sqlite、memory、json-codec、file-logger
  config.ts    # 默认配置
  container.ts # createApp() 组装
  smoke.ts     # 冒烟脚本
db/migrations/001_init.sql
test/          # 86 个测试，内存与 SQLite 跑同一套仓库契约
```

依赖方向固定为 `adapters → ports → app → core`；`core` 不 import 任何 Node API。

## 数据与规则

- 时间统一存 epoch 毫秒（INTEGER）。`endAt` 可空：空表示时间点，否则是区间；有效结束时间 = `endAt ?? startAt`。
- 提醒两种：`relative`（提前 N 分钟）和 `absolute`（事件日期**前** `dayOffset` 天的 `HH:MM`，正数表示提前）。`fireAt` 必须早于开始时间。
- 提醒投递状态：`firedAt` 非空表示已投递；`missed` 表示从未投递且已过期。创建时 `fireAt < now` 才直接标 missed（等于 now 留待 tick）。
- 事件改时间时重算 `fireAt`：新时刻在未来 → 重新武装；已投递 → 只改时间保留 `firedAt`；从未投递且已过期 → 标 missed。
- 状态：`todo` / `done`（软完成，不删除）。删除是软删除 `deletedAt`，可恢复。
- 周视图与“未来 N 天”共用同一谓词：`start_at < 窗口结束 AND (end_at > 窗口开始 OR end_at IS NULL AND start_at >= 窗口开始)`，左闭右开；周从周一 00:00 开始。
- 搜索只做标题 + 描述的 LIKE 子串匹配，转义 `% _ \`，不做分词；Unicode 大小写不敏感（按 `toLowerCase` 折叠，内存与 SQLite 一致）。
- 导出/导入 `status=done` 但缺 `completedAt` 的条目会回填为 `updatedAt`，保证能进入归档清理。
- 清理三层：完成（隐藏可召回）→ 回收站（默认 30 天）→ 永久清除（默认 12 个月前，先预览、备份、再删，最后 VACUUM）。

## 代码用法

```ts
import { createApp } from "./src/container.ts";
import { parseLocalDateTime } from "./src/core/time.ts";

const app = await createApp({ dataDir: "./data" });

const created = await app.events.create({
  title: "交实验报告",
  description: "第 3 章",
  startAt: parseLocalDateTime("2026-12-10 23:59"),
  important: true,
  reminders: [{ kind: "relative", offsetMinutes: 24 * 60 }],
});

const week = await app.agenda.listWeek(parseLocalDateTime("2026-12-07 00:00"));
const hits = await app.search.search("实验", { status: "todo" }, { limit: 20 });
const upcoming = await app.agenda.listWindow({
  from: Date.now(),
  to: Date.now() + 30 * 86_400_000,
});

await app.reminders.tick(); // 定时调用，例如每分钟
await app.transfer.exportToFile("./backup/events.json");
await app.events.complete(created.event.id);
app.close();
```

默认数据目录：Windows `%LOCALAPPDATA%\Agenda`，其他平台 `~/.local/share/agenda`；日志同目录下 `logs/`，备份 `backups/`。

## 尚未实现

- 类似课程表的周视图 UI、搜索页、提醒设置页（计划做本地 HTTP + 浏览器）。
- 真实系统通知（`Notifier` 端口已有，当前只有 Null/Recording 实现）。
- CSV/ICS 导入导出、重复日程、手机访问、开机自启。
- 无 `tsc` 可用（离线环境），没有静态类型检查，正确性依赖 86 个测试与冒烟。
