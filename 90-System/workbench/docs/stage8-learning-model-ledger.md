<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage8：原表学习模型调用账本

从已冻结领域交付 `c2895caced1ec0ad8fb2d5a548f3d653cf2e8d3a` 继续，仅新增 `cloud/learning/model-ledger.ts`、测试和本文/自有证据。原 `budget-bridge.ts`、共享 schema、migration、入口与既有断言不改；根已独占后续 core/domain/生产 review loader 的集成，本路不追写。

`createReviewedLearningModelLedger({database, transactionChecks(start)})` 返回严格 `PlatformBudgetLedger`。复用既有 `private_learning_model_calls`，canonical payload 为 version2/start/result/resultHash。预留是任意正安全整数，不固定 1000000；每笔金额许可仍只由共同 `FiniteBudgetGuard` 发出。ledger 不报价、不创建人民币池、不给网络/actor/生产审批。

transactionChecks 是必须的服务器原生身份端口，返回参数化只读 SELECT 的数组，至少一项真实表查询绑定 start.ownerId；其余版本/维护等检查可不带 owner，但都进入同一 D1 batch。根必须从 `modelDomainRequestContext(pair, prepared)` 的真实 actor 取得 `identity.transactionChecks(actor)`，不能从客户端 owner 字段 mint。SELECT 被包为 scalar assertion，结果不等于1时故意触发 JSON SQL 错误，使整个 batch 原子回滚；不能提交写入后再看 SELECT 返回0。拒绝多语句、注释、变更 SQL、非有限绑定，且没有默认生产身份检查。这是本地工程约束，不替代独立生产权限审计。

begin 的 INSERT SELECT 与检查同 batch：owner/session active、job running、attempt/operation/原业务 requestHash/sourceFingerprint 都准确匹配。已存在相同 v2 pending start 可以只读核对并恢复丢失插入回执；complete/unknown、其他 owner/start 或旧 v1 行拒绝，不自动升级/覆盖。beforeSend 同 batch 重核上述身份/job，并核对 exact pending payload；下一步发送许可仍是现 guard 的独立预算 CAS，ledger 的读取成功不能代替它。

finish 严格检查 DeepSeek/model、数值总量、reasoning/cache范围、时间/duration、outcome/code/billing、原 start 和行归属；按 exact pending payload CAS 更新并核对 resultHash。两个 writer 只能保留一个结果，同 hash 重放恢复失去的 finish 回执。unknown 终态不能改为 reported/not_sent；观察写入失败时预算预约保留。finish 不要求当前 grant/job 仍有效，以便撤权或取消后仍能保守记录已可能发送的费用；这不返回 grade、不写掌握或授权继续发送。

`assertLearningModelLedgerDatabase(ledger, database)` 通过私有 WeakMap 验证真实 factory 实例和同一 D1 handle，拒绝 clone/wrong database；仅是装配绑定检查，不是身份/生产授权。根负责把两种账本、execution store 与 guard store 绑定到同一实际 D1/平台政策，并在独立 AssemblyRoot 中认证 reviewed pair 的完整模型证据。

测试使用一次性实际 SQLite、Miniflare D1、合成 auth/grant/job 行及无网络模型回调。覆盖任意预留、原子 grant/source/job 失效、owner-bound/multi-check拒绝、lost begin/finish、两个 CAS writer、unknown、不覆盖v1/其他owner及完整冻结领域→实际账本→严格 grade→单次收费重放。真实账号、凭据、平台资源、模型费用/质量、生产恢复与被阻断的权限审计均未操作或验收。

正式业务源码 **`3a7981ac33470288d829fa8d3569116be5fff0d3`**：实际 **11/11 TAP**，0fail/skip/cancel；非增量type、定向lint各独立child0/signal=null，前后clean且源码/配置/锁/实际依赖/native hash稳定。该源码format exit1的原日志保留。最终源码 **`ab13854c1af1387737ff7262be6572f6fd771d4e`** 仅修测试调用链空白，format独立child0；ledger实现与业务源码逐字节一致，实际Wrangler scoped esbuild规范化前后测试JS同hash，全部断言保留，仅重跑格式、不冒称业务检查已在最终格式SHA重跑。证据：[manifest.json](evidence/stage8-learning-model-ledger/manifest.json)。根统一集成后负责绑定最终affected检查。
