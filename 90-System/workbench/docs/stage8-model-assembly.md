<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage8：请求费用证明与禁网模型编排

基线 `ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a`，独立分支 `codex/stage8-model-assembly`。本增量只新增两个服务器模块及其定向测试，不改当前已通过 CI 的实时入口、预算、账本、共享契约、SQL、配置或锁文件。生产 reviewer registry 为空，默认执行器无网络 transport；synthetic 事实、枚举、JSON 副本、环境字段和密钥不能启用真实执行。没有真实模型、OCR、Files、凭据、资料外发或生产操作。

`cloud/model-request-proof.ts` 定义完整托管输入硬界或完整编码上界两种 typed 证据，以及人民币峰值价格、包含思考的输出上限、最小收费、固定费用、扣费取整 quantum 和费用范围。报价使用整数上取整且保留完整输入容量；不以字节上限、图片 1024 token、实际少量输出或旧价格快照替代完整证明。当前仅 `createSyntheticModelProofAuthority` 可提供明确标记的测试事实；`createReviewedModelProofAuthority` 必须取得独立 review root，本批没有注册这种 root 或伪造供应商/账号事实。

模板由服务器 authority 注册。`prepareModelRequest` 冻结精确 serialized request body，绑定模板及 body hash、实际来源 hash/原件 hash、可信 actor 权限版本、purpose、operation、固定 attempt、真实 intake 或 learning resource 与显式输出上限。Files、工具、历史和额外请求字段拒绝。报价和有限许可由私有注册表绑定同一请求，不能 JSON 复制，许可在最终预算 CAS 前只消费一次。内部 request/authority/evidence/resource 均冻结，模板 Map 不暴露；原始 actor 对象保留给可信身份端口，字段变化会拒绝。

`cloud/model-execution.ts` 提供 `createModelExecutor`（只认 reviewed）与明确命名的 `createSyntheticModelExecutor`。执行顺序为当前身份/来源复核、operation→固定 attempt 的持久 CAS、共同预算预约、现有 ledger.begin、发送前复核与有限许可、持久 dispatch intent、现有 guard 的 beforeSend/预算 CAS、末端复核、显式注入 transport、同一期限的有界严格原始响应、实际 usage/结算端口、持久 capture/result、同一结果结算及回执。观察到的输入/输出不得超过报价证明与输出上限；未验证结果不返回。

`ModelExecutionStore` 复用 `BudgetStateStore.read/compareAndSwap` 原语。key 为 `execution.<account UUID>.<operation UUID>`；主线可通过既有 `workbench_snapshot` 适配，不需要本路新增 migration。记录固定请求/actor/attempt、单调阶段、预算 start/result 和有界私有 capture/结果。它补充现有账本缺少的 operation 去重、capture 与结算恢复，不能创造额度；原 `material_model_calls` strict schema 不塞额外正文。所有模型共用同一 monetary policy/hash/store：日 ¥10、累计 ¥100、验收 ¥20 包含累计；测试每次预约 ¥1 是合成账务单位，不能当真实报价。

claimed/reserved/dispatch_intent 或丢失预算 dispatch 回执均不重发、不退款。capture 持久成功后只补同一 ledger/预算结算，保留原结果时间/hash；已结算 unknown 保守占额、重放停止，不改成 reported 或零费。complete 重放重新核对私有 raw response 和结果 hash/validator，不调用 transport。失败捕获或结算可用性不足时，预约仍保留。发送前崩溃的未完成 operation 本批选择安全停止，需要协调器以后设计可信核对/退休流程；不凭 sent=false 退款。

OCR 是独立 purpose，仅接有界 PNG/JPEG 字节，不挂到 text-only classify。只有已验证并持久登记的 OCR receipt 能在执行模块的私有注册表生成源能力；绑定 realm、原图 hash、实际 returned text 和原始 response capture hash。后续 draft 必须使用该实际正文；克隆 receipt/token、修改正文、替换原件或跨 realm 拒绝。两个模块在运行时互调只读 OCR resolver，没有初始化时执行，避免公开任意正文的 mint。合成回调的文字仅证明链路工程，绝不称真实 OCR。

主线唯一集成负责人需要提供：独立 reviewed evidence loader、已授权原生 actor/source/operation/lifecycle 的 revalidate、准确 purpose 的业务 validator、同一真实预算政策/store、intake/learning ledger 和持久 execution store、request/capture/usage 绑定的账号结算 verifier，以及明确许可后的 transport。生产 proof、来源签署和真实账本认证未就绪前保持拒绝；原 `approved_live` 不解禁。实际 source checkpoint、子进程退出码、dirty 状态、源码/锁/依赖 hash 与原始日志见本目录后续 evidence 归档。

定向验证使用实际一次性 SQLite 与 Miniflare D1、现有 `FiniteBudgetGuard/D1BudgetStateStore/D1DraftAttemptLedger`，覆盖并发一次发送、同操作重放、真实 learning resource 共池、reserve/begin/dispatch/capture/finish/settle/complete 的丢回执或失败、unknown、迟到身份/来源/许可失效、歧义响应、存储结果损坏和 OCR 来源链。完整构建、浏览器、生产和真实模型验收不属于本增量；不重跑已有候选完整 CI。

正式源码冻结 **`02c98e66bacfebbc58a6e899c79414814bdeeca4`**，执行前后均 clean 且源码/配置/锁/实际依赖/native hash 稳定；定向 **12/12 TAP**、非增量 TypeScript、定向 lint/format 的独立实际 child 均 status0、signal=null，0fail/skip/cancel。证据索引：[manifest.json](evidence/stage8-model-assembly/manifest.json)。两个工作树支持运行及首轮类型检查 exit2 原日志保留，不作为最终验收；独立静态审查两项阻断与修复另存。当前没有重跑完整 CI/build/browser，也没有正式供应商费用或质量结论。最终交付提交仅追加此证据与说明，运行代码沿用该固定源码。
