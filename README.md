# Agenda

> **说明：本仓库的代码由 AI 生成。** 由 DeepSeek Harness 中的编码代理（deepseek-flash）根据作者需求编写，作者负责需求定义、评审与测试。使用前请自行评估适用性。

个人日程管理（课外活动、作业截止、考试）。当前完成**核心层**、**本地 HTTP API** 与**网页界面**：数据模型、SQLite 持久化、查询、提醒计算、导入导出、清理、日志、JSON 接口，以及周视图、未来 30 天、搜索和编辑弹窗。系统级常驻通知尚未实现。

## 运行

需要 Node.js 24+（项目不使用任何第三方依赖，`node:sqlite` 内置）。

```bash
node --test test/          # 全量测试
node src/smoke.ts          # 端到端冒烟（临时目录，不碰真实数据）
node src/main.ts           # 启动本地服务（默认 127.0.0.1:2718）
```

本机没有全局 Node 时，直接双击 `start-agenda.cmd`（或命令行运行 `.\start-agenda.cmd`）。脚本会自动找 DSH 自带的 Node，启动服务并打开浏览器；按 Ctrl+C 停止。端口上已经有一个可用的 Agenda 时会直接打开已有实例；如果占用端口的是旧版 Agenda（没有网页界面），会自动顺延到下一个端口（如 2719）并提示关闭旧进程。

然后浏览器打开 <http://127.0.0.1:2718/>。前端是原生 HTML/CSS/JS，无构建步骤，改完刷新即可。

在受限沙箱里如果 `node --test test/` 报 `spawn EPERM`，改用单进程模式：

```bash
node --test --test-isolation=none "test/*.test.ts"
```

## 网页界面

打开首页即可使用，所有数据经本地 HTTP API 读写：

- **周视图**：周一到周日、24 小时网格；事件按时间块排布，重叠自动分栏；重要日程标题红色；点空白按 15 分钟取整新建，点日期头按 9:00 新建，`←/→` 切周。
- **未来 30 天**：按日期分组，显示时间、时长或“截止”，以及重要/提醒标记。
- **搜索**：标题与描述子串匹配、命中高亮，回车触发；`/` 聚焦搜索框。
- **编辑弹窗**：标题、描述、重要开关、时间点/时间段、最多 10 条相对或绝对提醒；支持标记完成、撤回、软删除、从回收站恢复。
- **导入/导出**：JSON（`agenda/events` v1）；导入支持 merge / append / replace，可拖拽文件。
- **数据维护**：归档与回收站预览、清理；服务端清理前会写备份。
- **通知**：首次点铃铛授权浏览器通知；页面每 60 秒调用一次 `/api/reminders/tick`。**页面关闭后不会提醒**（系统级常驻通知尚未实现）。
- 快捷键：`/` 搜索、`n` 新建、`←/→` 切换周。

## 目录

```
src/
  core/        # 纯领域：模型、时间、规则、查询谓词（不依赖 IO）
  ports/       # 接口：Repository、Clock、Logger、Notifier、Codec
  app/         # 用例：events、agenda、search、reminders、transfer、maintenance
  adapters/    # 实现：sqlite、memory、json-codec、file-logger、http
  config.ts    # 默认配置
  container.ts # createApp() 组装
  main.ts      # HTTP 服务入口
  smoke.ts     # 冒烟脚本
web/           # 无构建前端：index.html + assets/{styles.css,app.js}
db/migrations/001_init.sql
test/          # 104 个测试，内存与 SQLite 跑同一套仓库契约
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

## HTTP API

```bash
node src/main.ts
# Agenda API: http://127.0.0.1:2718
```

环境变量：`AGENDA_PORT`（默认 2718）、`AGENDA_HOST`（默认 127.0.0.1）、`AGENDA_DATA_DIR`（默认用户数据目录）。

> 安全提醒：默认只监听本机，无鉴权。把 `AGENDA_HOST` 设为 `0.0.0.0` 供手机访问时，同一网络的任何人都能读写全部日程（CORS 也是 `*`）。只应在可信网络使用；需要公网/多人访问时先加 token 或反向代理鉴权。

请求与响应都是 JSON；响应里的时间字段是 epoch 毫秒。时间入参接受三种形式：epoch 毫秒（数字或数字字符串）、`YYYY-MM-DD`（按本地时区解释为当天 00:00）、ISO 8601 字符串（如 `2026-12-04T10:00:00+08:00`）。`HEAD` 与 `GET` 行为一致。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/events?from&to&status&important&keyword` | 任意窗口，`from`/`to` 必填 |
| GET | `/api/events/:id` | 单个事件（包含已删除的） |
| POST | `/api/events` | 创建：`title`、`startAt` 必填，支持 `description`、`endAt`、`important`、`reminders` |
| PATCH | `/api/events/:id` | 局部更新；传 `reminders` 则整体替换 |
| DELETE | `/api/events/:id` | 软删除 |
| POST | `/api/events/:id/complete` | 标记完成 |
| POST | `/api/events/:id/reopen` | 撤回完成 |
| POST | `/api/events/:id/restore` | 从回收站恢复 |
| GET | `/api/agenda/week?anchor` | 所在自然周（周一 00:00 起），`anchor` 默认当前时间 |
| GET | `/api/agenda/upcoming?days=30` | 从当前时间起未来 N 天（1..366） |
| GET | `/api/search?q&limit&offset&status&important` | 标题 + 描述子串搜索 |
| POST | `/api/reminders/tick` | 触发一次提醒投递（正式运行由定时器每分钟调用） |
| GET | `/api/export?includeDeleted=1` | 导出 JSON 文档 |
| POST | `/api/import?mode=merge\|append\|replace` | 导入导出的 JSON 文档 |
| GET | `/api/maintenance/preview?kind=archive\|recycle&before` | 清理预览 |
| POST | `/api/maintenance/purge` | `{kind, before?, dryRun?}`，`dryRun` 默认 `true` |

错误统一返回 `{"error":{"code":"VALIDATION|NOT_FOUND|CONFLICT|DELETED|PAYLOAD_TOO_LARGE|METHOD_NOT_ALLOWED","message":"..."}}`，HTTP 状态分别为 400/404/409/410/413/405；405 响应带 `Allow` 头。

响应形状不完全统一：`/api/events`、`/api/agenda/*`、`/api/export` 返回数组或文档；`/api/search` 返回 `{keyword,total,limit,offset,items}`。请求体超过上限（默认 20MB）返回 413 JSON。

示例：

```bash
curl -X POST http://127.0.0.1:2718/api/events \
  -H "Content-Type: application/json" \
  -d '{"title":"交实验报告","startAt":"2026-12-10T23:59:00+08:00","important":true,"reminders":[{"kind":"relative","offsetMinutes":1440}]}'

curl "http://127.0.0.1:2718/api/agenda/week?anchor=2026-12-07T00:00:00%2B08:00"
```

## 尚未实现

- 系统级常驻提醒（页面关闭后仍能通知；当前依赖页面内每 60 秒轮询）。
- CSV/ICS 导入导出、重复日程、手机访问、开机自启。
- 无 `tsc` 可用（离线环境），没有静态类型检查，正确性依赖 104 个测试与冒烟。
