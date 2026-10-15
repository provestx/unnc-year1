<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# Stage 5 离线维护守卫与备份预检

本模块只实现显式 `isolated-development` 数据库的维护守卫和合成备份证明。它没有生产配置切换、生产备份提供者、远程发现或部署/迁移执行命令；不能据此批准生产上线。真实账号、Secret、凭据、私密正文和付费模型均不在本阶段读取或修改范围内。

## 服务端接入契约

- `bindReleaseMaintenance(db, {mode:'isolated-development', syntheticAccountIds, deploymentRevision})` 装饰同一个 DB 对象并以 WeakMap 绑定；不从 env、用户名、请求 JSON 推断身份。配置相同的重复绑定保留能力；配置变化使旧离线能力、备份提供者、预检端口失效。
- `createReleaseMaintenanceController(db).authorize()` 签发准确 DB 的不透明离线能力。它不依赖 owner 会话，克隆、跨 DB 使用、重新绑定后使用均拒绝。服务端配置和控制器不可通过 HTTP 导出。
- `initialize(authority,{operationId,revision,state,manifestHash})` 必须显式调用。缺表、缺 singleton、回执未知/损坏都失败；不会自动认定 open。`close/open(authority,{operationId,expectedRevision,revision,manifestHash})` 产生不可变操作回执，严格 CAS，revision 永不复用。收到不确定响应先回读相同 operation/hash；相同 ID 不同请求冲突，不直接重插不可变历史。
- `maintenanceSnapshot` 返回 state/revision/manifestHash/deploymentRevision。`maintenanceOpenChecks` 未绑定时返回 `[]`，绑定时冻结原始请求 epoch；`maintenanceClosedChecks` 要求当前 closed、准确 revision/manifest/deployment 和显式配置。
- `withMaintenanceEpoch(db,work)` 使用 AsyncLocalStorage 保存当前异步请求对准确 DB 的首次快照；嵌套复用原 epoch，并行请求不共享可变全局状态。关门后重新开门的旧请求不能获得新 epoch。`assertMaintenanceOpen` 同时核验原快照和当前数据库，供文件、模型和队列等外部副作用边界调用。
- `executeMaintenanceBatch(db,authority,statements)` 只接受这个 DB 装饰后的 statements 与准确不透明能力，通过捕获的原 D1 batch 执行。它是 A 控制操作与 B 两阶段回退的特权执行端口；调用者仍须提供 closed、业务 CAS、备份等同批前后断言，没有全局 bypass。

普通 `prepare().bind()` 保持装饰，run/all/first/raw 中任何非明确只读 SQL 都通过同一个原 D1 batch 前后维护断言执行。混合 batch 同样受保护。最后一刻的 SQL 不仅检查 singleton，也关联不可变 operation、request hash、receipt、JSON 状态/动作等字段，损坏或 epoch 不一致使事务回滚。只读 SELECT、安全 EXPLAIN 与限定 PRAGMA 可继续执行。多语句 mutation exec、mutation raw 的 columnNames 模式、派生 withSession 未实现，因此明确拒绝；缺少 exec 的测试端口也不制造替代执行能力。

初始化 open 和每次 open，在同事务前后核验完整身份表、准确合成 UUID allowlist、ASCII 登录/显示名规则、FK 与 owner 总数不超过一。legacy owner 存在时要求固定 legacy:admin、alias enabled、F/D 不同且均在 allowlist、F=provestx/Provestx、D=destinyrr，D profile 存在则有效、缺行按既有 username fallback；provest 不可被 native 占用，退休 binding 不可重新准入。初始化 closed 允许暂存尚不完整的 schema，随后 open 仍必须通过完整核验。

## 备份与恢复证明

`captureSyntheticReleaseBackup(db,authority,sourceRef)` 先校验隔离配置、合成账号范围和身份元数据，再在同一个只读 batch 中前置 allowlist 断言、读取完整应用 schema/表行并末端冻结 schema。输出是内存 Uint8Array，包含实际合成数据；不得打印、写入 Git 或作为普通 HTTP 响应导出。备份最多 8 MiB，拒绝未覆盖表/列、重复项、不支持的 SQL 值或不安全数字。

`prepareReleaseBackupProvider(db,authority,{providerId,sourceRef,expectedBackupDigest,readBytes,restore})` 是可信服务端适配入口：

1. 实际读取 bytes、计算 SHA-256，严格解码 artifact 并核验来源与完整 schema/表列覆盖。
2. 比对当前来源 schema 和业务表完整行摘要，核验安全身份元数据。
3. 将相同 bytes 交给可信 `restore(bytes)` 回调。回调必须在另一物理隔离的 disposable DB 恢复，返回 `{db,dispose}`；不得转发来源 DB 或复用真实资源。模块拒绝同一 DB 对象，并实际重读恢复 DB 的全部 schema、每张表的所有行摘要和 FK。只返回 `rehearsalPassed:true`、计数、backupRef 等声明不会形成能力。
4. 只有实际验证成功才签发 WeakMap 不透明 provider。`releaseBackupProviderSummary` 只输出 scope、六项摘要与安全 provider/source 引用；`disposeReleaseBackupProvider` 清理能力及恢复资源。

合成备份 artifact 是完整历史快照。来源 freshness 仅排除 `release_maintenance`、`release_maintenance_operations`、`release_backup_evidence` 三张控制表的行变化，使 capture→close→登记成立；这三张表仍包含在备份、schema 覆盖和全部恢复比对中。生产全量备份适配尚未实现；安全元数据快照和 `scope:'safe_metadata'` 一律视为不足，不能取得执行预检。

`createReleaseBackupPreflight(db,authority,provider,{manifestHash,schemaHash,backupDigest})` 再次校验 bytes、真实恢复 DB 和来源业务 freshness，要求当前 closed 与同一 manifest/deployment，显式登记不可变 `release_backup_evidence` 后返回不透明只读端口。`assertReleaseBackupPreflight` 让 B 拒绝伪造或克隆的 checks 端口；`assertReleaseSyntheticAccountScope` 限定 B 元数据选择只能使用同一能力配置中的合成 UUID。

端口 `checks({manifestHash,backupDigest})` 永远只读，验证 bytes、恢复 DB、当前 schema 和准确不可变证据，返回用于 winning 与末端事务的 SQL 断言。它不会插入证据、重做恢复写入，也不冻结允许回退改变的来源 names/enrollment/phase history；这些准确 CAS 由 B 各阶段负责。`controller.dryRun` 只校验已准备 provider，不登记证据或修改任何源/恢复数据。manifestHash 由 B 规范化业务计划生成，执行坐标不进入循环 hash；A 把准确 hash 与实际已验证备份摘要关联，不解析或授权未知业务计划。

## 表所有权与验收

集成人员唯一维护未注册 SQL0011：release_maintenance、release_maintenance_operations、release_backup_evidence，以及不可变证据、退休 binding 和回退阶段保护。A 不修改已有入口或 migration；B 只消费 closed checks、准确离线能力和不透明预检端口。回退不自动开门；重新准入还需要独立审阅且全部 owner/name/schema 检查通过。

定向测试文件 `tests/stage5-release-maintenance.mjs` 使用实际 SQLite 与本地 Miniflare D1，包括 CAS/重放/ABA、能力克隆与换代、全部 prepared mutation 方法、混合事务、旧请求跨 close/open、回执损坏、未知响应回读、忽略写整批回滚、owner/alias 同批漂移、实际完整备份与独立恢复、不足/伪造备份拒绝，以及只读预检零 mutation。测试证据须绑定源码 hash、HEAD/dirty、lock/config 与安装版本；dirty 调试成功不能冒充正式发布 SHA 的验收。

固定 clean `d8afec5f2d18b82110b5493171b3b5184192889f` 执行 `node --test tests/stage5-release-maintenance.mjs`：原始完整日志为14 pass/0 fail/0 skip/0 cancel，28.395秒，源码、实际包/二进制与锁指纹前后不变。记录器只保存“测试后写 after 证据”的组合命令 exit0，没有独立捕获 Node 子进程状态；证据明确保留该缺口，不冒称独立 child exit0，也不为补字段重复14项。日志 SHA256=`0ef570c27a5d7a1d6c72b0d36133dffc110c4da48b23942572fdcc28bad10e65`，详见[集成报告](stage5-release-preparation-validation.md)和[机器证据](evidence/stage5-release-preparation.json)。
