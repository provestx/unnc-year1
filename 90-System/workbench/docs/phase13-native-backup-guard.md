<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Phase13：真实备份 guard 与独立 D1 校验

此增量提供实际 SQLite Durable Object 服务与独立 D1 应用镜像校验器。它只接受显式注入的既有句柄和固定资源组，不发现资源、配置密钥、部署、启用绑定或授予生产准入。所有新验证使用一次性本地 Miniflare DO、D1、R2；既有 Phase12 检查不重复执行。

## 接线接口

`createProductionBackupGuardClass(resolveServerResources)` 返回真正继承 `DurableObject` 的类。resolver 在服务端源码中提供固定角色、资源 ID、namespace、受保护制品固定 ref、源/目标版本、源 anchor、实际 epoch 读取端口、R2 句柄与有界限制。整个资源组必须使用同一个固定 DO 名称，不能按调用者的 scope hash 分实例。持久 registry 变化会拒绝已有实例。

服务保留现有 `ServerOwnedAssetsGuardService` 的 acquire、readAcquisition、readFence、beginMutation、registerEffect、commitMutation、readMutation、reconcileMutation、release 方法，新增以下边界：

| 方法 | 行为 |
| --- | --- |
| `prepareD1Restore({leaseId, mutationId})` | 独立捕获源应用镜像、确认独立目标为空，先持久保存小型 typed intent，再返回一次 dispatch admission。必须先于真实 D1 restore callback。 |
| `readMutationStatus({leaseId, mutationId})` | 返回持久 pending/terminal、receipt 和 effectKind，不执行或修复写入。 |
| `readRelease(leaseId)` | 返回绑定 acquireId/scopeHash 的 held/released 终态。release 幂等；released acquireId 不能复活。 |
| `admitWriter / checkWriter / finishWriter` | 可信已安装写者的持久 admission、实际 dispatch 检查与完整 drain 后终结。重复 pending admission 拒绝新 dispatch。 |

`guard.rpc({method, argument})` 校验方法、参数与大小。安全拒绝返回严格 `{ok:false,error:{format:'unnc-backup-guard-error-v1',code}}`。`createProductionBackupGuardRpcClient(stub)` 在真实 RPC 边界后重建本地 `ProductionBackupError`，避免完整性拒绝被归为丢失回执。未知或额外错误字段拒绝；真正的传输异常保留传输性质。内部 SQL、配置与读写方法使用 JavaScript 私有字段，不作为 RPC 方法暴露。

`withProductionBackupGuardWriter(service, input, work, maxDispatches)` 在实际普通写入边界使用：先 admission，每个物理 IO 通过 gate，callback 结束后停止新增 IO并 drain 已启动任务，只有成功流程才 finish。失败、丢失 admission ACK 或未知任务留下 pending ticket。默认最多 64 次 dispatch。writerId 是服务端 allowlist 槽位，不是凭据或用户授权；生产只能供经归属核实的私有服务绑定使用，不可将任意网页请求转发为 guard RPC。

## 支持范围与恢复边界

当前服务实际支持 legacy operation-store/owner CAS、固定 protected-repository、main-protected-repository 制品写入、target-assets 复制，以及配置了独立 verifier 的 target-database 恢复。source-database 写入、target-originals/clean 和 aggregate-control 尚无本增量的具体服务器计划，必须在 callback 前拒绝。根层保留这些写入口的 pre-dispatch 拒绝，直到对应具体适配受到单独集成验证。

R2 effect 先持久保存，再进行物理 IO。服务独立读取真实 before 和完成后的全字节、hash、metadata、固定 key、JSON 身份与单向阶段。未变化的 before 不能证明条件写已结束，因此不会被伪装成 terminal conflict。只有实际、完整的 after 回读可以生成 applied receipt。commit 与 sequence 更新在同一 `transactionSync` 中完成；并发重复同 mutation 返回原始持久回执，不重复递增。

`createProductionBackupD1Verifier(options)` 使用服务器固定的独立 source/target D1 句柄、只读 referenceProjector、closed epoch 与 held gate。prepare 绑定既有 aggregate 的 canonical wire image requestHash、`restore-database:<hash>`、source/target 身份、snapshotSha 和 epoch。intent 不包含 SQL 或全镜像，仅保留这些小型 hash 绑定。

D1 验收范围是完整应用 schema SQL、命名列、全部行及 BLOB、原件/净页对象引用、后台工作引用和 FK 校验。完成前后独立重捕获两侧并逐镜像比对；同侧 durable-outbox 与 D1 合法共用句柄。SQLite 隐式 rowid、sqlite_sequence 与平台内部物理状态不在此应用镜像范围内。参考投影必须只读，不能在 prepare 中递归开启新的 ASSETS capture。

本服务不把 DO 控制事务称为跨 D1/R2 原子事务。部分 schema/行恢复、未知/在途物理写、缺 verifier、篡改或边界超限均拒绝终结和 release。重复 D1 prepare 不再授予第二次 dispatch；丢 admission ACK 可能留下安全阻塞，即使目标仍空也不自动重放。没有 TTL、abort 或自动修复解锁。

## 生产供应条件

根层尚须安装全部普通 D1/R2、HTTP、后台、maintenance transition 和操作员写入入口的 admission/drain 协议；已开始但未排空的写不能被新 fence 越过。源 epoch/版本标签本身不提供排他性。资源归属、private RPC/controller 身份、精确旧 ASSETS inventory/Fetcher 归属和真实受保护制品密钥仍需真实供应事实。新 DO 的生产资源与部署需另行批准，现有 RoutineFire namespace 不复用。

生产未装配这些条件时保持 closed。本增量及本地验证不构成生产备份、独立恢复验收、部署许可或账号权限变更。
