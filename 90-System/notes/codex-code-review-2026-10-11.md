# Codex 代码质量审查 · 2026-10-11

范围：`main`（`d8cf1de`）中 Codex 于 2026-10-10 编写的工作台代码（任务中心、确定性 Notion 同步、练习回收站、v0.4.0 审计修复）。审查对话：Claude 2026-10-11-2。只读审查，未改代码。

基线检查（应用目录 `90-System/workbench/`）：`tsc --noEmit` 通过；`npm run lint` 0 错误、5 警告（3 个 `react-hooks/exhaustive-deps` 经查为有意省略，无实际问题）；`node --test tests/*.mjs` 128/128 通过。

总体：逻辑与测试质量高（权限守卫、操作查重、同任务单一未完成操作的唯一索引、写前二次读取与回读确认、参数化 SQL、隔离测试与 CI 发布门槛）。问题集中在可读性和文档。

## 1. 代码压成超长单行，几乎不可读

- 现象：`app/tasks-view.tsx` 64 行 / 20 KB，最长一行 2535 字符；`cloud/tasks.ts` 185 行，Prettier 格式化后为 857 行；`cloud/handler.ts` 461 行中 55 行超过 200 字符。
- 来源：这种写法在 Codex 之前已存在（`2a68f1a` 时 `handler.ts` 91 行中 25 行超过 200 字符），Codex 延续了它，代码量增加数倍。
- 影响：审查和修改容易出错；`git diff` 一处改动显示为整行替换，看不出具体改了什么。
- 建议：在应用目录加 Prettier 配置，一次性格式化全部源码（只改排版、不改逻辑），在 CI 加格式检查；以后的 Gemini/Codex 交接包要求提交前格式化。
- 风险：一次性大 diff，会和进行中的分支冲突；宜在没有其他开发分支时做，格式化前后各跑一次完整测试。

## 2. 说明文档冗长，与 AGENTS.md 基本规则第 12 条冲突

- 现象：`90-System/notes/workbench-v040-audit-release-2026-10-10.md`、`workbench-ci-recurrence-2026-10-10.md`、`workbench-plum-blossom-release-2026-10-11.md` 及 `CHANGELOG.md` 的 v0.3.15、v0.4.0 条目，大量使用“不宣称……”“不能据此认定……”“本报告不把这一步标为已完成”等长句；更新日志以术语为主，用户难以读懂。
- 第 12 条要求：只在例外时加简短标签，不写“未独立核验”“不能推定”等长句。
- 建议：交接包加入“CHANGELOG 用用户能读懂的话写，每版不超过 5 条；发布记录只写结论、证据链接和遗留，限制性说明用第 12 条标签”。已写的历史记录不改。

## 3. 同任务并发提交时显示数据库原始报错

- 位置：`cloud/tasks.ts` 的 `queueTask`。
- 现象：先查是否有未完成操作，再 `INSERT ... ON CONFLICT(op_id) DO NOTHING`。两个不同操作 ID 同时提交同一任务时，第二条会违反唯一索引 `task_operations_active`（`entity_id`，`status!='confirmed'`）。该冲突不在 `ON CONFLICT(op_id)` 覆盖范围内，SQLite 抛出约束错误，`cloudRequest` 的 catch 把英文原始信息以 400 返回到页面。
- 影响：数据安全（拦截本身正确），只是提示不友好。触发条件为同一任务两端几乎同时提交，较少见。
- 建议：捕获该约束错误，改为返回“该任务还有待同步操作，请先重试或处理冲突”（与现有提示一致），并补一项并发提交测试。
