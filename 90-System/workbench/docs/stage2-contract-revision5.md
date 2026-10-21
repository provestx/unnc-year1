<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 开发候选 · 契约兼容修订 5

后续开发进度见[本批联合验收](stage4-development-integration-validation.md)及[兼容修订6](stage2-contract-revision6.md)；本页保留原SHA、计数和当时边界作为历史证据。

运行时代码 `0d186668ed8589a24e370c43e1114bd0a2aa1882`，开发检查点 `2359faf586522262db3b01ebd74f10acb2aaa6e6` 只改旧测试夹具。`CONTRACT_VERSION=unnc-stage2-v1` 不变，`CONTRACT_REVISION=5`；产品 1.0，未发布。既有 PDF/多格式 intake、任务原子确认、管理目标与正文审计继续使用原接口；本修订增添本人材料和私人学习。固定测试与限制见[联合报告](stage3-development-integration-validation.md)。

## 新公共路由和能力

路径前缀均为 `/api/local/v2`；精确 method/path 白名单，未知路由拒绝。普通注册 UUID 的本人能力增加 `own:learning:read/write/grade`，角色任免及 business 正文审计不由学习能力授予。

| method/path | 能力/范围 | 严格输入与响应 |
| --- | --- | --- |
| GET `/materials/mine` | authenticated/self | 禁止 query；返回 `{contractVersion,materials}`，至多 50 条本人已提交未撤销的去重版本，严格 `{materialVersionId,filename,committedAt,contributor}`。无原件正文/存储键 |
| GET `/materials/preview?materialVersionId=<UUID>` | authenticated/exact-version | 返回 `{contractVersion,materialVersionId,personalOriginal}`；私有原件描述只来自本人已验证的版本收据；不得替其他上传者选原件 |
| GET `/learning/session?sessionId=<UUID>` | own:learning:read/self | 返回 `{contractVersion,session}`，含本人 source/answers/job 等严格领域 DTO |
| GET `/learning/history?limit=<1..100>` | own:learning:read/self | limit 可省略；返回 `{contractVersion,history}`，仅本人的持久会话 |
| POST `/learning/mastery` | own:learning:read/self | `{contractVersion,source}`；返回 `{contractVersion,mastery}`，日期为有效 `YYYY-MM-DD`，绑定本人及同一有序题源 |
| POST `/learning/open` | own:learning:write/self | `{contractVersion,operationId,source}`，source 为版本/题组 ID、revision、有序 questionIds |
| POST `/learning/answer` | own:learning:write/self | `{contractVersion,operationId,sessionId,expectedRevision,questionId,answer}` |
| POST `/learning/cancel`、`/archive`、`/restore` | own:learning:write/self | `{contractVersion,operationId,sessionId,expectedRevision}`；取消批改、本人学习归档、期限内恢复 |
| POST `/learning/grade` | own:learning:grade/self | 同上；同一 HTTP 请求中持有原可信 principal 执行，随后客户端读取当前会话 |

学习变更统一返回 `{contractVersion,receipt}`，receipt 为 `{status:'saved',operationId,requestHash,sessionId,revision}`。router 仅剥离 wire `contractVersion`，内部按严格领域 schema 计算 canonical requestHash。身份仅服务器注入，输入 owner/角色/capability、未知字段或重复 query 拒绝。所有新响应使用 private/no-store、Vary Cookie；POST 保留同源、CSRF 及 64 KiB 正文门禁。新增安全码 `SOURCE_UNAVAILABLE` 403、`GRADE_UNCERTAIN` 409；错误不输出正文或内部异常。INVALID_INPUT 统一 422。

相同 owner/route/operation/hash 从不可变持久证据重放；改内容同 op 为 409。回执不附答案，也不宣称稍后的批改仍停留在 queued revision，客户端以本人当前 readback 为准。保存不明保留原 op/内容，禁用新编辑直至原请求恢复；账号/CSRF/材料/模型模式变化废弃旧异步响应范围。

## 服务端接缝

`AccessIdentityPort.transactionChecks(principal)` 仅接受其 WeakMap 中原对象，返回准确会话 token hash、用户状态/期限及 grantRevision 的同批 SQL 条件。原生注册 UUID 可作 owner，旧 admin 无 UUID 的可信映射仍待统一设计；不从登录名或显示名推断 owner。

`createD1LearningCommitGuard(db,identity)` 在一次 snapshot 中验证可靠题源，再将该 snapshot 的课程、版本、本人 receipt/original、题组与 proof 身份/payload/revision/state 放入同批 EXISTS。任何变化使整个状态/掌握/回执事务回滚。`createD1QuestionEvidenceVerifier` 从唯一持久 proof 验证确切版本/manifest/set 修订；缺表、异常、多义或撤销默认拒绝。模型输出经 schema/安全/来源 validator 后才能写入。

`createStage2Modules(...,{learning:{model}})` 显式装配 D1 repository、guard、同一个 MaterialService 与模型。未提供 learning 不注册其公共适配；未提供模型则学习保存可用、批改 disabled。`Stage2Package.learningModelMode` 使运行时对模拟学习与模拟 intake 同样强制隔离 loopback；无环境密钥发现或默认真实模型。

名称策略由 `createStage2Runtime(...,{namePolicy})` 绑定相同服务器 DB 对象，账户登录返回/注册与 grants/profile 共用策略；策略不得改 UUID/规范登录/权限。5–15 ASCII 和大小写不敏感唯一性不变；特殊显示只绑定明确稳定 UUID。生产主体和旧 admin Secret alias 尚未执行。

## 统一预算与迁移提案

`FiniteBudgetGuard.approveResourceRequest` 与 `wrapResourceLedger` 接收 `learning_session` 资源、owner UUID、operation/attempt、payloadHash、sourceFingerprint；旧 `approveRequest/wrapLedger` intake 形状兼容。不能混合 intake/resource 字段，不能借另一种资源重放批准。资源范围不参与货币 policyHash，不能产生新人民币池。

`createSyntheticLearningBudget` 只在显式隔离账户模式/启用 stage2/loopback 构造，调用审计写 `private_learning_model_calls`，不存答案正文。模拟固定每次 costMicros=1,000,000、到期 `2030-01-01T00:00:00.000Z`；技术调用/长度上限不能代替真实价格。day10/lifetime100/acceptance20 共用原全局池，dispatch/unknown/跨午夜及禁止退款语义延续。真实报价目录为空、live 执行器未注册，统一真实出站关闭。

共享提案 `cloud/migrations/stage3-drafts/0009-private-learning.sql` SHA256 `71be3a308dae3d55fa571ce62abb8153f409152ff0e4e877b69802cdd6165caf`：

| 表/约束 | 职责 |
| --- | --- |
| private_learning_sessions | UUID 本人会话、revision、归档状态、严格 payload |
| private_learning_mastery | 本人来源 key 的掌握投影，关联本人会话 |
| private_learning_operations + 3 immutable triggers | route/op/hash 的私人回执和历史提交证据，拒绝 replace/update/delete |
| material_question_proofs | 确切版本/manifest/set 的可信证明，verified/revoked；无 HTTP 写 API |
| private_learning_model_calls | 学习资源模型 attempt/binding/result 审计，关联本人会话 |

原生私人 owner 引用 auth_users；资料题 proof 可在正式版本确认前准备。`scripts/stage3-schema-plan.mjs` 只导出只读 CREATE 提案，无生产 apply CLI 或资源发现。旧注册迁移/schema不改，0006–0008 清单不扩展成已获上线许可。生产部署、真实 owner/名字计划、真实净化/证明、材料撤回/回收站、永久清理和 live 仍待各自验收。

共享契约、公共入口、SQL 提案、预算/出站与 D1 装配归唯一集成负责人。模块实现者只在自有学习、账号名称或材料展示文件修改；跨路由和迁移需求先给精确端口/事务约束，由集成负责人统一接入。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
