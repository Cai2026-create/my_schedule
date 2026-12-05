# 更新日志

本项目尚未正式发版，按日期记录变更；格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## 2026-12-05

### 新增

- 本地 HTTP API（`src/main.ts`，默认 `127.0.0.1:2718`）：健康检查、事件增删改查、完成/撤回/恢复、周视图、未来 N 天、搜索、提醒 tick、导入导出、清理预览与执行，共 17 个路由。
- HTTP 集成测试（`test/http.test.ts`），覆盖真实监听、CORS、错误码与重启后数据保留。
- `package.json` 增加 `serve` 脚本。
- 错误码 `PAYLOAD_TOO_LARGE`（413）与 `METHOD_NOT_ALLOWED`（405）。
- 网页界面（`web/`，原生 HTML/CSS/JS，无构建）：周视图、未来 30 天、搜索高亮、编辑弹窗、提醒设置、导入导出、数据维护与浏览器通知。
- HTTP 服务静态托管 `web/`，`/` 返回首页；新增静态路由测试（首页、JS、CSS、未知资源、路径穿越）。
- `start-agenda.cmd` 启动脚本：自动定位 DSH 自带 Node，启动服务并打开浏览器。
- `/api/health` 增加 `service: "agenda"` 字段，用于识别端口上已有的实例。

### 修复

- 重复启动时把“端口已被现有 Agenda 占用”当成错误：现在探测 `/api/health`，已有实例则直接打开浏览器并退出 0。
- 旧版 Agenda（health 无 `service` 字段、也没有网页界面）占用端口时被误报为“其他程序”：现在能识别旧版实例，并自动顺延到下一个端口，同时提示关闭旧进程。
- 编辑日程时只有提醒列表真的改动才提交 `reminders`，避免保存标题把已投递提醒重置为未投递。
- 并发 `POST /api/reminders/tick` 会重复投递同一提醒：`ReminderService` 增加单飞锁，进行中的 tick 复用同一个 Promise（仅限单进程）。
- 请求体超过上限时连接被重置、客户端收不到响应：改为返回 413 JSON，排空剩余数据，不再 `req.destroy()`。
- 路径中的非法百分号编码（如 `%ZZ`）返回 500：统一走 `decodeId()`，返回 400。
- query/body 的时间参数不接受 epoch 数字字符串；纯日期按 UTC 解析：现在支持数字字符串，`YYYY-MM-DD` 按本地时区解释，不存在的日期直接 400。
- `HEAD` 请求返回 404、已知路径的未知方法返回 404：`HEAD` 按 `GET` 处理，未知方法返回 405 并带 `Allow` 头。
- 端口被占用或 `AGENDA_PORT` 非法时只打印堆栈/静默退出：入口改为中文错误提示并 exit 1。
- 导入 done 事件缺少 `completedAt` 时用导入时刻回填，导致旧数据无法及时归档：改为回填源数据的 `updatedAt`。
- 标题按 UTF-16 单元计数，emoji 被算成 2 个字：改用 `Intl.Segmenter` 按可见字符计数，标题与描述统一口径。
- SQLite 的 UNIQUE/外键错误暴露原始英文文本：翻译为与内存仓库一致的中文 `CONFLICT` 消息。

### 变更

- README 补充 HTTP 安全警告（`AGENDA_HOST=0.0.0.0` 无鉴权）、响应形状差异、错误码表与时间入参说明，并新增“网页界面”一节。
- 测试总数 86 → 104。

## 2026-12-03

### 新增

- 核心层：事件/提醒数据模型、领域规则、时间工具、查询契约。
- SQLite 与内存两套仓库，跑同一套契约测试。
- 用例：事件、议程（周视图/未来 N 天）、搜索、提醒投递、导入导出、归档与回收站清理。
- JSONL 文件日志、容器组装、冒烟脚本。
- 导入导出 JSON（`merge`/`append`/`replace`，replace 前自动备份）。

### 修复

- P0：未来提醒在首次 tick 就被提前投递并写 `firedAt`；现在只处理 `fireAt <= now`。
- done 事件缺少 `completedAt` 时永远进不了归档。
- Unicode 大小写搜索在内存与 SQLite 下结果不一致。
- NaN/Infinity 分页参数泄漏到 SQL；非法日历日期静默进位。
- 零长度区间在窗口起点漏查；内存仓库不校验提醒 id 唯一。
- 单条通知失败会中断整批；空集合清理误报缺少备份目录；同一毫秒两次清理覆盖备份；`reminders: [null]` 抛 `TypeError`。

### 变更

- 新增 14 个针对测试报告的回归测试，测试总数 72 → 86。

## 2026-12-03 初始

- 初始化仓库：TypeScript 项目结构、`.gitignore`、`LICENSE`、README。
- README 注明代码由 AI 生成，作者负责需求、评审与测试。
