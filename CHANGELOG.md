# 上线日志

## v0.2.0 · 2026-10-08 17:44（北京时间）
- 改动：网页回忆练习结束后由云端批改（DeepSeek `deepseek-v4-pro`，OpenAI 兼容接口，密钥 `GRADER_API_KEY`），依据来源周 revision.md 逐题给出判定、缺漏、正确要点和下次题干；掌握度与下次复习日期由代码按 AGENTS.md 规则计算，立即叠加到网站；新增 D1 表 `cloud_reviews`、`npm run pull-reviews` 入账脚本。另修正题干读取：只读 revision.md 的 Active recall 小节（17:33 已先行发布数据修正，版本 `2d7a3712`）。
- 发布方式：完整发布，导入时间 2026-10-08T09:44:21Z；ECON、RWAC 的 revision 与 tracker 4 份变更，6 题状态变化，任务无变化。
- Cloudflare 版本：`932252fe-c589-4516-bbef-1797d13cb5a3`（100%）。
- 检查：本机以模拟批改服务跑通结束→批改→报告→叠加→下一轮题干→取回→标记入账；失败重试、重复批改不重复调用、未登录 401、跨站 403；线上 `cloud_reviews` 表已建，未登录批改接口 401。真实 DeepSeek 批改待首轮真实作答验证。
- 17:50 用户在 Cloudflare 后台配置 `GRADER_API_KEY`（Secret），平台自动生成版本 `c3b6ce29-76e5-4516-beff-af8919edd81b`，代码同 `932252fe`。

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
