<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 旧网站 Notion 同步清理（2026-10-21，未发布）

基线：`provestx/unnc-year1` 最新 main `5a8b1541804ad77045ea3659dee42a51c83c316e`，开工前已读取根目录 AGENTS.md、核对远端 SHA 并 pull；独立分支 `codex/remove-notion-residue-20261021`。本报告描述候选源码，不代表生产版本、计划任务或密钥已停用。只使用云端环境。

## 清点与处理

| 对象 | 实际依赖与处理 |
|---|---|
| `cloud/tasks.ts` | 网站业务已不用它；handler 只依赖其 `TaskEnv` 类型，其余调用来自旧专属测试。删除全部 Notion HTTP 客户端、读取游标、任务创建/修改/重试、队列执行、夜间续跑、正文下载/缓存写入。handler 直接声明现用 D1 环境，不再声明 Notion 开关或令牌。 |
| `lib/tasks.mjs` | 删除只供旧执行器使用的 Notion 请求属性构造、页面解析、远端合并/冲突处理、游标和队列视图。保留日期工具、普通相等比较、历史快照关系映射及仍被使用的字段列表。 |
| `build/local-workbench.mjs` | 删除 `notionRefresh()` 的 HTTP 请求和快照覆盖；旧 `/api/local/notion-refresh` 返回 410，`liveConfigured` 固定 false。历史快照读取、资料阅读、SQLite 草稿与无关导出保留。 |
| `cloud/handler.ts` | 删除 `fireSync()` 和只为主动入账唤起服务的查询函数。旧 `/api/local/sync`、`/api/local/sessions/import` 返回 410，不唤起学习助手；预览/未登录/跨账号限制继续先执行。已有 `/tasks/{pull,body,operations,retry,sync,check}` 与 `/notion-refresh` 退役响应保留。 |
| `cloud/routine-fire.ts` | 删除只供旧网页唤起使用的 `routineFetch` 和 Anthropic HTTP 代理，历史实例请求返回 404。保留同一 Durable Object 类、绑定、迁移标签，以及现用上传识别和练习批改专用持久 alarm；不删除线上实例。 |
| `scripts/publish-cloud.mjs` | 删除发布时的 Notion Secret 名称检查及要求再连接 Notion 的提示；只修改源码，未运行发布/迁移命令。历史快照防退化检查保留。 |
| `scripts/patch-production-config.mjs`、`vite.config.ts` | 修正把共享定时器/DO 描述为 Notion 同步的旧注释；不改绑定、迁移、schedule 值或生产配置。旧时刻已被现用上传处理复用，不能当 Notion 专属 job 删除。 |
| 依赖包、环境模板 | `package.json` / lock 无 Notion SDK；cloudflare-env、Vite 配置和生产配置模板无 Notion 凭据字段需要删除，包文件未改。 |
| jobs / workflows | 唯一仍直接引用 Notion API 凭据的 workflow 是受保护的 `codex-study-backup.yml`，服务独立助手/学业流程；本次不改。发布工作流为手动入口；未唤起任何 workflow、部署、merge 或生产删除。 |
| UI 与客户端 | 实际 app/hooks 无上述旧主动 API 调用；已有按钮此前已移除。保留只读同步/状态导航、来源链接、Git 摘要和账号状态；不删正常学习历史 UI，也不碰并行掌握度移除工作。 |
| 测试 | 删除纯旧实现测试 `audit-sync.mjs`、`production-task-content.mjs`；`tasks-and-archives.mjs` 中只删退役队列测试和模拟 REST，保留回收站/学习记录测试并改为验证退役路由不发外部请求、不改六张历史表。移除 production-runtime 的失效 tasks mock；更新 import API 的两个状态断言。新增本地刷新退役检查，补测旧代理不能发外部请求。 |

## 明确保留的引用

- **现用受保护助手 API**：`90-System/cloud-backup/cloud-api.mjs` 的 `notion()` 仍调用 Notion；`prepare.mjs`、`.github/workflows/codex-study-backup.yml` 仍依赖 `NOTION_API_TOKEN`。这是独立学习助手的任务/摘要/日历工作链，本次明确排除，不能称“全仓 Notion API 已归零”。相应测试和配置说明也保留。
- `scripts/pull-reviews.mjs`：真实网页批改取回、归属校验、标记入账、历史 `task_checks` 兼容和只读状态完成标记，仍被 AGENTS.md 规定的助手流程使用。不是本次删除的旧网站 Notion HTTP 客户端。
- `cloud/site-tasks.ts`、`lib/site-tasks.mjs`、账号缓存正文读取、`cloud/schema.sql` 及旧迁移：D1 网站任务的版本/回执/隔离、历史 `task_operations/task_cache/task_versions/task_sync_state/task_checks/cloud_sync` 与正文记录全部保留；不会把待确认旧请求自动当已完成。
- 普通 `notion` / `notionPageId` / `notionReadAt` 数据字段、`notion-blocks-v1` 正文格式、来源 URL、`data/notion-snapshot.json`、课程和录音原始资料、Notion-Inbox、Logs、Versions、既有审计证据与 CHANGELOG 不改。
- `scripts/account-task-export.mjs` 解析已提供的私有导出，不调用 Notion HTTP；无关导出、备份及学习数据恢复工具保留。
- 现用 Worker minute Cron、历史时刻 schedule、`RoutineFire` 上传/批改 alarm、07:30/22:30 学业助手及 Codex 备用安排保留；没有撤销 OAuth、助手连接器或学业提醒。

## 历史说明的适用范围

既有 `90-System/notes/workbench-task-course-sync-2026-10-10.md`、`workbench-v040-audit-release-2026-10-10.md`、旧 stage2 接通文档、CHANGELOG 与证据说明的是当时实现。它们仍有审计价值，本候选不再适用其中配置 `NOTION_TOKEN` / `NOTION_TASK_SYNC_ENABLED`、调用旧路由或验收旧队列的步骤。保留原文及发生过的发布/失败事实，当前 README 链接本报告，不改写旧历史为“从未实现”。

## 全仓引用检查

`git grep -I -l -i notion -- .` 对全部 tracked 文本做文件级清点，不读取 ignored 环境文件。结果在 [完整文件索引](notion-retirement-20261021-references.json)：323 个文件，含历史文档/证据 161、资料/来源 16、受保护助手 6、规则/学习状态 81、测试 26、网站读取器/类型/链接/边界说明 33；索引生成于新增本报告前，仅保存文件名，无 secret 值。

对网站 `app/build/cloud/hooks/lib/scripts` 再检查 `api.notion.com`、`Notion-Version`、`NOTION_TOKEN`、`NOTION_TASK_SYNC_ENABLED`：均无可执行引用。生产构建 `dist/server` 和 `dist/client` 同样检出为零。全仓保留的直接 Notion API 调用仅见上述受保护 cloud-backup；普通来源和历史证据不应据关键词批量删除。

## 验证与已知基线问题

验证只使用临时 SQLite、合成 D1/模型回包、本地 Worker 与构建，不读取真实 secret、不调用生产写入。

- `npm ci --cache /tmp/unnc-notion-npm-cache --workspaces=false --include=dev --include=optional --no-audit --no-fund`：成功，package/lock 未变。
- `tsc --noEmit`、`CLOUDFLARE_DEPLOY=1 npm run build`、`npm run lint`：通过；lint 为零 errors、32 warnings，无本次修改文件警告。
- 网站任务、正文、批改、预览、来源、日期、本地上传隔离：75/75 通过。退役/历史表/回收站与本地快照检查：7/7 通过。
- 上传后台 runner、配置绑定及文档边界：110/110 通过。
- native 账号隔离、学习服务、现用批改、问题再生成及上传/批改唤醒：130/130 通过。最终退役/DO/Worker runtime 集合为 23/24 通过，唯一失败是下述已复现的 main 基线问题。
- 最终构建和 TypeScript 再验证通过；[此次验证原始日志](evidence/notion-retirement-20261021/)保留对应命令输出（只规范终端控制符和行尾空白），含 pristine main 的复现证据；汇总见 `summary.json`。
- `production-runtime.mjs` 的 `Worker maintenance uses the real signed legacy role verifier` 有已知基线失败：期望 200，实际 503。已用 `git archive` 从同一 main SHA 提取未修改源码，在独立 `/tmp/unnc-notion-baseline` 复现同一失败；此次不扩大范围修改身份规则，不能宣称完整测试全绿。
- 全仓 `npm run format:check` 和所有修改/新增源码的格式检查通过。发布脚本保持其仓库专属 singleQuote 配置，只做 22 行删除的最小 diff。早期删除处的额外空行已修正；最初在临时目录未带该配置的对比失准，不能算 main 格式失败。此处是本地检查，不是 CI run；没有以旧 CI pass 代替此次验证。

## 并行冲突与规则协调

本 patch 不修改 AGENTS.md、system-guide.md、首页、共享待办、学习日志或课程资料；七条规则修订由主审计线程集中处理。

需要其协调的准确位置：

1. AGENTS.md「工具与资料分工」第 8 条的“保留只读同步导航和状态、既有网页来源入账与第 11 条助手流程”可继续保留；补充旧网站客户端/HTTP 主动入口已在候选源码删除，避免误把保留助手流程解释为可以重新连接网站 Notion。
2. 同节第 10 条“保留现有同步入口的可信归属检查”及 README 第一批描述，可改为“既有助手入账保留可信归属检查，旧网页主动同步/入账 API 已退役”；owner 第二批同步仍不能宣称已开通。
3. 「自动化启动与结束日志」第 11/12 条及 Active recall 第 14 条属于受保护助手流程，此任务不要求删除；请勿因清理网站旧实现而一并移除其 pull-reviews、租约或提醒。

最可能冲突：`cloud/handler.ts`、`cloud/routine-fire.ts`、`vite.config.ts`（运行时/审计任务）；`tests/tasks-and-archives.mjs`、`tests/audit-backend.mjs`、`tests/preview-account.mjs`、`tests/production-runtime.mjs`（历史/掌握度任务可能触及）；README 与发布脚本也需逐块整合。未改 `app/page.tsx`、`app/history-view.tsx`、`app/workbench-views.tsx`、workbench-types、package/lock 或数据库 schema。应对独立提交逐块 cherry-pick/核对，不能整文件覆盖他人版本。

## 生产后续（另待授权）

| 准确对象 | 后续与影响 |
|---|---|
| Cloudflare Worker `unncstudy-workbench` 的 `NOTION_TOKEN` Secret、`NOTION_TASK_SYNC_ENABLED` 变量 | 当前存在性未查询。若存在，用户授权后核对实际消费者再移除；只影响已退役网站任务连接，不能顺手撤销相同 Notion integration 的其他共享权限。本候选 `keep_vars` 保留原行为，不会自动清理生产变量。 |
| 同 Worker 的 `IMPORT_ROUTINE_TOKEN` Secret | 候选已没有网站代码消费者；实际存在性/其他外部用途未核验。可单独授权后做元数据依赖核对与清理，不能撤销用户 OAuth 或助手 routine。 |
| `RoutineFire` 旧 `anthropic-wnam` 实例 | 候选不再代理 HTTP；不删线上 Durable Object，也不能删除共享 `ROUTINE_FIRE` 绑定/迁移，否则现用上传与批改后台唤醒受损。 |
| 共享 Worker schedules（源码旧 `30,50 14 * * *`、`10 15 * * *`，以及现用 minute 处理） | 未查询/变更生产 schedule。没有确认可独立删除的 Notion 专属 schedule；授权后也须保留上传/学习后台处理，不能整组停用。 |
| `codex-study-backup.yml` / `NOTION_API_TOKEN`、Claude routine `trig_01Wu7eFS64Wx1tkN6jWKMLj9`、学业提醒 | 明确保留，不列为此次应撤销对象；未来若要取消助手 Notion 能力需单独改变授权范围。 |

没有执行生产密钥读取/修改、Notion 数据删除、OAuth 撤销、连接器操作、计划任务停用、生产命令、合并或部署。生产清理尚未授权，结果不是“线上已停用”。
