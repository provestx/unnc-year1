<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 正式材料撤回与恢复：开发集成接口

`MaterialLifecycleService({db, identity, storage, now?})` 只使用显式开发装配。身份端口必须提供同一可信会话的 `revalidate` 和 `transactionChecks`；读取对象使用本人原件的现有私有存储端口，不调用模型或删除对象。`account_lifecycle` 为集成负责人所有的可信账号停用表；不存在停用行的现有正常账号视为 active，未知账号／状态引用只允许保守保留。

内部接口为 `read(principal, versionId)`、`listTrash(principal)`、`withdraw/restore(principal, {operationId, materialVersionId, expectedRevision})`。首次生命周期 revision 为 null，正式写入后是 UUID。客户端 HTTP 的 contractVersion 由公共路由剥离／包装，domain schema 不含该字段。请求 hash 为 canonical SHA256 `{ownerId:可信账号UUID, action, input:strict内部输入}`。墓碑、精确收据快照及存储 key 永远只在服务端持久化；返回 DTO 仅含版本／收据 ID、状态、revision、30 天截止、共享保留和恢复提示。

下面仅为两张表和一个补充索引的提案。由唯一集成负责人登记到开发 schema plan；本模块没有执行生产迁移。

```sql
CREATE TABLE IF NOT EXISTS material_lifecycle (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 revision TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('active','withdrawn')),
 withdrawn_at TEXT,
 retention_until TEXT,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(owner_id,version_id),
 CHECK((state='withdrawn' AND withdrawn_at IS NOT NULL AND retention_until IS NOT NULL) OR (state='active' AND withdrawn_at IS NULL AND retention_until IS NULL)),
 CHECK(COALESCE(json_extract(payload,'$.ownerId')=owner_id AND json_extract(payload,'$.materialVersionId')=version_id AND json_extract(payload,'$.revision')=revision AND json_extract(payload,'$.state')=state AND json_extract(payload,'$.withdrawnAt') IS withdrawn_at AND json_extract(payload,'$.retentionUntil') IS retention_until,0))
);
CREATE INDEX IF NOT EXISTS material_lifecycle_owner_state ON material_lifecycle(owner_id,state,retention_until);
CREATE TABLE IF NOT EXISTS material_lifecycle_operations (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 operation_id TEXT NOT NULL,
 route TEXT NOT NULL CHECK(route IN ('withdraw','restore')),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 revision TEXT NOT NULL,
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 evidence TEXT NOT NULL CHECK(json_valid(evidence)),
 PRIMARY KEY(owner_id,operation_id),
 CHECK(COALESCE(json_extract(receipt,'$.operationId')=operation_id AND json_extract(receipt,'$.requestHash')=request_hash AND json_extract(receipt,'$.action')=route AND json_extract(receipt,'$.material.materialVersionId')=version_id AND json_extract(receipt,'$.material.revision')=revision,0)),
 CHECK(COALESCE(json_extract(evidence,'$.ownerId')=owner_id AND json_extract(evidence,'$.materialVersionId')=version_id AND json_extract(evidence,'$.revision')=revision,0))
);
CREATE INDEX IF NOT EXISTS material_lifecycle_operations_version ON material_lifecycle_operations(owner_id,version_id);
CREATE INDEX IF NOT EXISTS material_receipts_version_scope ON material_upload_receipts(version_id,owner_id,committed_at,revoked_at);
```

撤回冻结同版本的完整已提交收据、原件元数据、账号有效状态及生命周期快照，在同批 SQL 中检查精确快照和可信会话后，撤销本人所有当时有效收据。其他账号有效引用仍有资格时共享材料 retain；任何引用无法判断则 `otherActiveReferences:null` 并 retain。无人再有效引用时只记录 trash_restore_only，不删净页、题集、贡献者或任何对象。集成确认事务必须冻结 owner/version 生命周期 epoch，withdrawn 状态不允许新确认自动重新授予资格。

恢复仅在本人记录的 `[withdrawnAt, retentionUntil)` 内，逐一核验墓碑捕获的收据仍为本次撤销、版本 hash／字节数／媒体类型、原件 owner／intake／hash，且私有存储原件真实字节存在并匹配。事务对当前精确快照和 receipt payload CAS；不能恢复别的撤销收据。截止检查包含 SQL 数据库当前时间，等待校验或批处理跨过截止也不能恢复。归档过期仍保留记录，不自动删除。

账号停用、本人原件正文禁读、匿名贡献者投影、公共路由、浏览器入口和 schema plan 都由集成负责人统一装配。单独调用纯领域模块不代表线上功能或联合验收。

## 本模块定向证据

模块最终定向检查在 `122a2993bc84e5f201026706e7091245b55478fc` 加本批协作中的未提交开发变更执行，Node `v24.19.0`。不能冒称为该干净 SHA 或最终组合的验收；集成负责人须在固定代码 SHA 上完成所需联合检查。没有执行旧模块全集、生产迁移、收费模型或任何物理清理。

`node --test tests/stage3-material-lifecycle.mjs` **13/13**，其中四个场景使用真实本地 Miniflare D1，其余使用真实 SQLite；0 fail / 0 skip。覆盖同 revision 并发唯一赢家、整批重复收据撤回、他人净页及题集留存、本人恢复、响应丢失重放、跨动作／请求 hash／revision 冲突、晚栅栏回滚、实际会话撤销、独立已撤销收据不复活、版本／原件污染及缺失拒绝、30 天独占截止、等待期间过期、数据库时间再次拒绝、未知引用保守占用和伪造身份拒绝。身份为可信合成会话、对象为合成原件和独立净页，没有真实账号或资料操作。

全项目 `tsc --noEmit --incremental false`、本模块三个代码／测试文件的 ESLint、四个交付文件的 Prettier check 都 exit 0。日志为 `/tmp/unnc-stage4-material-lifecycle-final-tests.log`、`/tmp/unnc-stage4-material-lifecycle-types.log`、`/tmp/unnc-stage4-material-lifecycle-final-lint.log`、`/tmp/unnc-stage4-material-lifecycle-format.log`；这些是模块执行证据，不能与旧模块通过数相加为联合验收。

最终检查后的 SHA256：服务 `96f16dcf06eed30f880a33ca9f3288cdf0e995001d014cf7c2e430e0af27515e`；domain `7ad7a666924553136aab77b0d1f59d06812c43f4bd942b5d304d2e8a9ad1d601`；测试 `4ddefb1e601e8fa08ad2ea96e328103f56f4f73273a9c1f4aaa19f49dbf5c643`；依赖锁 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。共享夹具的检查后快照为 runtime fixture `276ba93fbe39ecaf4cc347436cf75a45129a0d39a088c2a1b44b336dced7071f`、API bundle fixture `e1e7503ace9c7c1a2c27e28cd77d2e01c363417818d1a98941167fc09b522ed2`；协作树在执行期间允许其他负责人修改，仍需以最终组合 SHA 记录正式来源。

`receiptIds` 是该生命周期最近撤回／恢复的精确集合；active 状态下的新上传资格继续由最新有效收据决定。任何读 DTO 或历史幂等回执都不是正文访问或上传资格凭证。
