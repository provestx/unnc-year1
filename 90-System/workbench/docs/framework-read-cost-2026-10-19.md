<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 身份与余额读取优化：本地验证记录

基线：`main` / `eb54dc43b3ef627af0e1ef2a69bb1f0aab4552a7`。分支：`codex/fix-budget-display-read-range-20261019`。本次只处理独立框架文件；UI、PDF、学习服务、批改输出验证及共享 clean-copy 路径由其他线程负责。

## 改动与安全边界

1. `cloud/access/identity.ts` 调用 `resolveAccountIdentity()` 时跳过中间显示名查询。紧接着的 `readAccountAuthority()` 仍实时 JOIN 读取并校验同一账号的显示名、角色、owner 与 grants。每次 resolve/revalidate 仍查当前会话及生命周期；事务内权限、会话、来源与版本守卫保留。没有新增权限缓存。`cloud/accounts.ts` 的新选项默认保持显示名查询，因此 `/auth/me` 等独立调用方行为不变。
2. `cloud/intake/daily-usage.ts` 的 `remaining()` 原来遍历全部历史账本，四个结果实际只涉及当前北京时间自然月。增加索引范围，保留原有各项 CASE、跨账号平台汇总、unknown 预占和旧账本兼容逻辑。使用现有 `ai_daily_usage_day_subject` 索引，不新增迁移，不改写账本或预算 admission、settlement、退款路径。下界用月前缀而非月初，保留已有 schema 允许的同月 `YYYY-MM-00` 行的旧汇总语义。

## 查询与耗时证据

同一个已配置 production assembly fixture：本地 Miniflare D1/R2、原生合成登录、真实上传/保存/批改流程；只将外部模型 HTTP 返回替换为固定合法响应。正式批改与引导批改各一题，正式重放不会再发送模型请求。三组 before→after 串行执行，基线 detached worktree 与候选使用同一依赖和测试协议。

| 每次批改 | 正式 before | 正式 after | 引导 before | 引导 after |
| --- | ---: | ---: | ---: | ---: |
| 实际执行 SELECT（含 batch 内顶层语句） | 539 | 478 | 536 | 475 |
| SQL API 调用（batch 算一次） | 472 | 411 | 470 | 409 |
| 单独显示名查询 | 61 | 0 | 61 | 0 |
| 会话查询 | 61 | 61 | 61 | 61 |
| 权限 JOIN 查询 | 72 | 72 | 72 | 72 |
| R2 get | 2 | 2 | 2 | 2 |
| 模型 fixture 调用 | 1 | 1 | 1 | 1 |
| 本地 wall 中位数（毫秒） | 3951.007 | 3597.772 | 4066.737 | 3719.383 |
| 本地 process CPU 中位数（毫秒） | 2425.404 | 2224.693 | 2386.459 | 2245.215 |

计数取实际 first/all/run 与 batch 执行，不将 prepare/bind 重复计数，不把 SQL 子查询当成单独往返。各项计数三次一致。耗时包含本地 RPC 与采集开销，样本仅三对；不能据此承诺线上秒数或将 process CPU 当作线上 Worker CPU。早期与回归并行的候选采样反而更慢，故不用于耗时结论，原始记录保留。

余额测试在 SQLite 与本地 D1 中，用旧的全历史 SQL 作为独立结果 oracle。两名合成用户、七种账本状态、跨年、闰日、旧月、未来月及同月非日历行；所有余额、题数和练习保留额度与旧查询一致。实际查询的 EXPLAIN 从旧版 `SCAN ai_daily_usage` 变为 `SEARCH ai_daily_usage USING INDEX ai_daily_usage_day_subject (day>? AND day<?)`。这是减少扫描历史行，不是减少余额 SQL 调用次数；未读取生产账本或账户真实额度。

逐样本计数、Server-Timing、源文件与协议 SHA-256 见 [结构化证据](evidence/framework-read-cost-2026-10-19.json)。完整原始 fixture、SQL trace、TAP 与构建日志保存在本轮独立证据包中。

## 验证

- 新增 4 项 SQLite/D1 测试：基线 4 项均失败，候选 4 项通过。身份测试同时验证显示名更新立即生效、默认独立查询保留、非法显示名拒绝、克隆 principal 拒绝、grant 撤销生效、停用与会话删除后拒绝。删除只作用于临时 fixture。
- 相关回归 236 项通过：stage2 identity/identity-d1/audit/reset、stage3 account names、multiuser/native account policy、stage4 daily/monthly/legacy usage、learning revalidation/source snapshot 与 runtime configuration。
- 3 对完整已配置流程共 6 次通过，包含批改重放不重复发送。
- 最终源码构建后的 `tests/browser/session-revalidation.mjs` 9/9 通过：本地 Worker/D1 与 headless Chromium 的真实登录、退出及 cookie 切号；另有注入的网络错误、401/503、迟到响应和维护恢复。桌面与 375px 初始加载均覆盖。focus/visibility 事件为脚本派发，不代表真实 Safari 或操作系统切换验收。
- 相关五个源码/测试文件的 Prettier、ESLint、`tsc --noEmit` 与本地 Cloudflare 配置构建通过；依赖锁未变。

没有生产发布、数据修改、真实 AI 请求或 CI 运行。候选不代表线上已修；本地范围优化也未解决原审计发现的其余大量安全重复读取、全量状态装载、队列和 UI 问题。
