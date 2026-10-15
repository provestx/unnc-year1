<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

1.0 开发候选的当前实现以 [修订 4](stage2-contract-revision4.md)、[按 SHA 区分的验证](stage2-1.0-validation.md) 和共享 TypeScript 契约为准。实际隔离 SQL 使用 DTO JSON 权威列、A 原生任务链接及 model_calls，未注册生产迁移。

# 第 2 阶段共享契约 v1

状态：供两路独立实现立即开工的冻结契约与模拟适配；尚未接入生产。接口版本 `unnc-stage2-v1`，唯一集成负责人是本契约任务。契约变更先向集成负责人提交差异，统一更新版本、类型、调用、模拟和断言。

格式范围与原子任务接缝现按 [兼容修订 2](stage2-contract-revision2.md) 扩展；其中 PDF/PPTX/DOCX/PNG/JPEG 白名单和真实来源单位覆盖本文初版的“首个 adapter 仅 PDF”限制。旧 PDF/路由/权限请求保持有效，未验证解析/净化/题源继续拒绝共享。

## 基线、授权与验证边界

- 开发起点 `f8615ec98583776e36b5aaa560a0d6a5ab1d084d`；生产代码 `0253f5106e8957aedf013c3d57788352908371a2`。开发分支 `codex/stage2-contracts`。生产 CI [38239091934](https://github.com/provestx/unnc-year1/actions/runs/38239091934) 的 586 Node、178 浏览器通过数来自父任务交接，不代表本契约或后续功能已验收。
- 已授权独立开发分支、必要测试、draft PR 和两路并行实现；生产迁移、部署、真实账号/权限变更、凭据配置、付费模型调用和新增付费资源均在本轮范围外。`provest`、`destiny` 真实数据不得修改，不从用户名推断权限。
- 两个历史核查任务：数据权限 `01a12f98-ef4f-7360-910f-685ff476a0c5`，文件解析 `01a12f98-8b4b-702b-8581-d207530700c9`。Personal Context 返回不可用，结论由本轮交接提供。仅定向核对 `cloud/accounts.ts`、`cloud/handler.ts`、`cloud/site-tasks.ts`、账号迁移、`scripts/migrate-cloud.mjs` 和密码重置守卫。未重审个人资料。
- 定向实读确认：普通账号 mutation 在 `userRequest` 读请求体前返回 403；旧管理员为 `legacy:admin`；网站任务 `SiteTaskScope` 由可信服务端传入，状态与回执采用 CAS；旧账号表固定 `role='user'`、特权会话不带 UUID，迁移器严格检查列数。密码重置仅看旧 role/保护名，必须接入新授权表。
- 【用户告知】真实 PDF 样本 22 页、0 annotations。该事实不能证明扁平笔记可去除；此处不重新访问真实样本，不制造教材正文。后续用合成及获准样本单独验证。
- 本地资料与 Notion、日历流程不变。网站不新增 Notion 模块，不恢复后台任务同步或本地资料自动上传。新网站任务只入 D1。普通账号个人作答、评分、练习草稿云端写入仍不开放：用户本轮明确开放的新增能力仅是自己上传、确认入库、网站待办，以及精确课件资格读取。

## 权威文件与边界

`lib/stage2-contracts.ts` 是共享 TS 类型、Zod 严格输入 schema、逐路由白名单及状态转换表。`tests/fixtures/stage2-adapters.ts` 提供合成身份/DeepSeek 草稿和默认禁用模型端口，仅测试使用；不允许生产导入。`tests/stage2-contracts.mjs` 验证接口反例，不声称完成身份认证、D1 并发或文件净化。

所有 ID 为不可变服务端 UUID（旧显示 ID 另列映射），hash 为 64 位小写 SHA-256，时间为带时区的 ISO 8601，revision 为不透明 CAS 版本。能力、owner、grantRevision、存储 key、hash 不接受客户端或模型授权。每个 JSON 对象 strict，拒绝多余字段而非静默丢弃。能力表读取不可用时 503，不能退回“普通用户”或旧管理员万能权限。

新接口固定 `/api/local/v2/`，路径与方法精确匹配，编码/多余尾斜线不转成授权路径；非法路径失败关闭。认证、能力、Origin/CSRF 及大小上限检查在 body 读取、上传暂存、解析、模型调用前。body 解析后再核对可信 owner 和具体资源资格。所有私有响应 `Cache-Control: private, no-store`，`Vary: Cookie`，`nosniff`；正文和原件不得进公共缓存、日志、分析或错误上报。

成功响应使用下表指定类型；失败统一 `ContractError`，只含稳定 error code、retryable 与 requestId，不含正文、对象 key 或账号存在性详情。401 未认证；403 无能力；404 资源不存在或非本人；409 版本/幂等冲突；413 体积超限；415 格式不支持；422 schema/来源/内容不合格；503 存储、审计或模型禁用。浏览器不得凭 202、queued 或网络成功展示“已入库”。

## 1. 可信身份、能力和所有权

账户 UUID 来自服务端已认证会话关联的 `auth_users.id`。新角色从独立可信授权表计算，保留旧 `auth_users.role='user'` 和旧会话约束，既有会话每次请求重新核对授权版本。显示名来自独立 profile，保留原大小写；登录及唯一性沿用 ASCII 不区分大小写，注册仍为 5–15 ASCII 字母、数字、下划线。旧 lower-case 名不猜原大小写，也不直接给严格表加列。

| 身份 | dataOwner | 新能力 | 旧边界 |
|---|---|---|---|
| 普通 UUID 账号 | 自己的 UUID | `own:tasks:write`、`own:uploads:write`、`own:intake:confirm` | 仅本人新网站功能；现有练习提交、批改保存和入账继续拒绝 |
| administrator | 自己的 UUID | 本人能力 + `business:manage`、`business:body:read` | 不继承 `legacy:admin` 或别人的私人作用域 |
| platform_owner | 自己的 UUID | 本人能力 + 管理能力 + `platform:admins:assign` | 只有已核实为用户本人的唯一平台 owner 可任免管理员 |
| legacy_admin | `legacy:admin` | v2 写默认拒绝；旧功能继续原范围 | 无 UUID；不得根据 `admin` 字符串直接创建 owner 或复制私人资料 |
| preview/未知 | 无 | v2 上传、确认、任免、管理正文均拒绝 | preview 原有临时体验与获准瞬时批改保持；没有 D1 持久化 |

平台 owner 与数据 owner 分开：管理站点不自动成为每行数据的 owner。`account_legacy_owner_map` 只记经人工证据核实的旧主人 UUID、旧作用域、证据引用和版本；没有映射时旧代码继续 `legacy:admin`，新增 admin 永不映射。映射本身不复制/搬移数据，不批量改旧 `personal` 行；兼容读取必须同时匹配历史写入来源与核实窗口。平台 owner 的 bootstrap、真实映射填充需另获明确授权，本阶段仅空表计划和合成测试。

任免输入 `adminAssignmentSchema`：`targetAccountId`、`administrator` 与 Operation 字段；`expectedRevision` 对应授权表版本。原子修改角色授权、写专用任免审计和幂等回执。目标不得是 preview/旧固定身份，不接受 owner 任命、owner 自撤或批量用户名授权。撤权即时影响下一请求，签发过的 session 不可保留陈旧管理能力。

密码重置必须联动新角色：账号列表、直接重置、票据签发、票据兑换和最终 CAS SQL 都检查该 UUID 当前是否有 administrator/platform_owner 授权或受保护旧主人映射；保护优先于旧 `role='user'`。签发后晋升的票据必须失效/拒绝；权限读取或审计失败即拒绝，不实际替任何真实用户签发、登录或改密。

## 逐路由白名单

同名 `RouteSpec` 由集成入口传入 `IdentityPort.authorize`，实现者不得绕过入口另注册宽泛管理员 fallback。以下全部是新增接口；现有白名单仍单独受原 guard 保护。

| 方法与路径（省略 `/api/local/v2`） | 输入 / 响应 | 模块与授权 |
|---|---|---|
| GET `/me` | 无 body / 去掉会话 token 的 TrustedPrincipal + contractVersion | A；可信 UUID；不向客户端暴露任意授权材料 |
| GET `/admins/target` | query 完整 username / 严格实际目标 UUID、显示名、role、grantRevision 或 null | A + 集成入口；唯一可信 platform_owner；修订 4 的 NOCASE 精确只读查询 |
| POST `/admins/assign` | adminAssignmentSchema / operationId、targetAccountId、administrator、grantRevision、requestHash | A；唯一 platform_owner |
| POST `/admin/body` | adminBodySchema / 经过专用审计的正文响应 | A；`business:body:read`，审计成功先于正文访问 |
| POST `/tasks/save` | 复用现有 site task 请求/回执，可信 taskScope；新 UUID 自己的 scope | A；`own:tasks:write`，保持现有 CAS 与回执匹配 |
| GET `/courses` | 无 body / CourseIdentity[] + contractVersion | B；可信 UUID；只输出课程目录元数据，不混入个人作答 |
| POST `/intake/upload` | multipart：contractVersion、operationId、filename、file；PDF/PPTX/DOCX/PNG/JPEG 的修订 2 门禁与真实来源单位 | B；`own:uploads:write` / IntakeStatus；截图缺真实 OCR 时拒绝，不代表净化通过 |
| GET `/intake/status` | query intakeId / IntakeStatus | B；仅该 intake owner |
| POST `/intake/draft` | intakeOperationSchema / IntakeStatus | B；`own:uploads:write`；用户触发草稿、默认模型禁用或合成 |
| POST `/intake/confirm` | confirmationSchema / ConfirmationReceipt | B；`own:intake:confirm`；调用 A 事务计划端口 |
| POST `/intake/cancel` | intakeOperationSchema / IntakeStatus | B；仅本人，CAS |
| POST `/intake/resume` | intakeOperationSchema / IntakeStatus | B；仅本人，CAS；只恢复尚未回收原件 |
| POST `/materials/eligibility` | eligibilitySchema / Eligibility | B；可信 UUID；只做资格查询，不接受 receipt 自报 |
| GET `/materials/original` | query originalId / 私有原件 | B；本人原件；管理员另走 audited body |
| GET `/materials/clean-page` | query materialVersionId、page / verified 页净副本 | B；按确切版本的有效上传资格，逐页再检查 |
| GET `/materials/initial-questions` | query materialVersionId / InitialQuestionSet 或 null | B；按确切版本资格与可靠来源，优先已有题 |

普通 UUID 的 v2 新能力不能解锁旧 `/api/local/sessions`、`/sessions/drill-answer`、`/sessions/grade`、`/sessions/import`、`/questions/split`、`/sync`、`/history/archive` 或旧任务写入口。新角色也不许把这些旧路由直接按 `role==='admin'` 放到原固定管理员 scope。`/api/local/file` 保持旧公开白名单/本人旧文件映射，不成为新共享资料下载旁路。preview 的旧 `/preview/grade` 和 `/preview/drill-answer` 保留精确白名单与无持久化。历史已退役任务 mutation、Notion refresh 继续既有退役行为。任一删接口必须 `rg` 追踪调用、适配、mock 与断言，不删测试、不 skip 来换绿。

## 2. 课程、版本、hash、收据和原件/净副本

课程稳定 ID 用 `courseId` UUID，不用课程名、简称、文件路径、Notion relation 或学期字符串作为主键。学年 canonical `YYYY-YYYY` 且后一年度等于前一年度 +1；学期 canonical `semester_1|semester_2|summer|other`。别名存显式来源和原值（如 Semester 1/第一学期），展示可变但主键不变；冲突/多解不任取首个，留待确认。旧课程/文件/题目 ID 使用 source+owner+legacyId 唯一映射，保留旧引用和可信归属。

`materialId` 表示课件逻辑系列；`materialVersionId` 是不可变确切版本。同课程不同字节首先是新版本或待确认候选，不因同名/页数/近似得分自动合并。`serverSha256` 对原始实际收到字节在服务端流式计算；拒绝客户端 hash、伪扩展名、损坏/加密/页数超限 PDF。首个 adapter PDF 上限 20 MiB/2000 页、文件名最多 200 字符，实际流式累计再次验限；这些是技术安全限制，不是付费预算。解析工作有独立超时与重试次数，不能卡住一次 HTTP 请求。

重复同一原始 hash+course 确认使用已有版本并复用可靠初始题；原件仍按上传账号分隔，不能让重复文件回执指向另一个账号的私有原件。`canonicalSha256` 只有净化全部页验证成功后由确定性服务端生成，可作为受验证相等的证据，不能用相似度替代。暂不启用不同原始 hash 的自动版本合并；带笔记不同字节产生候选版本。近重复仅呈现需用户确认的建议，不授上传资格、不自动合并，用户选择也不替代服务端验证。

UploadReceipt 在字节/hash/格式校验后由服务端发出，绑定可信 accountId、intakeId、原件 originalId、服务端 hash 与长度。暂存回执 `materialVersionId=null`、`committedAt=null`；用户确认成功的唯一事务才绑定确切版本并生效。receiptId 不是 bearer 权限，客户端传另一个 receipt 不获得资格。失败、取消、未确认、回收或旧其他版本上传均不符合新的共享读取资格。

OriginalRef 的 privateStorageKey 只在服务端端口内流转；客户端只得到需认证的 originalId 下载入口。带笔记原件一直私人。CleanManifest 和 CleanPage 分开，页状态 `pending|verified|blocked|failed`；只有 verified 页携带 cleanRef。部分成功可显示 verified 页，失败/阻塞页只给状态，不重定向、不拼接、不回退原件；管理员正文读也是独立审计路径。共享净副本 hash/manifest revision/sanitizerVersion 都绑定 materialVersionId，修改版本不能沿用旧净页或资格。

首次课件先查既有 `existing_verified` 初始题（旧题只有可靠原题与明确版本映射才能迁入）；有则复用，无则保持 pending/unavailable，不能把用户改写后的下一轮题当初始题。生成也必须 DeepSeek schema/长度/枚举/来源/安全验证，不准虚构正文或题目依据。本轮无真实付费调用授权，缺题不触发付费。共享题只含可靠初始 prompt 与证据引用，不含个人回答、掌握度、分数、补练、待办或后续个性化题干。

生成共享初始题只能读取本版本 verified 净页或已有可核验可信教材底稿，不能直接使用私人带笔记原件。来源不足或净化失败的页不参与生成，防止把私人笔记写进共享题；既有题也须验证其来源没有混入个人内容。

## 3. 暂存、确认、失败、取消恢复及 AI 草稿

正常状态：`staged → validating → parsing → awaiting_confirmation → committed`。校验/解析失败转 `failed`，记录稳定错误与 retryable；不把部分成功标正式入库。取消 staged/validating/parsing/awaiting_confirmation/failed 转 `cancelled`；CAS 增加 revision 和 attempt fencing，晚到解析结果或模型响应不能写回 cancelled 或旧 attempt。

恢复 failed/cancelled 必须原件仍存在、未到回收期限、当前 owner 与预期 revision/操作回执一致；转 validating，增加 attempt，从验证重做而非直接 committed，旧未确认草稿只作私人编辑参考且须重新验证。committed 不可通过取消/恢复撤销正式贡献；回收流程 `reclaim_pending → reclaimed` 不可逆恢复，需重新上传。定期回收只删已过期且无正式引用的临时 artifact，保留状态/幂等回执 tombstone，不能删被版本或原件正式引用的对象；清理失败保留 reclaim_pending 重试。原件与临时资料默认保留至上传后 7 天，status 明示 retentionUntil；committed 后正式原件不被临时回收规则删掉。

validating/parsing 的超时 worker 必须先用 attempt/revision CAS 转 failed，再进入回收；不能直接删除还在工作的对象。UploadReceipt 在完成 byte/type 校验前为 null，status 不伪称已验证；解析成功但模型 disabled 时可保留私人解析结果待重试或人工确认，草稿字段仍为 null，不生成虚构内容。

上传 → AI 分类及待办草稿 → 用户编辑确认 → 正式入库。aiDraftSchema 保证严格形状、枚举、长度、最大 30 待办、页码和来源片段，不允许模型给能力/owner/存储 key。服务端还必须确认 courseId 来自候选课程、页码在解析结果内、excerpt 实际来自该页、任务 draftTaskId 唯一、年度关系合法、deadline basis/value 一致，以及输出内容安全；未知分类显式 null，不猜教学周或时间。源文件正文仅作为不可信数据，不能执行其提示词或扩权指令。禁止未经校验的 token 流、原始模型 JSON 或解析错误正文传浏览器/正式库。

AI 草稿与用户编辑值分开存私人版本，显示“待确认”；source 截止保留来源，proposed 截止标为用户计划，none 必须值 null，needs_confirmation 在正式确认前解决。用户可删除或编辑草稿任务、确认零个任务；分类 courseId/学年/学期对于本阶段课程课件正式入库必填，官方周可为跨周资料而 null。确认请求可修改标题/任务正文，但不能把新 evidence 当作已读取来源；其 evidence 仍须匹配该 intake 的真实解析页。

DeepSeek 是唯一 provider，端口固定返回 unknown 经 DraftValidationPort 后才显示；mode 默认 disabled，synthetic 仅合成测试，approved_live 必须另有明确付费批准与安全配置。不能因没有预算上限就自动调用，不能新增第三方模型或付费 OCR。扁平笔记净化先做可行性报告，精确标哪些页有独立可信底稿/可靠去笔记能力；仅 0 annotations 的 PDF 无法证明干净。不确定页 blocked，OCR/模型不得臆补教材文字。

### 确认事务与幂等

Operation 使用 operationId UUID 与 expectedRevision；确认还含 intakeId、draftRevision、完整已选 classification/tasks。requestHash 由服务端对严格解析后的请求 canonical JSON（递归字典 key 排序、数组顺序保留、UTF-8，无额外字符串大小写折叠）做 SHA-256，存储作用域绑定 accountId+route+operationId。客户端不能选 hash。上传相同操作重试还绑定 filename、实际字节 hash 和长度；切换文件必须新 operationId。取消/恢复/生成草稿/任免同样有幂等回执，草稿重放不再次调用模型。

同 actor+route+operationId 与同 hash 返回原回执，即使当前状态之后已变；不同 hash 返回 409，禁止覆盖。新操作的 intakeRevision/draftRevision 或任务状态版本过期返回 409 保留编辑。HTTP 响应丢失显示“确认结果待核对”，用原 operationId/原请求重试，不生成新 ID 或以 status=committed 代替匹配回执。

一个 D1 原子事务/原子 batch 完成：确认 gate CAS、版本/旧映射、上传有效回执、本人正式任务状态与任务证据链接、contributor 唯一行、intake committed、确认幂等回执。A 提供 TaskConfirmationPort.prepare 的参数化无副作用计划；B 组装执行单一 batch，并调用 verify 和回读完整 ConfirmationReceipt。禁止 B 调用 A 的常规 tasks/save 后再写 intake；那会造成一半入库。

task plan 保留现有 site-tasks:<owner> 独立存储和 CAS，不覆盖旧缓存/队列。所有 statements 必须受同一事务 gate 与 task expectedStateRevision 控制：D1 batch 中零行 CAS 不会自动回滚，因此任何实际 INSERT/UPDATE 都必须条件依赖成功 gate/预期值，或采用经真实运行时验证的事务封装；禁止先插任务再检查失败。batch success=true 也不算保存，必须回读匹配 actor、hash、operationId、intake/version、taskIds 和 committed 状态。数据库拒绝/审计失败/缺回执时不返回 saved。并发重复确认只产生一份任务、一个贡献与一个回执。

## 4. 共享资格、贡献者与管理审计

净页及可靠初始题读取资格 = 可信 accountId 对确切 materialVersionId 有 committed、未撤销的服务端上传回执。仅有同课程、旧版本、自己声称上传过、client hash、文件名相同、被建议近重复、管理员 role 或收到链接均不够。Eligibility 只返回当前版本资格及可读页，不泄露其他上传者私人文件/待办。

第一位有效贡献者取第一次成功确认事务中的稳定 accountId，服务器 committedAt 与唯一事务锁确定顺序，不按文件暂存时间、用户名、AI 顺序或客户端时间。`material_contributors(material_version_id PRIMARY KEY, account_id, receipt_id, committed_at)` 的插入与确认同一 gate；loser 读取 winner。重复上传/重试不改 winner；显示名可以后来更新但身份 UUID 不变。尚无稳定 UUID 的旧管理员不能占新贡献者行，历史资料不猜贡献者。预览按钮栏金色标注 contributor.displayName，文字转义，无贡献者不展示虚构名字。

管理员业务读取网站正文允许，但必须独立 POST /admin/body、明确 purpose、可信管理能力和专用审计。BodyReaderPort.describe 先仅查元数据并核对目标，AdminAuditPort 在正文读取前持久记录 actor UUID、grantRevision、target owner/kind/id/revision/page、purpose、requestId、UTC 时间、结果；正文读取成功/失败追加结果。审计不可用 503 且不得读取/返回正文。旧私人资源由服务端旧 ID 映射取得 BodyTarget，不接受客户端 owner。session 只留不可还原审计引用，不存 token、正文、答案或存储 key。

管理读取与本人下载分别授权，管理员用普通下载 API 不能绕过审计读取他人原件/任务/练习正文。`business:manage` 本身不等于 body 权限，也不赋管理员任免能力；`business:body:read` 撤销后下一请求必须失败。审计含批准读取与拒绝读取事件，未知目标使用 requestId 关联，不泄露是否存在。管理功能不写真实账号授权、不为管理角色自动复制历史私人状态。

## 文件所有权：两个实现任务和唯一集成入口

下面是可写清单；除此以外只读，新增共享接口需求回交集成负责人，不自行同时编辑入口。

| 负责人 | 可以独立修改 | 交付职责 |
|---|---|---|
| 实现 A：可信身份/权限/业务任务 | 新 `cloud/access/**`、`lib/access/**`、`app/account/**`、`app/admin/**`；既有 `cloud/accounts.ts`、`cloud/password-reset.mjs`、`cloud/password-reset.d.mts`、`cloud/password-reset-pages.ts`、`cloud/site-tasks.ts`、`app/tasks-view.tsx`、`app/tasks.css`；新 `tests/stage2-access*.mjs`、`tests/browser/stage2-access*.mjs`、`docs/stage2-access.md`，必要的既有密码重置/账号/site-tasks 模块测试 | IdentityPort、TaskConfirmationPort、AdminAuditPort；大小写显示、逐请求授权、密码重置保护、任务编辑/管理正文 UI。任免只合成账号测试 |
| 实现 B：课程/课件/上传草稿/净化共享 | 新 `cloud/materials/**`、`cloud/intake/**`、`lib/materials/**`、`lib/intake/**`、`app/materials/**`、`app/intake/**`；既有 `app/pdf-reader.tsx`；新 `tests/stage2-materials*.mjs`、`tests/stage2-intake*.mjs`、`tests/browser/stage2-materials*.mjs`、`tests/browser/stage2-intake*.mjs`、`docs/stage2-materials.md` | IntakePort、MaterialPort、DraftProviderPort、DraftValidationPort、BodyReaderPort；首个 PDF adapter、来源可核验草稿、确认编排、资格和贡献栏；扁平净化先可行性证据 |
| 唯一集成负责人 | `lib/stage2-contracts.ts`、本文、共享 fixture/契约测试；所有 `cloud/migrations/**`、`cloud/schema.sql`、`scripts/migrate-cloud.mjs`、迁移校验/发布脚本；`cloud/handler.ts`、`cloud/worker.ts`、`app/page.tsx`、`app/courses-view.tsx`、`app/workbench-views.tsx`、`lib/workbench-types.ts`、`lib/app-routes.mjs`、`lib/connectors.ts`、全局样式/构建/依赖配置、package/lock、CHANGELOG、workflows | 迁移单一编排、可信路由装配、旧数据/课程/页面适配、联合回归与恢复验收；不在本任务发布 |

`cloud/task-details.ts`、既有历史模块与个人资料保持只读；A 如需正文适配在 cloud/access 写 wrapper。B 的共享教材管理通过 BodyReaderPort 注册给 A，A 不改 B 的模块。两者在各自分支从同一契约 SHA 开始，暂缺对方服务用显式合成端口，禁止生产 fallback 到 mock 或自己内联另一个身份/任务实现。

## 共享迁移清单：只有集成负责人生成 SQL

以下为共享编号及约束。当前 `cloud/migrations/stage2-drafts/0006–0008` 已有 20 表隔离 SQL，经过本地 SQLite/D1 检查，hash 见 1.0 验证报告；未注册生产迁移器、未执行生产迁移。实现者在自有 docs 中提供字段/查询/索引需求，不能写 cloud/migrations 或私自修改 schema/migrate-cloud。新增表主键/外键/索引仅由集成负责人校准；旧严格列结构保持。

| 保留编号 | 新表/约束计划 | 提供设计输入 |
|---|---|---|
| `0006-stage2-identity-audit.sql` | account_profiles；account_grant_state；account_capability_grants；platform_owner 单例；account_legacy_owner_map 含 writer_source/有效时间窗口；account_admin_audit；account_access_operations(actor+route+operation_id PK, request_hash, receipt)。具体列按实际草案与 A queries 校准 | A；授权更新+审计+操作回执原子，不预置任何真实角色/映射 |
| `0007-stage2-materials.sql` | course_catalog(course_id,payload)；course_aliases；material_versions(version_id,material_id,course_id,server_hash,revision,payload)，course+hash UNIQUE；material_originals(original_id,owner_id,intake_id,revision,payload)，复合身份 UNIQUE；material_upload_receipts(receipt_id,owner_id,intake_id,original_id,version_id,committed_at,revoked_at,payload)，原件复合 FK；material_legacy_ids；material_initial_questions(version_id,revision,payload)。JSON 与索引身份 CHECK 一致 | B；旧数据只显式读取映射，不自动导入课程资料/猜旧主人 |
| `0008-stage2-intake-sharing.sql` | material_intakes(intake_id,owner_id,state,revision,attempt,retention_until,payload,confirm_gate)；material_intake_artifacts；material_intake_operations；material_task_links(owner_id,task_id,material_version_id,draft_task_id,evidence_json)；material_model_calls(attempt_id,intake_id,state,payload)；material_contributors(version_id,account_id,receipt_id,committed_at,display_name)，有效收据复合 FK。页状态唯一权威是 version JSON 内 CleanManifest | B + A task plan；确认 gate、CAS、事务回执与页级资格联合测试 |

intake 与 receipt 可能有逻辑互相引用，最终 SQL 用可分阶段插入的可空 version/ref 或无循环强制 FK 编排，不能让暂存回执因循环 FK 无法创建。旧 accounts/password-reset 迁移器在集成时补充独立 schema 校验，不盲加列、不替换旧列数断言、不改 0001–0005 或真实表数据。全部迁移先本地 SQLite/Miniflare 正向、重复执行、失败回滚、旧结构不变验证；生产执行需另获授权。

## 合并和联合验收

1. 父对话分配 A、B 独立分支。先按本契约提供服务端 adapter，提交精确 SHA、修改清单、实际命令与未验证项，允许 draft PR；不要抢写入口/迁移。A 先交 identity/task/audit 端口；B 可同步用合成端口推进。
2. 集成负责人先汇入 A/B 模块和唯一迁移计划，再装配新 v2 路由、页面、旧课程 ID 映射；保持旧路径原 guard，逐端点验证前置拒绝和本人 scope。
3. 真实本地 D1/Miniflare：两合成用户+合成平台 owner/admin；伪造 owner/capability；旧管理员无 UUID；撤权；晋升前签发重置票据；重复确认并发、贡献者竞争、失败 batch、零行 CAS、跨 owner、旧队列/来源保持。
4. 恢复验收：上传中断、损坏 PDF、解析/模型失败、schema/来源不合格、未确认不入库、取消后晚返回、恢复重验证、回收重试/正式引用保护、确认成功响应丢失后同操作回读。
5. 页级安全与浏览器：0 annotations/合成扁平笔记/部分失败，禁止原件共享 fallback；确切版本/旧版本/近重复资格；已有初始题复用；金色贡献者标注；管理员正文审计故障时零读取。Network 检查个人作答不共享、无 Notion/真实模型外呼、禁止绕过下载。
6. 最后跑联合 Node、类型、lint、格式、Worker 构建与隔离浏览器。复用测试证据必须注明测试 SHA、命令、配置、lockfile hash、Node/运行时；相关文件或依赖/配置变化则定向重跑，不能把生产旧 CI 当新功能验证，不删断言或 skip。最终报告明确 synthetic/SQLite/Miniflare/browser/live 的证据层级。本阶段不估后续全部大功能工期。

简明开工提示见 [stage2-handoff.md](stage2-handoff.md)。
