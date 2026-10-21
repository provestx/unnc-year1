<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 私有学习模块 · 独占与公共接口检查点

独立分支 `codex/private-learning-v1`。已核对指定基线 `7c07584ea07ef8df1668df4d770363a256f33384`；远端推进至 `73ce1ac6d76d38194d2ed1fe6a442abc52e4f5f7` 仅改变九份证据/交接文档，无运行代码变化，选择后者为起点。

只新增 `lib/learning/**`、`cloud/learning/**`、`tests/stage3-learning*.mjs` 与本说明。`cloud/learning/schema-proposal.sql` 是未注册 SQL 提案，不改迁移清单或实际库。账号(PR13)、课件(PR12)、公共契约、顶层入口、预算与全局依赖均由原负责人持有。

协调线程 `01a12fd6-bfb0-76a7-bb96-4a396b7860dc` 所需接口：

- 请求装配保留同一个可信 `AccessIdentityPort` principal 对象；新学习路由逐一校验 CSRF/origin/实际 body 上限。`own:learning:read/write/grade` 能力/路由枚举由协调统一新增。本模块对所有真正已注册 UUID 开放本人服务，不把角色/显示名当授权，不桥接旧 admin 范围。
- 必需 `LearningCommitGuard.checks(principal, verifiedSource|null)`：生成只能来自服务器的参数化 SQL assertions，在学习 CAS 同一个 D1 batch 内检查准确签名会话仍活跃、账号仍可用、grantRevision 未变、该 UUID 的确切材料资格/题源证据仍有效。每个 check 必须返回单个 scalar `1`；false/null/空结果会使事务失败。取消、归档、崩溃恢复传入 null，只要求身份检查，因此题源撤回不妨碍停止任务或归档。当前 IdentityPort 不暴露 token hash/原子 fence，MaterialPort 也不提供同批 SQL，因此不能提供生产默认实现。缺少 guard 拒绝写入。
- 复用 `MaterialPort.eligibility/initialQuestions`，需要正常配置其问题证据验证器。HTTP 只能给 stable version/set/revision/question IDs；不能提交题干/来源/评分/owner。
- 必需统一 `LearningModelBudgetPort.reserve/authorizeSend/settle` 支持 `resource.kind=learning_session`，共享现有平台池与日¥10/累计¥100/验收¥20政策。`authorizeSend(reservationId, request)` 在发送点检查实际发送日（含跨午夜）、策略/价格版本与有效期限；此前预留不能永久批准发送。不会伪造 intake 行绕开 FK，不增加个人钱包或计价。阶段/上下文/输出上限与外发授权由可信装配提供。
- 批改结构化验证端口 `LearningGradeValidatorPort`，服务仍独立复验 strict schema、exact answer IDs 与题源；必须提供该材料支持的评分上下文/语义验证，初始题 DTO 本身没有课程正文或 rubric。新增 adapter 默认 disabled，synthetic transport 才可显式注入。旧 grader.gradeItem 不复用。
- 管理员正文 BodyTarget 和目的审计由协调扩展既有 AdminAuditPort。本模块不提供跨 UUID 读写/admin bypass；legacy 数据不复制。

开发期间远端再次推进至 `2fbc05da2b7a6b49b617ab8246e44d889a1e95e6`，仅在既有基础验证文档追加两行，不改代码。此分支保持已选择的 `73ce1ac` 起点，无需引入他路代码。

## 实际实现与恢复规则

`PrivateLearningService` 接收服务器已经认证的同一 principal 对象。open/saveAnswer/readSession/readHistory/readMastery 都以本人 UUID 分区，首次记录为空，不读取旧 admin/personal snapshot。所有客户端请求为 strict schema，禁止 owner、用户名、role、题干、题源及评分注入。管理员在此服务中同样只能读写自己；管理他人正文仍由目的审计另行集成。

每次写入把 session CAS、掌握投影 CAS、授权检查和不可变 operation receipt/evidence 放在同一个 D1 batch。saved 返回前回读 session、掌握投影与回执。相同 operationId/hash 重放返回原回执；同 operationId 改内容拒绝。回执 revision 是原提交版本，读取当前状态另用 readSession，不把旧回执当最新状态。丢响应、后续版本前推和投影竞争可通过持久证据恢复。SQL 提案对操作证据设不可变触发器；证据含私人答案，应按私人数据保护，长期保留/容量/永久清理策略需协调审查，物理清理未实现。

批改经过 queued → running 唯一 CAS claim → validated 结果落库 → complete+掌握投影。同任务双击或两个进程只能一个取得发送权。模型结果先持久化；掌握 CAS 冲突后 `applyValidatedGrade`/`executeGrade` 复用存量结果，不重发模型。发送前在预算预留的两侧重验可信身份、当前题源和准确 running job/attempt；取消、编辑、归档、版本变化和晚返回均阻止评分/掌握写入。

`createLearningModel()` 默认 disabled；只有显式 synthetic 装配可启用，approved_live/凭据均不能自动启用。transport 只收到纳入请求 hash 的 source/question/answer 最小 DTO，无用户名、角色、凭据或历史评分。预算阶段与上限来自服务器 options，无硬编码价格或个人钱包。外发还需单独授权；预算批准本身不能代替许可。reported/not_sent/unknown 结算全交平台端口，缺费用/结算失败保留 unknown，不凭 token 数自行退款。输出先做长度/结构/枚举、exact answer/question IDs、题源和确定性危险文本校验，再交平台 validator 并重新严格复验；外部 validator/transport 收到独立上下文，不能篡改后续来源判断。这不能代替真实材料支持的语义批改或完整注入防御，页面须按 escaped text 渲染。

不明发送或 running 取消后保留 possibly_sent；该 session 新批改保守拒绝，不能以取消推断免收费。明确 not_sent 的取消在平台预算可释放预留，但此模块尚无可信账务核对后解除 session 栅栏的入口，需后续协调实现对账。running 崩溃可显式 recoverGrade 标 unknown，绝不自动重发/归零。归档保留答案与掌握记录，30 天内本人可恢复，过期拒绝恢复；永久删除关闭。

## 内部调用示例

```ts
const learning = new PrivateLearningService({
  identity, // 同一个 createIdentityPort 实例，提供真实 revalidate
  materials, // 已配置来源证据验证器的现有 MaterialPort
  repository: new D1LearningRepository(db),
  commitGuard: reviewedLearningGuard, // 无生产默认值；不能用 SELECT 1 替代授权
  // model 省略：只保存学习；批改默认禁用
});
const principal = await identity.resolve(request);
// 路由层先完成准确 route/origin/CSRF/body-limit 检查；未知/非 UUID 拒绝。
const opened = await learning.open(principal!, {
  operationId: crypto.randomUUID(),
  source: { materialVersionId, setId, setRevision, questionIds: [questionId] },
});
const saved = await learning.saveAnswer(principal!, {
  operationId: crypto.randomUUID(), sessionId: opened.sessionId,
  expectedRevision: opened.revision, questionId, answer: "本人原始作答",
});
const session = await learning.readSession(principal!, saved.sessionId);
```

批改的浏览器请求只调用 requestGrade(principal, {operationId,sessionId,expectedRevision})。可信 worker 调用 executeGrade(principal,sessionId,operationId)，其 actor 必须仍能在当前身份端口重验；不得持久化或从队列 JSON 重建 principal 授权。若 worker 无法获得该可信上下文，保持 queued/unknown，由协调设计重新认证装配。applyValidatedGrade 同样只读取已存校验结果，不接受外部评分 DTO。

## 验证边界

实际 Node 定向联合集合目前 145/145：仓储 19、服务 38、模型 88（模型数量包含子用例），无 skip。仓储/服务使用真实 node:sqlite 文件数据库与真实 SQL；服务身份使用真实 createIdentityPort/tokenHash 及合成 auth/account 行。D1 API shim 只是本地 SQLite 执行适配，材料、同事务 guard、预算、语义 validator 和 transport 均为合成端口，不能称作生产联合验收。发送许可拒绝/合成跨午夜/等待期间取消只验证端口控制流，不代表实际平台金额政策已接入。额外 Miniflare 探针停在启动阶段，未执行 schema/commit/assertions，不计为 D1 runtime 通过。证据会绑定最终测试的源 commit。

最终源 commit `d485f8fd7c3ad1e954d29a3abfcaee2dc646f302` 的干净工作树重新执行上述集合，145/145、tsc noEmit、定向 ESLint、Prettier 均 exit 0；测试前后工作树干净。精确依赖锁在隔离 /tmp 安装（npm ci --ignore-scripts），无依赖/全局配置改动。[命令、日志与源文件 SHA-256 证据](evidence/stage3-private-learning.json) 绑定该源 commit；后续证据文档 commit 不改源码/测试。未运行全库、build 或浏览器集合。

未测/未接：公共学习 DTO/能力/路由和 CSRF、浏览器 UI、生产 D1 真实会话/资格 SQL guard、统一预算的学习资源与可信计价结算桥、真实材料上下文/语义批改、外发同意与 live transport、旧主人映射与管理员 BodyTarget。无生产数据/权限写入、真实模型请求、迁移执行、部署、main 合并或新付费资源。此模块不代表线上所有注册用户已经启用。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
