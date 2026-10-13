<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 跨资源捕获与独立恢复编排

`cloud/production-backup.ts` 新增服务端编排，不扩展旧 `synthetic_full`、8MiB 备份能力。它没有生产 collector、凭据读取、资源创建、真实账号授权、迁移、模型或发布入口。来源基线为 `ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a`；本路新增源码和验收 SHA 由交接证据另列，不预写通过结果。

调用方通过 `createProductionBackupCoordinator({epoch, source, target})` 显式供应受审阅端口。每组资源包含完整 D1 capture/restore、原件与净副本 list/read/put、durable outbox 或 queue capture/restore。每个实际资源声明准确 `resourceId` 和服务端 handle；所有来源与所有目标之间的相同 ID 或相同 handle 均拒绝。同侧只有 D1 与其 durable-outbox 可以共享 handle，且 outbox 必须绑定该准确 DB；outbox 可使用受审阅逻辑 ID，例如 `d1:DB:outbox`。同侧其他别名拒绝，当前 API 没有受审阅 R2 namespace，因此原件与净副本同 bucket 也拒绝。ID 只接受原始字符串。不同 wrapper 不能证明物理独立，真实 ID 和 collector 完整性必须由可信装配审阅，不能来自 HTTP JSON 或环境开关。

`epoch.read()` 使用现有维护快照类型，仅接受 `closed` 和非空 manifest hash。编排固定原 revision、manifest、deployment；每次端口读取、恢复操作和对象写入前后核对这一 tuple，恢复端口还必须在每个实际 mutation 边界使用 `gate.run`。DB adapter 的实际事务仍需独立装配准确 closed SQL guard；本模块的异步前后核对无法撤销已派发的远端 IO，也不能替未使用 gate 的不可信 adapter 提供安全性。会话结束、失败或验证结束均撤销 gate；epoch 未变也不能用保存下来的 gate 延迟写入。

来源 D1 image 包含 canonical UTF-8 JSON schema bytes、每张表的列名和全行 bytes、对象/job 引用与实际 FK 检查结果。schema 表清单必须覆盖全部 image 表；行列与计数严格一致，有限数值、字符串、null 和显式 BLOB 字节保留。行、schema、对象与 job manifest 使用确定排序和 SHA256。R2 全部 manifest 对象均读取实际 bytes 并检查长度/hash，包括未被业务引用的对象。业务对象引用必须命中相同 store/key/hash；每个 pending/in-flight job 必须指向实际捕获行的 digest，DB job 引用必须存在。恢复后的 schema、全行、全部对象、引用、FK 和 job payload/operation/attempt/不确定状态再次实际回读；来源也再次回读，任何漂移或缺份均拒绝。

目标必须物理独立且初始为空，已有表、对象或 job 不覆盖。原件或净副本不存在时，双方显式使用 `{state:'absent', evidenceRef}`，仍检查不存在跨资源引用；不要求新建 bucket。后台可采用现有 D1 durable outbox，不要求 Cloudflare Queues 订阅。job restore 只恢复记录，不执行 job、不重发模型。部分恢复失败只拒绝签发证明，目标可能保留部分合成/隔离数据；编排不自动删除、重试或回退，调用方须在已审阅隔离目标内安排清理。

`captureAndRestore({sourceRevision})` 成功返回只存在服务端 WeakMap 中的不透明 `ProductionBackupProof`；JSON、structuredClone、另一 coordinator 或不符源码/维护 tuple 都不能用于 `verify(proof, {sourceRevision, closedRevision, manifestHash})`。verify 重新读取来源、目标和原 epoch，不信任保存的成功布尔值。`productionBackupProofSummary` 仅输出资源 ID、数量和 digest，没有 schema、行、对象 key、payload 或 bytes。证明不授予准入、owner 或迁移权。

当前编排只持有私有内存 capture image 并恢复隔离目标，摘要固定 `protectedArtifactPersisted:false`、`grantsProductionAdmission:false`。完整生产备份还缺受控全量 collector、受保护的持久备份 artifact 与读取端口、已核实资源身份/私有策略、生产 closed 围栏及独立恢复环境。不能把本地 Miniflare 成功算作这些生产证据。真实配置/资源/数据动作另由协调器按用户授权和具体审阅方案执行；被平台阻断的权限审计没有重试或换入口。

定向测试为 `tests/stage8-production-backup.mjs`：两套一次性 Miniflare D1/R2 实际 capture、恢复和回读，合成 schema、BLOB、原件、净副本、未引用对象与 pending/in-flight durable rows；反例覆盖 alias、缺端口、open/epoch 漂移、部分失败和撤销、目标字节/行漂移、缺对象/表/row 引用及已有目标。出站服务拒绝所有外部调用，测试 teardown 仅销毁本轮隔离实例。验收记录必须绑定实际干净 SHA、共享依赖/锁 hash、各实际 child status/signal 与原始日志，不重复已通过的 ea4 完整 CI。

本路最终定向验收固定干净源码 **`661f1ca67e32d28e6b6e15c8edb973be3d223108`**，Node **24.19.0**；完整新增文件 **15/15**，fail/skip/cancel=0，实际独立 child status0/signal=null/spawnError=null。非增量 TypeScript、两文件 ESLint 和 Prettier 各独立 child0。检查前后 HEAD、源码/config、根/安装锁、实际已安装依赖、Wrangler scope esbuild module/native 和 workerd native hash 不变。用例实际执行 51.62 秒，原始日志 SHA256 **`c57a0e78eeedc5a98348388caa7cf8134ddd42c83a1c6e98adaec895a4146089`**。

[完整证据索引](evidence/stage8-production-backup/index.json) 归档最终四项及初始 `9c8fb8f19e80bb08bca1c9523f42670cc460d0df` 的四项真实记录、before/after 证明、原始 stdout/stderr/组合日志与最终 recorder。初始完整新增文件14/14；随后按协调器要求收紧同侧 R2/Queue alias，同时保留同侧 D1/logical durable outbox 的正向接缝，最终15/15。不加总两轮数字，不把初始版算作最终身份约束的验收。测试中 `sourceRevision=ea4…` 是合成拟发布 tuple，执行源码绑定以上实际661提交；不是生产部署来源证明。后续证据/本段为文档提交，运行模块和测试字节必须继续与661保持一致。
