<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

当前本人资料产品目标与实现边界以 [本人资料上传实现](stage2-materials.md)、[本人资料展示](stage2-courseware-display.md) 和根目录 `AGENTS.md` 为准。以下保留非资料产品部分的历史技术契约；旧开工授权、初版启用状态及分工不适用于当前任务。

# 第 2 阶段共享契约 v1

状态：历史接口版本 `unnc-stage2-v1`。旧资料 DTO 和路由仍待后端替换；本次界面与死代码清理不代表完整机制退役，也不提供生产迁移授权。

格式范围与原子任务接缝现按 [兼容修订 2](stage2-contract-revision2.md) 扩展；其中 PDF/PPTX/DOCX/PNG/JPEG 白名单和真实来源单位覆盖本文初版的“首个 adapter 仅 PDF”限制。旧 PDF/路由/权限请求保持有效，未验证的本人资料来源继续拒绝读取。

## 基线、授权与验证边界

- 开发起点 `f8615ec98583776e36b5aaa560a0d6a5ab1d084d`；生产代码 `0253f5106e8957aedf013c3d57788352908371a2`。开发分支 `codex/stage2-contracts`。生产 CI [38239091934](https://github.com/provestx/unnc-year1/actions/runs/38239091934) 的 586 Node、178 浏览器通过数来自父任务交接，不代表本契约或后续功能已验收。
- 已授权独立开发分支、必要测试、draft PR 和两路并行实现；生产迁移、部署、真实账号/权限变更、凭据配置、付费模型调用和新增付费资源均在本轮范围外。`provest`、`destiny` 真实数据不得修改，不从用户名推断权限。
- 两个历史核查任务：数据权限 `01a12f98-ef4f-7360-910f-685ff476a0c5`，文件解析 `01a12f98-8b4b-702b-8581-d207530700c9`。Personal Context 返回不可用，结论由本轮交接提供。仅定向核对 `cloud/accounts.ts`、`cloud/handler.ts`、`cloud/site-tasks.ts`、账号迁移、`scripts/migrate-cloud.mjs` 和密码重置守卫。未重审个人资料。
- 定向实读确认：普通账号 mutation 在 `userRequest` 读请求体前返回 403；旧管理员为 `legacy:admin`；网站任务 `SiteTaskScope` 由可信服务端传入，状态与回执采用 CAS；旧账号表固定 `role='user'`、特权会话不带 UUID，迁移器严格检查列数。密码重置仅看旧 role/保护名，必须接入新授权表。
- 【用户告知】真实 PDF 样本 22 页、0 annotations。该事实不能证明扁平笔记可去除；此处不重新访问真实样本，不制造教材正文。后续用合成及获准样本单独验证。
- 本地资料与 Notion、日历流程不变。网站不新增 Notion 模块，不恢复后台任务同步或本地资料自动上传。新网站任务只入 D1。普通账号个人作答、评分、练习草稿云端写入仍不开放：用户本轮明确开放的新增能力仅是自己上传、确认入库、网站待办，以及本人资料读取。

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
| POST `/materials/eligibility` | 旧接口，待移除 | 不作为新资料所有权接口设计依据 |
| GET `/materials/original` | query originalId / 私有原件 | B；本人原件；管理员另走 audited body |
| GET `/materials/clean-page` | 旧接口，待移除 | 不增加新调用方 |
| GET `/materials/initial-questions` | query materialVersionId / InitialQuestionSet 或 null | B；按确切版本资格与可靠来源，优先已有题 |

普通 UUID 的 v2 新能力不能解锁旧 `/api/local/sessions`、`/sessions/drill-answer`、`/sessions/grade`、`/sessions/import`、`/questions/split`、`/sync`、`/history/archive` 或旧任务写入口。新角色也不许把这些旧路由直接按 `role==='admin'` 放到原固定管理员 scope。`/api/local/file` 保持旧公开白名单/本人旧文件映射，不成为新共享资料下载旁路。preview 的旧 `/preview/grade` 和 `/preview/drill-answer` 保留精确白名单与无持久化。历史已退役任务 mutation、Notion refresh 继续既有退役行为。任一删接口必须 `rg` 追踪调用、适配、mock 与断言，不删测试、不 skip 来换绿。

## 2. 本人资料身份与原件

资料应以服务器持久稳定 ID 关联本人原件、课程、练习与报告。课程别名和显示名称不得改变所有权。服务器计算实际字节 hash 用于完整性、来源证明及幂等，不用内容匹配赋予其他账号资料读取权。

上传回执在格式、字节与来源校验后由服务器发出；确认状态和回执同批保存，客户端自报 receiptId、owner 或存储路径不得授权。私人原件下载始终重新验证当前会话与本人归属；管理员正文读取仍经独立审计。

目标与当前实现边界见 [本人资料上传实现](stage2-materials.md)。当前底层独立化尚未完成，本文旧契约不再作为启用已退役资料产品机制的依据。

## 3. 暂存、确认、失败、取消恢复及 AI 草稿

正常状态：`staged → validating → parsing → awaiting_confirmation → committed`。校验/解析失败转 `failed`，记录稳定错误与 retryable；不把部分成功标正式入库。取消 staged/validating/parsing/awaiting_confirmation/failed 转 `cancelled`；CAS 增加 revision 和 attempt fencing，晚到解析结果或模型响应不能写回 cancelled 或旧 attempt。

恢复 failed/cancelled 必须原件仍存在、未到回收期限、当前 owner 与预期 revision/操作回执一致；转 validating，增加 attempt，从验证重做而非直接 committed，旧未确认草稿只作私人编辑参考且须重新验证。committed 不可通过取消/恢复撤销正式资料；回收流程 `reclaim_pending → reclaimed` 不可逆恢复，需重新上传。定期回收只删已过期且无正式引用的临时 artifact，保留状态/幂等回执 tombstone，不能删被版本或原件正式引用的对象；清理失败保留 reclaim_pending 重试。原件与临时资料默认保留至上传后 7 天，status 明示 retentionUntil；committed 后正式原件不被临时回收规则删掉。

validating/parsing 的超时 worker 必须先用 attempt/revision CAS 转 failed，再进入回收；不能直接删除还在工作的对象。UploadReceipt 在完成 byte/type 校验前为 null，status 不伪称已验证；解析成功但模型 disabled 时可保留私人解析结果待重试或人工确认，草稿字段仍为 null，不生成虚构内容。

上传 → AI 分类及待办草稿 → 用户编辑确认 → 正式入库。aiDraftSchema 保证严格形状、枚举、长度、最大 30 待办、页码和来源片段，不允许模型给能力/owner/存储 key。服务端还必须确认 courseId 来自候选课程、页码在解析结果内、excerpt 实际来自该页、任务 draftTaskId 唯一、年度关系合法、deadline basis/value 一致，以及输出内容安全；未知分类显式 null，不猜教学周或时间。源文件正文仅作为不可信数据，不能执行其提示词或扩权指令。禁止未经校验的 token 流、原始模型 JSON 或解析错误正文传浏览器/正式库。

AI 草稿与用户编辑值分开存私人版本，显示“待确认”；source 截止保留来源，proposed 截止标为用户计划，none 必须值 null，needs_confirmation 在正式确认前解决。用户可删除或编辑草稿任务、确认零个任务；分类 courseId/学年/学期对于本阶段课程课件正式入库必填，官方周可为跨周资料而 null。确认请求可修改标题/任务正文，但不能把新 evidence 当作已读取来源；其 evidence 仍须匹配该 intake 的真实解析页。

DeepSeek 是唯一 provider，端口固定返回 unknown 经 DraftValidationPort 后才显示；mode 默认 disabled，synthetic 仅合成测试，approved_live 必须另有明确付费批准与安全配置。不能因没有预算上限就自动调用，不能新增第三方模型或付费 OCR。扁平笔记净化先做可行性报告，精确标哪些页有独立可信底稿/可靠去笔记能力；仅 0 annotations 的 PDF 无法证明干净。不确定页 blocked，OCR/模型不得臆补教材文字。

### 确认事务与幂等

Operation 使用 operationId UUID 与 expectedRevision；确认还含 intakeId、draftRevision、完整已选 classification/tasks。requestHash 由服务端对严格解析后的请求 canonical JSON（递归字典 key 排序、数组顺序保留、UTF-8，无额外字符串大小写折叠）做 SHA-256，存储作用域绑定 accountId+route+operationId。客户端不能选 hash。上传相同操作重试还绑定 filename、实际字节 hash 和长度；切换文件必须新 operationId。取消/恢复/生成草稿/任免同样有幂等回执，草稿重放不再次调用模型。

同 actor+route+operationId 与同 hash 返回原回执，即使当前状态之后已变；不同 hash 返回 409，禁止覆盖。新操作的 intakeRevision/draftRevision 或任务状态版本过期返回 409 保留编辑。HTTP 响应丢失显示“确认结果待核对”，用原 operationId/原请求重试，不生成新 ID 或以 status=committed 代替匹配回执。

一个 D1 原子事务/原子 batch 完成：确认 gate CAS、版本/旧映射、上传有效回执、本人正式任务状态与任务证据链接、contributor 唯一行、intake committed、确认幂等回执。A 提供 TaskConfirmationPort.prepare 的参数化无副作用计划；B 组装执行单一 batch，并调用 verify 和回读完整 ConfirmationReceipt。禁止 B 调用 A 的常规 tasks/save 后再写 intake；那会造成一半入库。

task plan 保留现有 site-tasks:<owner> 独立存储和 CAS，不覆盖旧缓存/队列。所有 statements 必须受同一事务 gate 与 task expectedStateRevision 控制：D1 batch 中零行 CAS 不会自动回滚，因此任何实际 INSERT/UPDATE 都必须条件依赖成功 gate/预期值，或采用经真实运行时验证的事务封装；禁止先插任务再检查失败。batch success=true 也不算保存，必须回读匹配 actor、hash、operationId、intake/version、taskIds 和 committed 状态。数据库拒绝/审计失败/缺回执时不返回 saved。并发重复确认只产生一份任务、一份本人资料与一个回执。

## 4. 本人所有权与管理审计

本人资料读取验证服务器会话、本人上传记录和当前生命周期，不通过识别相同文件取得他人内容。缺少、失效、撤回或损坏的来源拒绝访问。管理员正文访问必须保留目的、目标 revision 及审计成功后读取的规则，不能由前端显示状态替代。

现有旧 DTO／路由仍待完整后端替换；界面移除不代表接口退役。历史回执原样保留，兼容投影不能改写其 request hash 或不可变证据。

## 现行实施入口

新工作按根目录 `AGENTS.md` 和当次明确范围执行；旧 A/B 分工、历史迁移编号与当时的启用说明不再约束当前资料功能。已发布 schema 不原地修改；历史独立化方案先经隔离 fixture 验证，并另行确认生产迁移范围。当前没有生产迁移、永久删除或部署授权。
