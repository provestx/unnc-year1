<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 跨资源捕获与独立恢复编排

`cloud/production-backup.ts` 新增服务端编排，不扩展旧 `synthetic_full`、8MiB 备份能力。现已补充接受明确给定 D1/R2 handle 的 concrete collector 与受保护 artifact 适配；它不发现生产资源或凭据、不创建资源、不授予真实账号权、不执行生产迁移/模型/发布。来源基线为 `ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a`；本路新增源码和验收 SHA 由交接证据另列，不预写通过结果。

调用方通过 `createProductionBackupCoordinator({epoch, source, target})` 显式供应受审阅端口。每组资源包含完整 D1 capture/restore、原件与净副本 list/read/put、durable outbox 或 queue capture/restore。每个实际资源声明准确 `resourceId` 和服务端 handle；所有来源与所有目标之间的相同 ID 或相同 handle 均拒绝。同侧只有 D1 与其 durable-outbox 可以共享 handle，且 outbox 必须绑定该准确 DB；outbox 可使用受审阅逻辑 ID，例如 `d1:DB:outbox`。同侧其他别名拒绝；后续保护增量增加显式 `namespace:{prefix,evidenceRef}`，仅有不重叠受审阅 prefix 的 R2 可同侧共享 bucket。来源/目标之间仍严格禁止任何物理 ID/handle 别名。ID 只接受原始字符串。不同 wrapper 不能证明物理独立，真实 ID 和 collector 完整性必须由可信装配审阅，不能来自 HTTP JSON 或环境开关。

`epoch.read()` 使用现有维护快照类型，仅接受 `closed` 和非空 manifest hash。编排固定原 revision、manifest、deployment；每次端口读取、恢复操作和对象写入前后核对这一 tuple，恢复端口还必须在每个实际 mutation 边界使用 `gate.run`。DB adapter 的实际事务仍需独立装配准确 closed SQL guard；本模块的异步前后核对无法撤销已派发的远端 IO，也不能替未使用 gate 的不可信 adapter 提供安全性。会话结束、失败或验证结束均撤销 gate；epoch 未变也不能用保存下来的 gate 延迟写入。

来源 D1 image 包含 canonical UTF-8 JSON schema bytes、每张表的列名和全行 bytes、对象/job 引用与实际 FK 检查结果。schema 表清单必须覆盖全部 image 表；行列与计数严格一致，有限数值、字符串、null 和显式 BLOB 字节保留。行、schema、对象与 job manifest 使用确定排序和 SHA256。R2 全部 manifest 对象均读取实际 bytes 并检查长度/hash，包括未被业务引用的对象。业务对象引用必须命中相同 store/key/hash；每个 pending/in-flight job 必须指向实际捕获行的 digest，DB job 引用必须存在。恢复后的 schema、全行、全部对象、引用、FK 和 job payload/operation/attempt/不确定状态再次实际回读；来源也再次回读，任何漂移或缺份均拒绝。

目标必须物理独立且初始为空，已有表、对象或 job 不覆盖。原件或净副本不存在时，双方显式使用 `{state:'absent', evidenceRef}`，仍检查不存在跨资源引用；不要求新建 bucket。后台可采用现有 D1 durable outbox，不要求 Cloudflare Queues 订阅。job restore 只恢复记录，不执行 job、不重发模型。部分恢复失败只拒绝签发证明，目标可能保留部分合成/隔离数据；编排不自动删除、重试或回退，调用方须在已审阅隔离目标内安排清理。

`captureAndRestore({sourceRevision})` 成功返回只存在服务端 WeakMap 中的不透明 `ProductionBackupProof`；JSON、structuredClone、另一 coordinator 或不符源码/维护 tuple 都不能用于 `verify(proof, {sourceRevision, closedRevision, manifestHash})`。verify 重新读取来源、目标和原 epoch，不信任保存的成功布尔值。`productionBackupProofSummary` 仅输出资源 ID、数量和 digest，没有 schema、行、对象 key、payload 或 bytes。证明不授予准入、owner 或迁移权。

旧 `createProductionBackupCoordinator` 仍提供私有内存离线路径，摘要 `protectedArtifactPersisted:false`、`grantsProductionAdmission:false`。新增 `createProtectedProductionBackupCoordinator` 必须明确供应 artifact repository、seal/open、固定 ref 和有限配置；它持久化密文并从实际回读/解密的 graph 恢复，成功摘要为 `protectedArtifactPersisted:true`，仍不授予准入。生产真实资源身份、namespace/私有策略、参考投影、nonextractable key 的安全供应、closed 事务围栏及已授权独立恢复环境尚未实际连接/验收。不能把本地 Miniflare 成功算作这些生产证据。协调器继续依用户持续发布授权及具体审阅装配推进；被平台阻断的权限审计没有重试或换入口。

定向测试为 `tests/stage8-production-backup.mjs`：两套一次性 Miniflare D1/R2 实际 capture、恢复和回读，合成 schema、BLOB、原件、净副本、未引用对象与 pending/in-flight durable rows；反例覆盖 alias、缺端口、open/epoch 漂移、部分失败和撤销、目标字节/行漂移、缺对象/表/row 引用及已有目标。出站服务拒绝所有外部调用，测试 teardown 仅销毁本轮隔离实例。验收记录必须绑定实际干净 SHA、共享依赖/锁 hash、各实际 child status/signal 与原始日志，不重复已通过的 ea4 完整 CI。

本路最终定向验收固定干净源码 **`661f1ca67e32d28e6b6e15c8edb973be3d223108`**，Node **24.19.0**；完整新增文件 **15/15**，fail/skip/cancel=0，实际独立 child status0/signal=null/spawnError=null。非增量 TypeScript、两文件 ESLint 和 Prettier 各独立 child0。检查前后 HEAD、源码/config、根/安装锁、实际已安装依赖、Wrangler scope esbuild module/native 和 workerd native hash 不变。用例实际执行 51.62 秒，原始日志 SHA256 **`c57a0e78eeedc5a98348388caa7cf8134ddd42c83a1c6e98adaec895a4146089`**。

[完整证据索引](evidence/stage8-production-backup/index.json) 归档最终四项及初始 `9c8fb8f19e80bb08bca1c9523f42670cc460d0df` 的四项真实记录、before/after 证明、原始 stdout/stderr/组合日志与最终 recorder。初始完整新增文件14/14；随后按协调器要求收紧同侧 R2/Queue alias，同时保留同侧 D1/logical durable outbox 的正向接缝，最终15/15。不加总两轮数字，不把初始版算作最终身份约束的验收。测试中 `sourceRevision=ea4…` 是合成拟发布 tuple，执行源码绑定以上实际661提交；不是生产部署来源证明。后续证据/本段为文档提交，运行模块和测试字节必须继续与661保持一致。


## 受保护 artifact 与实际 collector 增量

`cloud/production-backup-adapters.ts` 提供 `createD1BackupPort`、`createDurableOutboxBackupPort`、`createR2BackupStoragePort`、`createR2ProtectedArtifactRepository` 和 `createWebCryptoBackupSealer`。构造器只接受明确已有 handle、资源 ID、受审阅范围、有限 limits 与完整业务引用投影；缺投影不会默认为空。D1 capture 枚举全部 application schema 和列、逐页完整行及 BLOB，只有固定 SQLite/Cloudflare 内部项排除；未知正常应用表仍捕获，不支持的标识符/结构/SQL 值或超限明确拒绝。还原先建表/索引、按依赖排序并以 deferred FK 事务写完整 rows，再还原 view/trigger 并回读 FK。durable outbox 读取完整列和行，每个 job 必须提供真实捕获行 digest；恢复只核对还原 DB 中的同 operation/payload/state，不派发任务，不要求 Queues。

R2 scope 必须选择整个 bucket 或明确有证据的 prefix，完成所有 cursor 页，包括未被业务引用的对象；重复/循环 cursor、越界 key、缺私有/no-store 元数据、实际 stream 长度/hash 不符和页/对象/累计字节超限均拒绝。完整用户 HTTP/custom 元数据进入 graph 并还原；provider 管理的 etag、uploaded/version 不冒称可在新资源保留。读 stream 的每个边界也使用原 epoch gate。

保护仓库可使用来源现有 private bucket 的独立受审阅前缀，避免额外 bucket 权限；双 namespace 缺失或重叠拒绝，保护仓库与恢复目标物理共享一律拒绝，避免目标清理损坏保护 artifact。fixed ref 采用条件创建，已有不同 ciphertext/metadata 不覆盖。put 丢失响应仅回读同 ref，不重新 seal、不重写或自动生成新 ref；符合相同 source/target/epoch/ref 范围的已持久化 artifact 可在明确重新调用时复用。

AES-256-GCM sealer 仅接收明确注入的 nonextractable CryptoKey handle；不寻找、读取、导出、日志记录或配置真实 key。密文 envelope 有版本、随机 IV 和认证 tag；AAD 绑定来源/目标 resource tuple、namespace/evidence、原 closed epoch、源码、content digest、仓库和 ref。repository 元数据记录完整密文/明文长度和 SHA256/AAD digest，空字段或变化拒绝。规范二进制 frame 避免把所有文件 bytes 扩为 JSON 数组；重新读密文、open 后验证全部 frame/hash/引用，再用解密 image 驱动实际独立恢复。签 proof 前和 verify 前后再次读取保护 artifact 与来源/目标。

这是有限内存实现：默认 DB bytes 32MiB、单对象20MiB、全 graph/plain artifact 64MiB，tables256、rows100000、objects10000、jobs100000；concrete adapters 还要求显式分页和累计限制。metadata/frame 长度也计入 artifact 上限，超限不签 proof、不静默截取；源码接口允许受审阅有限配置。流读取有界仍会保存完整规范 graph、密文和解密副本，本批没有测量/认证生产 Worker 的128MiB heap或真实数据规模；超出已验证运行预算需后续分块/流式持久格式，不能只扩大 limits 宣称适配。真实 key、资源、账号、文件和外部调用均未供应。新增 `tests/stage8-production-backup-adapters.mjs` 的执行 SHA、实际结果和原始证据在验收完成后另列。

保护增量最终验收固定干净 **`0d941aa57228d0622b4da9b54b9f7224296d0083`**：完整两文件 **32/32**（旧编排15、新实际 adapter/保护路径17），fail/skip/cancel=0，实际 child status0/signal=null/spawnError=null。执行 2026-10-13 **13:08:57–13:12:08 UTC**；实际测试 child 191.44 秒，完整原始日志 SHA256 **`80a492ef3b7e30becc249ed24ae6b8f2f31ef0186950e9549be3073754162233`**。非增量 TypeScript、四个 TS/MJS 文件 ESLint、Prettier 各独立 child0；HEAD、clean、源码/config、共享依赖/锁、scope esbuild 与 workerd native hash 前后稳定。没有重复旧 ea4 完整 CI。

首轮 `f0e957d97edd39cfde77843b8ac1e284ad6e546c` 的完整32项为31pass/1fail：正向观察器直接改冻结 adapter 的 `put`，在备份调用前触发 TypeError。最小修复仅把观察器改为显式端口包装对象，原六项断言保留，生产 TS 字节与f0一致；未取消冻结、删断言、skip或扩大timeout。初始 recorder 的 lint/format 三文件选项漏了新 adapter TS，随后同f0四文件定向补齐，最终0d四文件重新检查。各次真实范围和退出码单独保存，不将漏选的初次结果冒称四文件验收。

[保护增量完整证据](evidence/stage8-production-backup/protected/index.json) 保存首轮失败、同f0检查范围修正和最终正式结果、actual before/after、原始 stdout/stderr/组合日志及两版 recorder，共63份归档；不加总两轮case数。独立只读审阅提出 frame count 分配须前置上限，已在f0冻结前修复；这需要已认证异常frame或不合规受信crypto port，不解释为未认证AEAD绕过。未发现剩余已确认的ref/epoch/alias/AAD/proof路径绕过。生产实际环境与Heap边界仍按上段保留，后续文档提交不改变运行/测试字节。
