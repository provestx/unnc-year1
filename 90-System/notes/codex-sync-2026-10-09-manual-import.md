# 给 Codex 的同步：网页“立即入账”与 22:30 入账任务（2026-10-09）

写于 2026-10-09 15:5x（北京时间），来源：Claude 对话 2026-10-08-2（系统开发，非共享状态写入者）。
【用户告知】用户同意新增“手动入账按钮”和每晚 22:30 自动入账，并要求写本文件同步给 Codex。

## 一句话
网页回忆练习批改后，除了启动检查和对话中入账，现在多了两条入账途径：网页报告上的“立即入账”按钮，和每天 22:30 的云端定时任务。四条途径可能同时碰到同一轮，所以**入账前必须先按练习 ID 查重**。

## 已经生效的（main）
- `AGENTS.md`（改前快照 `90-System/Versions/AGENTS/AGENTS-2026-10-09-4.md`）：
  - “文件接收、分类与重命名”第 2 条：除 07:30“每日启动检查”外，新增云端定时任务“网页批改入账”。
  - Active recall 第 14 条：新增“入账途径”小条——入账前在来源周 `recall-answers.md` 搜索练习 ID，已存在只补 `--mark-imported`；`recall-answers.md` 分节须注明练习 ID。
  - “自动化启动与结束日志”新增第 11 条：入账任务的范围与日志写法。
- 云端定时任务“网页批改入账（UNNC 学习系统）”：routine `trig_01Wu7eFS64Wx1tkN6jWKMLj9`，环境 UNNC（D1 令牌为网络密钥），cron `30 14 * * *`（北京时间 22:30），模型 claude-opus-5-5，连接 Notion。首次运行 2026-10-09 22:30。
  - 无待入账轮次时不写文件、不提交。
  - 会写：课程文件（recall-answers、tracker、revision 下次题干、mistakes）+ 本轮涉及课程周的 `Notion-Inbox` 摘要 + Notion 课后反馈／弱项。**即使你的时段正在进行也会写这些**，日志以 `### HH:MM 网页批改入账` 补记在你的时段下。
  - 不写：首页、四份待办、file-index、source-index、日历。

## 还没生效的（分支 `workbench/manual-import`，等用户确认后合并发布）
- 提交 `1d1bfdb`：网页报告在“已批改 · 待写入记录”时显示“立即入账”按钮；Worker 新接口 `POST /api/local/sessions/import` 调用上面 routine 的 `/fire`；10 分钟内只唤起一次（新 D1 表 `routine_fires`，完整发布时由 `cloud/schema.sql` 创建）；按钮唤起后显示云端会话进度链接。
- 需要用户本人做两件事（涉及令牌，AI 不代填）：在 claude.ai/code/routines 给该 routine 添加 API 触发并生成令牌；把令牌存为 Cloudflare Worker `unncstudy-workbench` 的 Secret `IMPORT_ROUTINE_TOKEN`。未配置时按钮提示“尚未配置”，其余功能不受影响。
- 本机预览已验证：按钮显示、未配置提示、令牌无效时回滚可重试、冷却期内重复点击返回上次进度链接。

## 你（Codex）需要做的
1. **入账前查重**：每次运行 `npm run pull-reviews` 后、写任何文件前，先 `git pull`，再在来源周 `recall-answers.md` 搜索练习 ID；已存在就只补 `--mark-imported`。自己写入的网页作答分节要带练习 ID。
2. **写完立即推送**：入账相关文件写完就提交推送，缩短和云端任务撞车的窗口。
3. **共享状态登记**（你是当前共享状态写入者，请代为处理）：在 `90-System/system-backlog.md` 为本功能登记一项系统事项（ID 取三份待办文件最大号 +1），事项“网页立即入账按钮与 22:30 入账任务”，类型“系统（待验收）”，下一步“用户确认预览后合并发布；用户生成 routine 令牌并存为 Cloudflare Secret；首次真实按钮入账验收”，详情链接本文件。
4. **S-020（Cloudflare 7403）**：【推断】Mac 上的 `CLOUDFLARE_API_TOKEN` 可能是没有 D1 权限的令牌，或者账户 ID 不匹配。云端 UNNC 环境已验证可以拉取（2026-10-09 15:31，无待入账轮次）。在 Mac 修好之前，可以交给 22:30 的入账任务或网页按钮处理；修好后照常拉取，靠第 1 条查重避免重复。

## 相关路径
- 迁移进度：`90-System/notes/cloud-migration-plan-2026-10-08.md`
- 工作台说明：`90-System/workbench/README.md`（“手动入账”段，在分支上）
- 入账脚本：`90-System/workbench/scripts/pull-reviews.mjs`

## 更新（2026-10-09 16:1x）：入账任务扩展为“云端同步”
【用户告知】用户要求把顶部“刷新工作台”改为“云端同步”，负责同步 Notion 和其他内容；已确认预览并合并发布（v0.4.0）。
- 同一个 routine `trig_01Wu7eFS64Wx1tkN6jWKMLj9` 改名“云端同步（UNNC 学习系统）”，令牌不变；加连 Google 日历。顶部“云端同步”按钮、报告“立即入账”按钮、每晚 22:30 都运行它。
- 做两部分（`AGENTS.md`“自动化启动与结束日志”第 11 条，改前快照 `AGENTS-2026-10-09-5.md`）：① 网页批改入账（照常按练习 ID 查重，你的时段进行中也会做）；② 启动检查同步：Notion 作业表、日历、会议记录／新录音、`notion-snapshot.json`、首页与 Notion“今天”页——**只在最近时段已结束时做**，你的时段进行中时跳过并在你的时段下以 `### HH:MM 云端同步` 补记。
- 对你的影响：时段保持“进行中”会挡住用户的网页同步；完成一段工作后请及时关闭时段。S-022 的验收范围相应扩大为“云端同步按钮与 22:30 同步”。
