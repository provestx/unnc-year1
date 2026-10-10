<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# 工作台任务、课程、同步和回收站实施记录

本轮由父任务委派，使用保存的 UNNC 开发云环境；用户 Mac 离线。基线 `885b3d5`（v0.3.14 后最新云端同步），隔离分支 `codex/task-course-sync-trash`。开始前已 `git pull --ff-only`，工作区原本干净，未发现额外 AGENTS 或 `.agents/skills`。明确限定为实现与验证，不推送、合并、部署或迁移正式数据库。不接管共享日志或学习记录，不恢复 Moodle 自动采集或 Cloudflare 浏览器登录。

## 已实施

- 新任务中心：新增、编辑名称／截止／开始／类型／参加要求／课程关联，完成、重新打开，列表、两栏看板、北京时间月历。仅有 Notion checkbox，未构造“进行中”。全天截止保留日期，具体时间按 Asia/Shanghai 转换。
- 稳定映射：Notion page_id 是任务身份；课程 relation ID 对应 courses.md 课程页 ID。取消标题猜测。旧快照缺 relation 明确显示未读取，课程没有 Notion 页时不能构造关联。已通过当前 Notion 连接只读核实作业库已有课程 relation、开始日期及 checkbox，无需改库结构。
- 操作队列：UUID 与完整请求哈希查重，每个任务只允许一个未解决操作；可信历史版本保存在 task_versions。编辑版本为 last_edited_time + 字段 SHA-256，能区分同一时间戳的字段修改。保存后仍为待同步，Notion 回读逐字段一致才确认。
- 冲突：Notion 最新值、可信基线、网页 patch 做逐字段三方比较；不同字段局部合并，同字段保留两端值并逐项选择。选择之后再比较最新状态。写前二次读取，响应丢失先回读；创建附 UUID 段落标记用于查重，不新增数据库字段。
- 独立 D1 task_cache 优先于较旧发布快照；新的 Notion 回读会清理已确认且过期的旧正向 task_checks；未确认的旧勾选不会因无关Notion修改而丢失，重新打开不会被旧已确认勾选恢复。旧未迁移数据库仍可读资料和历史，写按钮显示升级未完成。
- 课程页：关联任务与日历／看板、现有资料、课后反馈状态与只读摘要（最多2400字）、正式错题与 tracker 入口、需巩固题数和最近练习。最近练习采用现有最新100轮读取；全部记录仍由历史分页提供。
- 确定性同步：网页保存后立即尝试；任务／课程页可见时每60秒增量拉取，短时间已读且无待处理队列时复用缓存。游标回退2秒重叠查重，分页100项、每批最多8个操作，HTTP 请求间隔350ms，Retry-After 与指数退避。每日22:30北京时间（UTC `30,50 14 * * *`、`10 15 * * *`）的 Worker scheduled handler 在22:30做全量对账；租约竞争或网络失败可在22:50／23:10补跑，已成功则补跑只读状态后退出；缺少显式连接启用开关时立即返回，不调用 Notion。它只对账任务，原助手22:30学习入账／日历／录音流程继续保留。
- Notion 共享写入沿用 study_writer_lease，同一 `study` key；无法取得时保留队列，绝不绕过。正式缓存／远端写入前断言，结束只释放自己的 owner。网页排队和练习历史归档属于已有网站个人操作，未写 Git 正式学习资料。
- 正文：仅 admin 按需只读 Notion 顶层首100块，子块／复杂结构和余下内容导向原页，不编辑复杂正文。preview 在读取请求体前拒绝全部新写接口，并拒绝任务正文和历史详情，响应不含冲突原值、错误详情、操作 ID 或同步私密状态。
- 回收站：单独 practice_archives 标记，归档和恢复都要界面确认，版本与 UUID 查重；拒绝旧版本和批改中操作。原 cloud_sessions、cloud_reviews、正式学习文件全部保留，已入账与未入账都只隐藏历史，不回滚正式原答、错题次数、成绩、掌握度、资料或 Notion。已批改未入账轮次仍进入原入账流程，提示已写明；未批改归档轮次先恢复才能继续或启动批改。归档不影响既有有效批改在当前学习统计上的叠加。

## 验证与证据

测试只使用临时 SQLite、合成 D1／Worker、虚构账号和 Mock Notion REST，未写真实任务、练习或学习记录。Mock fetch 只接受 api.notion.com，发现模型或其他服务地址即失败。

- 类型检查、Cloudflare 构建通过；eslint 0错误，8项既有警告（原 img、hook、未使用导入／解构与 worker默认导出）。
- 单元／集成：原46项 + 新18项任务／回收站测试；覆盖 UUID重复请求、创建／更新回包丢失、课程 relation、全天／北京时间、跨端局部合并、同字段冲突与选择、相同时间戳内容哈希、租约占用、429退避、旧快照回退、Notion归档对账、正式入账记录归档／恢复、未迁移表和 preview 权限。
- 新浏览器专项5类：新建回包丢失查重、列表／看板／日历和课程聚合、归档确认与恢复、375px布局、preview零写请求。1280px／375px无横向溢出，页面运行错误0。
- 原浏览器11类回归和 practice-refresh 5类针对性回归均通过，页面运行错误0。
- 临时截图：`/tmp/unnc-task-evidence/tasks-desktop.png`、`/tmp/unnc-task-evidence/tasks-mobile.png`。均为合成资料，不包含用户真实私人数据。
- 测试夹具改为把 Wrangler 配置与注册状态写入自己临时目录；云环境 home 只读引起的启动失败已解决。没有读取本机或云端秘密。

复现（应用目录）：

```sh
npm exec tsc -- --noEmit
npm run lint
node --test tests/*.mjs
CLOUDFLARE_DEPLOY=1 npm run build
PLAYWRIGHT_MODULE=/tmp/unnc-browser-tools/node_modules/playwright/index.mjs CHROMIUM_EXECUTABLE=/usr/bin/chromium node tests/browser/tasks-and-archives.mjs
# 同样设置测试浏览器变量运行 tests/browser/workbench.mjs 与 practice-refresh.mjs
```

## 调用成本与 token 设计

| 路径 | 旧实现 | 新模块可核实调用路径 |
|---|---|---|
| 网页完成 | 写task_checks，手动／22:30唤起助手会话，助手在Notion勾选和回读 | D1排队 → 增量查询 → 两次写前页读取 → PATCH → 页回读，通常5次Notion HTTP请求；模型与routine调用0 |
| 新建任务 | 没有网站新建入口 | 已缓存schema时，1次增量查询 + 1次POST创建 + 1次GET回读 = 3次；首次schema校验额外1次 |
| 无变更拉取 | 获取已发布快照，真正Notion更新需助手流程 | 已缓存schema后1次按last_edited_time增量查询／页；短时间重复读取可0次；没有LLM |
| 夜间对账 | 助手云端同步包含任务、学习入账、日历和录音 | 仅任务部分由代码全量查询，最多100项／页；查缺项逐页回读，处理待同步队列，不调用模型 |
| 正文 | 快照没有正文 | 用户打开详情才读取页面与首100块，不自动拉所有正文 |

合成查重测试断言：冷读2次（schema+查询）之后完成新建3次，总计5次；同一UUID再提交不会二次POST。常规映射、哈希、去重、排队、合并、重试和对账没有模型请求。未采样旧助手会话token、未启用真实连续同步，不能声称节省百分比或实际账单下降。旧助手routine仍会按原规则查询任务／做任务对齐，尚未改其授权提示；该重复读取也未计作已节省。批改和原学习入账仍保留既有模型流程，第一版没有新增自然语言模型理解。

## 权限阻碍与上线步骤

环境检查只有存在性：NOTION_TOKEN、CLOUDFLARE_API_TOKEN、UNNC_LEASE_OWNER 均未配置。现有 ChatGPT Notion 连接可只读核实schema，不等同于授权把凭据复制到 Worker；未抽取或转移任何秘密。真实持续双向同步、D1迁移、租约与线上验收尚未执行。

父任务取得用户发布确认，以及在新运行环境使用持续 Notion integration 的明确授权后：

1. 重读最新main、仓库规则、日志和正式数据库状态，保留并发学习更新；审查本分支与本地提交。
2. 使用现有受支持的 Cloudflare 认证，按 lease.mjs 取得唯一 owner，断言并备份D1。凭据只通过用户安全录入或已授权秘密系统配置，不放聊天、Git、日志。
3. 仅执行 `cloud/migrations/0001-task-sync-and-practice-archives.sql` 的 additive DDL：task_cache、task_versions、task_operations、task_sync_state、practice_archives与索引／租约表；不清空现有表，不更新真实记录，不运行测试fixture seed。
4. 先部署连接开关关闭的代码并核验旧快照／历史／preview只读。沿现有已授权发布管线，涉及正式D1导入前重读最新状态并再次断言租约。新增缓存不被旧seed覆盖。
5. 在批准的 Worker 中安全配置 `NOTION_TOKEN` Secret，并向 integration 授权既有作业数据源及课程 relation 目标；不改变字段或数据库结构。显式配置 `NOTION_TASK_SYNC_ENABLED=true` 才打开持续读取／写入。检查正式Cron仅为本轮确定性夜间对账及退避补跑，不替代原助手学习入账，也不恢复暂停的外部登录／采集。
6. 先只读刷新94项当前任务的 relation、编辑版本和截止，核对缓存与页面；再用用户明确选择的日常任务验收新增、修改、完成和重新打开及回读。核查preview全部新写接口403、私人正文403，验证手机及夜间对账状态。不要为了验收删除真实记录。
7. 最后续租／断言、记录实际差异、释放自己租约。归档表没有永久删除路径；回退先关闭连接开关，再回退代码，保留队列、缓存和回收站标记，禁止清库。

## 实际边界

Notion官方更新接口没有提供可用的原子If-Match条件写入。本实现用字段哈希、二次读取及回读压缩竞争窗口，无法保证手机在最后读取与PATCH之间不会同时修改同字段，需保留这一限制，不能把它称作数据库级CAS。创建回包不明而UUID标记仍找不到时保留待确认，不再次创建；若用户改名或删标记，需人工核对该操作对应页面。首次／夜间遇到不可见或已彻底删除页面会保留错误并退避，避免误认为正常完成。课程没有Notion页（当前CCRT）时不会伪造relation。正文只读，课程反馈来自Git摘要状态；不建立第二套正式资料。

官方参考：[查询数据源](https://developers.notion.com/reference/query-a-data-source)、[页面对象与last_edited_time](https://developers.notion.com/reference/page)、[请求限制与Retry-After](https://developers.notion.com/reference/request-limits)。

## 最终验收

- 最终 `tsc --noEmit`、lint（0错误／8项原有警告）、Cloudflare构建、`git diff --check`通过。
- 最终64项单元／集成测试全部通过（原46 + 新18）；新增浏览器5类全部通过，原浏览器11类和practice-refresh5类均通过，页面运行错误0。
- 375px／1280px合成验收截图保存在上述临时证据目录。只有合成数据，无真实记录删除或测试写入。
- 结束前只读fetch确认origin/main仍为885b3d5，未覆盖并发正式状态。代码与本说明保存为隔离分支本地提交；未push、merge、部署、迁移或启用持续连接。

## 发布前补完：回收站迁移能力提示

在本地功能提交 `de64e44` 后，补齐未迁移数据库的界面禁用行为。保持分支 `codex/task-course-sync-trash`，不配置凭据、不执行正式迁移、不push／merge／部署。

- 新增 admin 只读能力接口 `GET /api/local/history/capabilities`，契约版本为1。仅在D1明确返回成功且 `PRAGMA table_info(practice_archives)` 验证必需列、类型、主键及非空要求后返回ready；能力与Notion连接、任务表迁移状态独立。
- 成功读取且表缺失或结构不兼容才返回migration-required；网络异常、查询失败、响应缺失或格式不完整返回unknown。结果不持久化，接口no-store，界面支持重新检查，不用一次网络失败推断升级缺失。
- 能力检查期间、明确未升级、读取失败或未知契约版本时，回收站入口、归档、恢复及确认按钮全部禁用，并明确说明原因。普通历史及原答仍可读；已有归档详情也无法恢复写入。只有本轮已验证ready才启用。服务端写接口再次探测，不可用时在读取操作体／写入前拒绝。
- 新增3项单元／集成测试，覆盖正确结构、缺表／部分结构、preview权限、失败或畸形探测及重新读取恢复；浏览器专项由5类增至7类，验证入口／归档／恢复禁用且零写请求、失败不误报升级、重试启用及未知版本拒绝。
- 补完后的完整单元／集成测试67项通过；类型检查、Cloudflare构建通过；lint为0错误／8项原有警告。专项浏览器7类通过，原workbench 11类及practice-refresh 5类也重新运行通过，全部页面运行错误0，375px与1280px无横向溢出。补完界面合成截图：`/tmp/unnc-task-evidence/history-archive-unavailable.png`。

权限与上线步骤仍沿用上文：代码和mock验收已就绪，持续Notion授权、正式D1租约／迁移以及实际发布尚待父任务协调确认。此次没有真实数据写入或删除。能力探测调用1次只读D1查询，不调用Notion或模型。

探测依据：[Cloudflare D1 SQL／PRAGMA](https://developers.cloudflare.com/d1/sql-api/sql-statements/)、[D1返回结果与success字段](https://developers.cloudflare.com/d1/worker-api/return-object/)。

## 获准发布准备（2026-10-10）

父任务记录用户于18:08北京时间回答“准”：允许既有网站持续读／创建／修改Notion作业库、读取关联课程信息，以及新增表迁移与新版发布；课程权限不能在凭据层面严格只读，代码限制只修改作业。此授权不替代安全凭据录入。

- 远端main重新核对为885b3d5，最近发布Actions #43成功；GitHub连接能读取仓库与CI，沿用既有Actions Cloudflare Secret。当前开发环境Wrangler未登录、Cloudflare变量不存在，不尝试恢复暂停的浏览器登录或复制任何凭据。
- 发布版本v0.3.15。新增发布前迁移执行器，只接受已评审0001 SQL的固定SHA-256；逐条DDL前断言共享租约，回读表与索引并验证原练习、批改、队列、缓存与归档记录数量不减少。部署前记录Time Travel恢复书签，不执行恢复或导出私人记录。
- 既有建表文件的旧 `DROP TABLE routine_fires` 已移除；本次增量迁移只有新增表／索引。快照导入仍沿既有流程，新的队列、缓存和归档不会被seed覆盖。
- CI取得租约后再次检查main提交，已改变则停止发布旧快照，由最新排队任务处理；每次部署／导入前续租、断言，结束只释放本轮owner。
- Wrangler设置keep_vars，保留控制台变量及Secret。只检查Worker的NOTION_TOKEN名称是否存在，不读取值；不配置／复制Notion令牌，不扩大共享库范围，不新建正式验收任务。持续Notion连通与能力需在配置安全完成后，用既有admin会话实际回读核验。
- 线上响应增加公开版本头，CI只读核实登录页版本与200状态、未登录私人历史接口401；不借签名会话或凭据做无人值守个人数据探测。
- 本地71项单元／集成测试通过，迁移保护增加4项，包括既有不兼容回收站表只报告且保留、不擅自改结构。专项浏览器7类重跑通过，验证线上版本响应头取自CHANGELOG；类型检查、Cloudflare构建、脚本语法、workflow YAML与diff检查通过；lint 0错误／8项原有警告。

若Worker尚无NOTION_TOKEN，父任务向用户提供安全接管：在Notion已有或专用integration设置读取／新增／更新内容，仅共享作业库和课程库；通过Cloudflare控制台现有Worker的Secret输入框配置NOTION_TOKEN，开启普通变量NOTION_TASK_SYNC_ENABLED=true，再用已有admin会话“读取并同步Notion”核对当前任务和relation。不得把令牌放聊天、Git、脚本参数或日志。未配置时功能明确待同步，不能报告Notion已连通。

发布、迁移与线上回读的实际结果将在本节后追加。

## 全站审计交接清单

用户要求上线后审计全部网站内容。父任务安排独立审计；此次不借审计修改真实任务、回答、归档或正式统计，后续发现先列问题。

| 页面／路由 | admin | preview | 主要数据流与审计重点 |
|---|---|---|---|
| `/auth/login`、`/auth/logout` | 签名会话、退出 | 独立预览会话 | 统一登录错误、限流、Cookie与公开版本头；不保存密码 |
| `/?view=today` 今天 | 状态阅读、旧任务勾选入口 | 阅读、内存勾选 | Git发布快照＋D1状态；旧完成入口仍经task_checks／助手同步，不能误读为Notion已确认 |
| `/?view=tasks` 任务中心 | 队列、详情、冲突选择、同步 | 任务状态只读 | D1操作队列→租约→Notion作业→回读；未配置时明确待同步；正文限定只读 |
| `/?view=courses`、`course` 参数 | 课程资料／任务／反馈／弱项／练习聚合 | 获准资料与状态，私人反馈／历史隐藏 | Git资料、登记Notion课程ID、任务relation、最近100轮；CCRT无Notion页时不伪造关联 |
| 课程文件、`file`／`pdfPage` 参数 | Markdown／PDF阅读 | 获准资料阅读 | 文件路径白名单映射私有ASSETS；URL恢复、搜索、页码保护；其他格式给原文件入口 |
| `/?view=practice&mode=mastery` | 草稿、整轮云端批改、入账入口 | 内存作答／参考批改 | D1持久草稿→原模型评分→正式学习助手入账；防抖／离开保护和不可回退的已结束状态 |
| `/?view=practice&mode=drill` | 即时小问反馈、补答及历史证据 | 本页即时参考 | 引导补练不提升独立掌握度／错误次数；答对才推进、原答与补答保留 |
| `/?view=history`、历史筛选参数 | 分页、详情、同题时间线、回收站 | 不读取个人记录 | 新归档表只影响历史可见性，正式统计不回滚；能力契约1、未迁移／未知状态禁用 |
| `/?view=sync` 同步与状态 | 原routine入口与确定性任务同步状态 | 只读状态 | 原学习入账／日历／录音routine保留；新任务同步零模型；停止／重试轮询边界 |

接口清单（均经服务端会话校验，未登录私人API为401）：

- 共享只读：GET `/api/local/data`、`/api/local/file`；preview的数据响应需剔除原答／报告／私人反馈。
- admin历史只读：GET `/api/local/history`、`/meta`、`/session`、`/question`、`/capabilities`（后四项均以前述history前缀拼接）；POST `/api/local/history/archive`仅admin，归档与恢复版本保护。
- admin任务：GET `/api/local/tasks/body`；POST `/api/local/tasks/operations`、`/retry`、`/sync`、旧`/check`；POST `/api/local/notion-refresh`；`tasks/`前缀的私人GET及全部写接口preview拒绝。
- admin练习：POST `/api/local/sessions`、`/drill-answer`、`/grade`、`/import`（后三项以前述sessions前缀拼接）；POST `/api/local/questions/split`、`/api/local/sync`。
- preview仅两项模型例外：POST `/api/local/preview/grade`、`/api/local/preview/drill-answer`，结果只回本页、不保存／入账；未知角色及所有其他写请求拒绝。
- 静态资源：`/_next/static/*`、`/favicon.svg`、`/pdf.worker.min.mjs`、`/pdfjs-LICENSE.txt`；直接访问`/__private/*`拒绝。HTTP正式域名重定向HTTPS。
- 后台：22:30北京时间全量任务对账，22:50／23:10租约竞争补跑；显式连接未开启时不调用Notion。既有routine及07:30／22:30助手流程保留，不能把整个学习服务称为零模型。

审计依据：`app/page.tsx`（含WorkbenchNavigation）、`app/tasks-view.tsx`、`app/courses-view.tsx`、`app/workbench-views.tsx`（PracticeView／SyncView）、`app/history-view.tsx`；`cloud/handler.ts`、`cloud/tasks.ts`、`cloud/archives.ts`、`cloud/worker.ts`；`lib/tasks.mjs`、`lib/history.mjs`、`lib/workbench-state.mjs`及本报告“实际边界”。重点比较前端文案与服务端事实，不把mock验收视为正式Notion连通或真实夜间验收。

## 发布实际结果（18:21北京时间）

- PR [#1](https://github.com/provestx/unnc-year1/pull/1) 合并main `1032df5501f02f89502e795fd7d56c7b9afd7ef6`；实现与发布准备提交为de64e44、3b786b1、1421519。沿既有认证发布，没有配置新的Cloudflare认证。
- [Actions #44](https://github.com/provestx/unnc-year1/actions/runs/38044516044)／job114191234818全部成功：依赖、71项测试与类型检查、共享租约、最新发布来源检查、增量迁移、代码发布／快照导入、线上版本回读以及释放本人租约。
- 取得租约后迁移前恢复书签 `0000007f-00000006-00005100-4abda7ff0be5c54ffde7b1ffdd1d0243`；未执行恢复。0001固定SHA-256与已评审文件一致；新增task_cache、task_versions、task_operations、task_sync_state、practice_archives五张业务表，study_writer_lease原已存在；新增三个操作索引。
- 迁移回读：cloud_sessions为6→6、cloud_reviews为5→5；其他新表此前不存在。没有清空或删除真实记录，没有写入合成seed，没有真实任务验收写入。
- Cloudflare正式版本 `5bcd31ba-e54b-43c5-a1f0-a57851997e05` 已绑定unncstudy.online，8资产上传／74复用；D1快照导入27条查询成功。CI没有上次导入记录，导入摘要仍按全量统计，不能把它视为本轮新增学习资料。
- CI从正式域名只读回读：`X-Workbench-Version: v0.3.15`、登录页HTTP200、未登录私人回收站能力接口HTTP401。开发环境对网站的CONNECT仍403，未绕过出站限制；本人没有正式admin／preview浏览器会话验收。父任务可用其已有安全会话做独立全站审计。
- Worker Secret名称只读检查明确NOTION_TOKEN absent。因此持续Notion读／写、正式课程relation初始化、Notion回读确认及真实夜间对账都尚未验收／未启用；任务中心明确显示持续连接未配置和待同步。已发布的是功能与队列，不能表述为Notion连接成功。
- 课程资料、Git反馈摘要／弱项／最近练习和可恢复回收站已发布；稳定任务课程映射仍需安全配置后首次Notion拉取。正式已入账统计与原答保留，回收站没有永久删除路径。

安全接管最小步骤（已有授权，不把令牌发聊天）：

1. 用户在Notion现有符合范围或专用integration中开启读取／新增／更新内容；仅共享已有作业库及关联课程库，不共享上级页面或其他库，不改数据库结构。课程凭据能力并非严格只读，网站代码只写作业。
2. 用户在Cloudflare已有账户的 Workers & Pages → unncstudy-workbench → Settings → Variables and Secrets，通过Secret输入框安全配置 `NOTION_TOKEN`；同时设置普通变量 `NOTION_TASK_SYNC_ENABLED` 为 `true`。无需重设现有登录、评分、routine Secret或把任何值交给助手；keep_vars保证以后发布保留该变量。
3. 在已有admin网页会话“任务中心”点击“读取并同步Notion”，首次只核对现有任务数量／课程relation、编辑版本、截止及连接状态。父任务记录回读证据后才报告连通；真实创建／修改／重开验收若需测试任务，先另报可恢复且不干扰课程／日历的计划，当前不执行。

上线审计可立即读取所有已发布页面和角色边界；Notion外部写入链路与22:30真实定时对账列为因安全配置待验收，禁止以mock结果代替。此次新代码涉及的Notion失败、冲突和幂等路径已在合成环境验证，不能证明真实integration具有所需权限。
