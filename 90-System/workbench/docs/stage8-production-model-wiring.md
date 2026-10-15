<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 8：模型生产装配接缝

代码新增受审加载与装配接口，实际根、模型 transport 和结算读端仍未配置，付费调用为零。这里的 CNY 合成测试数值只验证边界代码，不是用户账户的实际报价或一次真实调用批准。

`loadReviewedModelEvidenceRoot` 接受显式服务端独立读根、确切 sourceRevision、审批 ID 和实际模板。根记录 `unnc-reviewed-model-evidence-v1` 必须绑定完整 evidence hash、每个模板的实际字节 hash，以及完整可计费输入上界和账户结算规则的两份独立证据。缺根、错来源、错模板、错 hash、缺证据或过期均拒绝。完整 encoder 另以 evidence hash 绑定服务端代码端口；JSON 不携带函数，不从环境或请求发现 encoder。

根成功加载才生成 WeakMap 登记的 opaque root，再由 `createReviewedModelProofAuthority` 生成 authority。它的配置 digest包含根审批 hash、来源 SHA、模型/价格/输入/结算证据和模板。执行器在原生身份与来源复核前重新读取根与两份证据，在实际发送前、结果读取及回放时继续检查。撤回或漂移不能复用旧的发送许可。

`createModelDomainBridges` 生成准确匹配的 draftProvider、learningModel 和单一 executor，模板、实际序列化内容、原生 actor、source、operation/attempt 及输出限额全部进入请求 proof。学习 job 原有 `learningModelHash` 和 source fingerprint 保留为领域绑定，实际 wire body 使用独立的新 hash；两者均被 proof 约束。客户端自报 mode、端口克隆或混用其他 executor 均拒绝。

`reviewedModelExecutorResourcesBinding` 额外核验 executor 的持久 store、预算 guard 和两本 ledger 均对应同一个实际 D1 handle。guard 必须是已有 CNY 平台预算政策，使用单一 `stage2-budget:platform-ai-budget` key；独立预算 digest 同时绑定货币政策 hash 和允许的资源范围。原预算上限继续为北京日 ¥10、累计 ¥100、验收 ¥20，验收是累计限额的子集。

生产 review 的 `modelDispatch` 仅接受 `disabled` 或带 `bindingDigest`、`budgetDigest`、`evidenceDigest` 的受审对象。启用对象须由独立 assembly 根的 `modelExecution` 记录确认；端口 pair 必须确实来自 reviewed loader，且 sourceRevision 与装配一致。`bindReviewedProductionModelPorts` 在模块构造前绑定唯一准确 pair。`createStage2Modules` 给真实 provider wrapper 和 PrivateLearningService 建立私有 witness；runtime 同时核验 assembly authority、准确 pair 和真实模块 witness。普通 `approved_live` 标志不再单独构成资格。

新 `learning/model-ledger.ts` 复用 `private_learning_model_calls`，不修改 SQL 或旧合成 bridge。服务端身份 SELECT、原生学习 job、owner、attempt/operation、原业务 hash 和 source fingerprint 在 begin/beforeSend 同一 D1 batch 中拒绝不匹配。结算按原 start 和结果 hash 做 CAS，响应丢失回读，unknown 保留预留且不能作为免费重试。finish 不要求用户仍有发送资格，以便保守记录已发生但迟到的费用观察；结果身份和原账本不能更换。

有限功能测试使用明确标注的合成审查根、临时 SQLite/Miniflare D1 和无外部发送的端口。它们验证加载、克隆拒绝、完整 body、同 D1 绑定、独立 blueprint 以及关闭时的装配；不替代被阻止的权限审计、实际平台资源核查或账户计费证明。首次真实验收仍需要绑定具体版本、来源、输入、调用数量、无重试策略和硬金额上限的操作包，另按会话的真实付费调用授权边界处理。
