<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 旧 owner 两阶段离线回退：隔离开发接口

本模块实现 `stage4-production-identity-plan.md` 中的两阶段事务控制流，只接受显式 `isolated-development`、准确同一 DB 对象和两个合成账号 UUID 的允许清单。没有 HTTP 回退端点，没有生产连接、凭据发现、部署或真实执行授权。生产仍须另审 schema、准确身份、真实备份、窗口及运维准入，不能去掉开发限制后直接运行。

## 服务器装配与 manifest

先由维护模块绑定隔离 DB、创建 controller 并获取独立 `ReleaseOfflineAuthority`。服务器再调用 `bindOwnerRollbackAuthority(db, {mode, syntheticAccountIds, maintenanceAuthority, preflight})`，返回只有 WeakMap 能识别的空 opaque 对象。复制对象、换 DB、回收绑定或使用用户名／环境 flag 均不授予回退权限。该对象私持 A 的离线能力；两个阶段通过 `executeMaintenanceBatch` 使用准确原始 D1 批事务，第二阶段不依赖已撤销的 owner 会话。

`preflight` 必须为 A 注册的 opaque 备份端口。由 A `prepareReleaseBackupProvider` 实际读取备份 bytes、核对完整 schema／逐表逐行覆盖和 hash，并在独立本地 DB 恢复、逐项验证；随后 `createReleaseBackupPreflight` 显式登记 immutable 证据。B 在授权绑定及每次使用时调用 `assertReleaseBackupPreflight` 验准确 DB、当前绑定 generation 和 provider；伪造 SELECT1 端口及克隆端口都不被接受。其 `checks({manifestHash, backupDigest})` 永远只读，缺注册证据或 scope 为 safe_metadata 时不能执行回退。备份正文、密码 hash、token 和私人数据仅在合成 artifact 内参与校验，不写报告或回退 DTO。

`ownerRollbackManifestSchema` 固定：schemaVersion、回退 operationId／planRevision、maintenance 的 revision／manifestHash／deploymentRevision、准确 R/F/D/E 绑定、forward operationId/hash、F 原 login/profile 存在性/display、D profile 存在性/display、verifiedBackupDigest、authorityMetadataFingerprint。不存在 profile 必须 display 为 null；存在则与当前独立 profile schema 相同的 5–15 ASCII 范围。每阶段请求 hash 是 canonical SHA256 `{phase, manifest}`。`ownerRollbackManifestHash()` 排除 operationId、maintenance.revision 和 maintenance.manifestHash，包含其他稳定计划元数据及 deploymentRevision，避免自引用。

`readOwnerRollbackAuthorityMetadata(db, Bauthority)` 只读取授权元数据：全部 grant/revision、F/D 账号 lifecycle 及 native session 按账号／role 的计数。为避免 proof/manifest 的装配循环，准备阶段使用独立 A 离线权限的 overload `readOwnerRollbackAuthorityMetadata(db, Aauthority, [F,D])`，以 `assertReleaseSyntheticAccountScope` 核验准确同 DB、当前 generation 及合成允许清单后只读计算 fingerprint；随后准备真实备份／proof，最后绑定 B。它不读取 token、密码、Secret、私人正文或 profile。阶段预期删除的 enrollment 与新增阶段历史不进入此 fingerprint；完整 owner、F/D 名称/profile、forward 与 phase1 操作／14 字段审计另行逐字段冻结。这样同一个 fingerprint 可保护两个阶段。

公开的离线服务方法为 `dryRun(manifest)`、`inspect(manifest)`、`revoke(manifest)` 和 `restore(manifest)`。dryRun 仅读 SELECT 和已登记的 readonly proof，不写源 DB、证据或恢复 DB。inspect 只回读精确 immutable 操作及审计，未知发送后使用它，不自动重执行事务。

## 两批事务与失败状态

阶段 1 winning INSERT 冻结独立离线权限、备份与 schema、closed maintenance 的三个坐标、完整 forward 操作/审计、稳定 authority fingerprint、准确旧绑定与 F/D 当前名称/profile、没有后续 owner 活动，以及该 R 尚无回退历史。随后仅 DELETE `legacy_owner_sessions WHERE binding_revision=R`，追加 `owner_rollback_revoke` 完整 envelope 和 `OWNER_ROLLBACK_REVOKED` 审计。末端复核 enrollment 为零、完整操作/审计及所有应不变的状态，否则条件 INSERT 的 NOT NULL 约束强制 ABORT 整批，不以 SELECT 返回 false 充当回滚。该阶段单独提交后精确回读，SQL owner 准入必需的 enrollment 已为空。`auth_sessions` 不删除；旧 owner 只保留其原 legacy 身份。

阶段 2 要求同 manifest／operationId 的阶段 1 精确证据，不使用 owner principal，不重新 enroll。winning gate 再冻结所有预检、完整阶段 1 操作／审计与 R enrollment0，断言原姓名未被占用及 F/D 没有停用。只 CAS `auth_users.username` 和 F 的 profile：原 profile 存在时恢复准确原值，不存在时 DELETE 本次激活创建的准确 Provestx 行；D 的登录／profile 值和物理存在性完整保持。仅删除 singleton=1/subject=legacy:admin/R/F/D/E 全字段匹配的旧绑定。追加 `owner_rollback`／`OWNER_ROLLBACK` 后再强制终态断言；失败整批回滚，但不会撤销已单独提交的阶段 1。

没有任何密码、Secret、UUID、原生 role、grants、native session 或私人数据写入。正向和两阶段 immutable 历史全部保留。响应丢失仅按相同 operation/hash/envelope/审计/当前终态回读；同 ID 不同 manifest/hash 拒绝，不重复 INSERT。不同 operation 竞争只有一个 R/phase 能赢。异常时没有自动解除维护、重签会话、删除资源或恢复 enrollment 的动作；phase2 失败后旧 binding 仍在但 R 已退休，维护保持 closed。

## 由唯一集成负责人登记的 DDL

B 不改 0010 或公共 migration。0011 须包含：

- 两个 partial unique index：`legacy_owner_operations(binding_revision)`，分别限定 route=`owner_rollback_revoke` 和 `owner_rollback`。
- `legacy_owner_sessions` 的 BEFORE INSERT/UPDATE trigger：只要该 R 有 `owner_rollback_revoke` 历史便强制 ABORT，退休 revision 永不重新登记。
- `release_maintenance` 开启 trigger：仍存在已退休 R 的 active legacy owner binding 时拒绝 open，phase2 失败不能提前恢复准入。

维护及备份 evidence 表、immutable triggers 和 schema plan 由 A／root 所有。B 所有变更只在新 domain、离线执行器、定向测试及本说明。

## 定向验证

运行源码固定 `d8afec5f2d18b82110b5493171b3b5184192889f`。该 clean 提交首次7个场景为6 pass/1 fail，实际 exit1；失败为 `fullDigest` 夹具尝试读取 D1 内部 `_cf_` 表，发生在执行器验证前。测试修正 `9d56f40a12d3e916ac8e10b51323db372700ce24` 过滤内部表，同时独立断言所有应用表与实际完整备份表集合相等，没有删除业务行摘要或状态/权限断言。

仅复验失败场景：`node --test --test-name-pattern='D1: genuine backup proof' tests/stage5-owner-rollback.mjs`，clean `9d56f40` 得到1 pass/0 fail/0 skip，实际 Node 子进程 exit0；前后源码/依赖/锁指纹不变。原6项不重跑，不声称修正提交完整7项重新通过。联合 HTTP 中断/冲突复验及前提、原始失败、日志 SHA 见[集成报告](stage5-release-preparation-validation.md)和[机器证据](evidence/stage5-release-preparation.json)。
