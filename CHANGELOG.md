# 上线日志

## v0.1.2 · 2026-10-08 17:17（北京时间）
- 改动：新增 `npm run publish-cloud`（预览差异／`--yes` 重新导入并发布／`--code-only --yes` 只发代码）；快照记录 `importedAt`，“今天”页顶部显示“资料更新于”，超过 24 小时标黄。
- 发布方式：完整发布。导入时间 2026-10-08T09:17:46Z；资料 57 份（ECON、OCSA Week03 的 revision、recall-answers、mistakes、recall-tracker 共 8 份变更），回忆题 6 题状态变化，任务无变化；Notion 作业表 73 项只读刷新，与之前快照一致。
- Cloudflare 版本：`8d81da67-3d1d-4583-8d1f-eb8424cf601f`（100%）。
- 线上检查：`/` 跳转登录，`/auth/login` 200，未登录 `/api/local/data` 401；D1 快照导入时间与题数（40）回读一致。
- 授权：自本版起，课程目录中已归档资料及状态快照的发布按学习目录 `AGENTS.md`“工具与资料分工”第 8 条执行，不逐次确认；代码改动仍需用户确认。

## v0.1.1 · 2026-10-08 17:02（北京时间）
- 改动：“今天”页新增焦点卡（逾期必须任务 → 48 小时内必须任务 → 到期回忆题 → 无事项）。只改 `app/page.tsx`、`app/globals.css`。
- 来源：Gemini Spark 起草，Claude 整合修正（复用 TaskRow、以 `data.readAt` 作当前时间、保留真实 Notion 链接、手机端标签不折行）。
- 发布方式：只更新代码；沿用上次的 57 份资料文件，未执行 D1 导入，云端任务快照与练习记录不变。
- Cloudflare 版本：`b4e5cfc5-a227-490b-ab14-025ac134a953`（100%）。上一版于 2026-10-08 15:07 发布。
- 线上检查：`/` 跳转登录，`/auth/login` 200，未登录访问 `/api/local/data` 401、静态资源跳转登录。登录后的页面由用户确认。
- 用户确认：2026-10-08 登录后焦点卡显示正常。
- 回滚：`wrangler rollback --config dist/server/wrangler.json`，或在本仓库 `git checkout v0.1-online` 后重新构建发布。

## v0.1 · 2026-10-08 15:07（北京时间）
- 首次上线 unncstudy.online：今天、课程与资料、回忆练习、同步与状态；个人密码登录；57 份课程资料与任务／回忆题快照。
