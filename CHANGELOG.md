# 上线日志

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
