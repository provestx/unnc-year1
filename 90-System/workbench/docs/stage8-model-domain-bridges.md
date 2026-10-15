<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage8：上传草稿与私人学习的模型桥接

本增量在 `3e9cab448970c93c656a03dab084e959dfd3f9b5` 上继续，独立分支 `codex/stage8-model-assembly`。新增 `cloud/model-domain-bridges.ts` 和定向测试，最小扩展本路 executor/proof 模块的实例认证、取消信号、预算阶段及原领域 hash 翻译；既有 intake/learning/预算/schema/入口不改。根协调器负责生产装配。

`createModelDomainBridges(options)` 仅接受私有 registry 认证的 reviewed authority；根为空时 `MODEL_DISABLED`，不创建 live 端口。`createSyntheticModelDomainBridges` 是明确命名的离线入口。每个工厂内部构造唯一的真实 executor，冻结端口 pair 与配置；`assertModelDomainPorts(pair, 'reviewed')` 同时认证 pair、原 draftProvider、原 learningModel 和同一 executor 对象，拒绝 synthetic、JSON clone、混配及自报 mode。生产 pair 需要已注入 transport 与 settlement verifier，仍不提供默认网络或解禁旧 approved_live。

`modelDomainPortsBinding(pair)` 由私有 authority/executor/pair 注册表派生 digest：真实 realm、evidence digest 与模板 hash、模板选择、输出/字节/permit 约束、executor timeout/stage/已注入 transport/settlement 标记。随机 executorInstanceId 单独返回；digest 不含随机 ID，允许独立 AssemblyRoot 绑定确定蓝图，pair registry 继续固定实际单一实例。该摘要不是审批，根还须独立检查源码与依赖、实际证据和回调实现，不信任普通调用者自报 metadata。

上传端口完整校验并序列化 intakeId、operationId、document、全部来源页/unit/text、全部课程及 aliases 的 source/value；绑定原 actor 全字段 hash、实际原件 hash、server attempt 与注册模板。resolveIntake 必须从已授权的持久服务端 job/owner 取得真实 principal、稳定 attempt/operation/原件 hash；不能仅凭客户端用户名或随机 UUID 授权。取消 signal 不进入 wire JSON，但保留在每次复核与实际 transport signal。返回前使用现 `draftValidator` 严格 schema、课程/来源/日期与内容安全校验。

学习端口校验现 learningModelHash 与 source fingerprint，完整序列化 source、selection、questions、qualification revision 和 answers 的 answerId/questionId/text/savedAt/grade；原业务 hash 没有涵盖的元数据仍纳入完整新请求 hash。持久 execution CAS、quote/permit/capture 使用完整新 hash；私有、冻结的 domainBinding 将真实旧业务 requestHash/sourceFingerprint 翻译为 `PlatformBudgetAttemptStart.payloadHash/sourceFingerprint`，保持现 running job 原子检查含义。仍用真实 learning_session resource，绝不伪造 intake。

每次 executor 复核都会调用根 revalidatePrepared，并再次执行原 learning authorizeExecution 与 egress。现 strictGradeValidator 在平台语义 validator 前后使用，返回仅 ValidatedGrade；native job/owner/source/grant 的判断仍须根原生端口完成。外部 egress、语义 validator 和 `modelDomainRequestContext(pair, prepared)` 获独立数据副本；原 authentic actor 保留给身份端口，其变化会拒绝，不允许回调改写私有来源或实际 body。

根 D1 ledger 可在 revalidatePrepared 回调中调用 `modelDomainRequestContext`，只认该认证 pair 创建的 prepared；取原 actor/source/job hash 与当前业务上下文，再用现身份检查生成原子 SQL。ledger 的 start/result 仍严格 PlatformBudgetAttemptStart/Result：实际预留正安全整数、不固定 ¥1，完整新 body/hash/bytes/output 另外由 request proof/execution store 和独立 AssemblyRoot 绑定。不把旧 synthetic bridge 的 contextCharacters×4 当成当前 serialized request 费用界。

图片 draft 要求实际私有 OCR receipt 的能力：realm、原图 hash、实际 returned text、capture hash 一致；来源页须为该正文，capture hash 加入完整域 body。只有 synthetic 回调返回的合成 OCR 文字用于本地工程测试，不称真实 OCR、模型费用或质量验收。没有私有 receipt、替换预设正文或 token clone 均拒绝。

定向测试覆盖实际 SQLite 与 Miniflare D1 的合法完整 draft/grade、同一预算与 executor、dispatch/settlement 丢回执和跨实例重放、输入 metadata 改写、伪造 pair/mode、取消及迟到 job 失效、严格输出拒绝、回调 mutation 和实际 OCR receipt 链。学习观察 ledger 目前为测试 SQL-backed port；根下一增量接入真实 server D1 port，测试不据此宣称旧私有 synthetic ledger 已变成生产适配。

正式源码冻结 **`93dc40bd9fa77c0d60d18c39a557fd9aec5c339f`**：新领域12项及受影响原executor12项合计 **24/24 TAP**，0fail/skip/cancel；非增量type、定向lint/format各实际独立child0/signal=null。前后clean，源码/配置/锁/实际依赖与native hash稳定。证据见[manifest.json](evidence/stage8-model-domain-bridges/manifest.json)。工作树支持日志和首轮type2完整保留，不作为正式通过数；第二轮独立agent审查因thread limit未启动，不冒称已审。未执行新完整CI/build/browser/生产/付费/权限审计。
