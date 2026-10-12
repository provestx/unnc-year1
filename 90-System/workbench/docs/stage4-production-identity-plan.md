<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 生产身份桥接：只供审阅的变更和回退方案

后续离线实现及验收见[Stage5报告](stage5-release-preparation-validation.md)：运行 `d8afec5f2d18b82110b5493171b3b5184192889f`、测试修正 `9d56f40a12d3e916ac8e10b51323db372700ce24` 已在显式合成数据库实现版本化维护、完整备份/独立D1恢复、先撤权后恢复的两阶段执行器。下列Stage4绑定与事务规格保留供审阅；生产准入、真实身份/跨资源备份provider和部署仍未实现或批准，不可把开发执行器解除限制用于生产。

本方案绑定运行代码 `38a7868433585e0ac32c339c31211b17fa1172ae` 及固定联合测试 `2abce3b6202369b11d6ee12d2d0148e4f796aabb`。当前 bridge 只接受 `isolated-development`、准确服务器 DB 对象及 loopback 运行时；本文件没有生产入口、执行器或执行授权。SQL 块是带参数的事务规格，不可直接复制执行。SQL 0010 SHA256 为 `a8d220618677069bfdf2eb780e9b0016c0d931198652fe7bc5ecb8c65cd4f6a5`；SQL 0009 为 `71be3a308dae3d55fa571ce62abb8153f409152ff0e4e877b69802cdd6165caf`。不得把合成 Alice/Bob UUID 当作生产 ID。本次未查询真实身份、密码、Secret、权限或私人正文。

## 待审阅包及准确前置条件

获准的操作员先提交以下非秘密元数据，全部固定后再形成可批准的生产包：

| 参数 | 要求 |
| --- | --- |
| `F` / `D` | 唯一证据确认的原普通 provest / destinyrr 原生 UUID，两者不同；不新建用户、不推断 UUID |
| `beforeLogin` | F 的准确存储值，初次方案为 `provest`；大小写与 SQL BINARY 比较一致 |
| `beforeProfileExists` / `beforeDisplay` | F 的准确 profile 行是否存在、显示字符串或 NULL；回退须恢复行的存在性 |
| `destinyProfileExists` / `destinyDisplay` | D 的当前 ASCII profile，前后逐字相同；显示 `⁺destinyRR₊` 由稳定 UUID 的 name policy 投影 |
| `bindingRevision` / `evidenceRef` | 未用过的 1–50 位 `[A-Za-z0-9_-]` revision、非正文证据引用；固定主体 `legacy:admin`、别名 `provest` |
| `activationOperationId` / `requestHash` | 新 UUID；按源码 canonical `{input,binding}` SHA256：input 为 operationId/expectedFormerLogin/expectedFormerDisplay/expectedDestinyDisplay，binding 为 bindingRevision/formerProvestAccountId/destinyAccountId/evidenceRef/aliasEnabled:true（不含 mode），绑定准确 before 状态及参数；任免请求仍使用其原 wire hash |
| `maintenanceRevision` / `deploymentRevision` | 阻断注册、登录/续会话、身份任免和其他业务写入的版本化维护 fence；旧 `admin` 恢复路径须单独验证 |
| `schemaHash` / `backupRef` | SQL 0009/0010 的准确 hash、旧 schema 逐表清单、已有资源的受控备份引用及恢复演练证据；不把备份内容或凭据写进本包 |
| `authorityMetadataBefore` | platform owner、相关 grants/revisions、登记会话数等元数据；无正文、答案、token 或密码 hash |

只读核对限于 `auth_users(id,username,role)`、`account_profiles(user_id,display_username)`、owner/grant/lifecycle 元数据、操作和审计的安全字段，以及 schema 定义。`password_hash`、Secret、用户快照、原件、答案和评分不在查询列中。没有生产连接或准确 UUID 时保持待填，不使用样例值。

前置断言必须在维护 fence 生效后再读一次，并放入正向事务 winning gate，不能仅人工预检：

```sql
NOT EXISTS (SELECT 1 FROM platform_owner)
AND NOT EXISTS (SELECT 1 FROM platform_legacy_owner)
AND EXISTS (SELECT 1 FROM auth_users
            WHERE id=:F AND role='user' AND username=:beforeLogin COLLATE BINARY)
AND ((SELECT display_username FROM account_profiles WHERE user_id=:F) IS :beforeDisplay)
AND EXISTS (SELECT 1 FROM auth_users
            WHERE id=:D AND role='user' AND username='destinyrr' COLLATE BINARY)
AND ((SELECT display_username FROM account_profiles WHERE user_id=:D) IS :destinyDisplay)
AND NOT EXISTS (SELECT 1 FROM auth_users
                WHERE username COLLATE NOCASE IN ('provest','provestx') AND id<>:F)
AND NOT EXISTS (SELECT 1 FROM account_profiles
                WHERE display_username='Provestx' COLLATE NOCASE AND user_id<>:F)
AND NOT EXISTS (SELECT 1 FROM legacy_owner_operations
                WHERE route='owner_activation' AND binding_revision=:bindingRevision)
AND NOT EXISTS (SELECT 1 FROM account_lifecycle
                WHERE user_id IN (:F,:D) AND state<>'active')
```

此外分别断言两个 profile 的存在性等于记录值、没有同 operation ID 的不同 hash、账号 schema 与唯一性约束准确、没有已知 owner 冲突。当前开发激活器已有名称/owner/revision CAS；生产适配还须加入上述存在性、lifecycle、维护版本及 schema 前提，不能解除其开发限制后直接运行。

## 正向事务及跨资源顺序

1. 固定源码/DDL/参数/hash 和回退包。维护 fence 必须覆盖注册与登录，不以共享租约代替。真实 schema 迁移仍须单独审阅；旧迁移器的严格表结构不能直接加入 display 列。SQL 0010 尚未注册，不能推定生产已有这些表。
2. bridge 仍不准入，所有 Worker 实例在已核验 fence 版本。一次 D1.batch 按 `cloud/access/legacy-owner.ts#activateLegacyOwnerBridge` 的六条顺序执行：winning operation INSERT → F 登录 CAS 改 `provestx` → F 独立 profile 上写 `Provestx` → 固定 legacy owner 单例 → 精确成功审计 → 末端强制断言。任一约束、忽略写入或审计缺失整批回滚。
3. operation 的 actor 是 `legacy:admin`、route 是 `owner_activation`，回执携带 F/D、绑定 revision、结果名字及 requestHash。记录 audit 的 14 个安全元数据字段；审计 target 是 F UUID，targetRevision 为绑定 revision，无私人正文或凭据。最终断言 owner 单例全字段、无 native owner、F/D/profile 逐字结果及准确审计。
4. 回读完整 operation/hash/回执/审计及结果状态后，启用经审阅的生产装配、绑定相同 revision 和稳定 UUID name policy，再在 fence 内验证旧 `admin` 路径与新 `provest` 别名。只有从 `provest` 使用原 Secret 验证器重新登录生成的 v2 NULL-user admin 会话，才同批登记准确 token hash 与新 revision。旧 cookie、现存 admin 会话与从 `admin` 新登录的会话均不自动取得 owner。关闭登录的 fence 内若需 fresh 登录验证，必须另行审阅仅服务端运维探针准入，绑定准确 operation/fence/deployment 版本；不能用用户名、query 或环境 flag 绕过。没有该受控通道只能做离线元数据核验，不能宣称完成关闭 fence 内的登录验收。
5. 多实例准入、数据库结果及审计验证一致才解除 fence。数据库与 Worker 配置没有跨资源原子提交；任一步不明时保留 fence，读持久证据，不创建新账号、不抢占用户名、不重新授予权限。

SQL 的 UPDATE 列仅 `auth_users.username`；profile 使用独立表。UUID、`password_hash`、Secret、原生角色、D 的数据库显示、私人数据和原生会话不作迁移。原普通 F 不获平台 owner。旧管理主体仍 NULL-user，不制造 UUID。密码重置保护与新增 business/owner 角色必须在同一部署版本生效。

响应丢失：先按 `(legacy:admin,owner_activation,operationId)` 读不可变证据，严格比对 hash/绑定/当前状态。存在且匹配才恢复成功；同 ID 不同内容拒绝。审计和 operation 的 immutable triggers 会拒绝对旧主键重复 INSERT，禁止绕过它们来“重试”；只有确认无持久 operation 后才能发原事务。配置未启用不能把数据库提交结果说成完整上线成功。

## 两阶段回退事务规格

以下是尚未实现、需单独审批的生产适配。先在所有实例关闭 bridge 准入，保持 durable 维护 fence，阻断 alias/enrollment/任免和业务写入；单个进程 WeakMap unbind 不等于全局 fence。采用新的 `rollbackOperationId`、新 `rollbackPlanRevision` 及两个规范请求 hash `H1/H2`，route 分别为 `owner_rollback_revoke`、`owner_rollback`。SQL 0010 的 route 无枚举 CHECK；不能复用正向 operationId，retired binding revision 永不复用。

H1/H2 各自绑定 phase、回退 operationId/plan revision、forward operationId/hash、准确旧绑定 R/F/D/E、before/after/profile 行存在性、authority 元数据和 fence 配置版本。每阶段先读其 `(actor,route,operationId)`；同 hash/严格 receipt/准确 immutable audit 一致才回读成功，不重复 INSERT。不同内容拒绝。维护版本必须由未来适配在每个敏感事务同批冻结，当前 SQL 0010 尚无 fence 表，不能用环境字符串作已实现保证。

令 G1/G2 为对应新 operation 的**所有字段**等值谓词：

```sql
actor_subject='legacy:admin'
AND route=:phaseRoute
AND operation_id=:rollbackOperationId
AND request_hash=:phaseRequestHash
AND binding_revision=:bindingRevision
AND receipt=:phaseEnvelope
AND created_at=:phaseCreatedAt
```

`phaseEnvelope` 使用固定 canonical JSON，包含准确结果回执和 14 字段 audit event；audit event 先用 strict codec 验证。这里的 G1/G2 是需逐条展开的 SQL 模板谓词，不是运行时隐含权限。

**阶段 1：持久撤销 enrollment。** Winning INSERT 先冻结准确 forward operation/hash/envelope、当前完整旧绑定、无 native owner、维护版本、H1/receipt 与未使用的新回退操作；随后：

```sql
DELETE FROM legacy_owner_sessions
 WHERE binding_revision=:bindingRevision
   AND EXISTS (SELECT 1 FROM legacy_owner_operations WHERE G1);
```

追加新 `legacy_owner_audit`：action=`owner_activation`、phase=`succeeded`、reason=`OWNER_ROLLBACK_REVOKED`、actor=`legacy:admin`、bindingRevision=被退役 R、requestId=回退 operationId、targetKind=`account`、targetId/targetOwner=F、targetRevision=新 rollbackPlanRevision、page/purpose=NULL。末端强制断言 R enrollment 为零、准确 G1/审计存在，否则使用条件重复 INSERT 触发 immutable/唯一约束 ABORT 全批。该阶段单独 COMMIT 并回读。

阶段 1 不删除 `auth_sessions`；旧会话失去 enrollment 后只保留原 legacy 能力。阶段 2 即使姓名 CAS 失败，已撤销 enrollment 也不会随着第二批回滚而恢复。禁止通过复制 Secret、重签会话或重新插入旧 enrollment 回退。

**阶段 2：准确恢复名称与移除绑定。** 阶段 1 已撤销 enrollment，现有 `revalidateLegacyOwner` 将拒绝后续 owner 事务。因此阶段 2 必须由获准的离线运维授权、冻结 manifest 及阶段 1 持久回执执行，不能使用失效 owner 会话、临时重新 enroll 或新增公开 rollback HTTP 路由。 Winning G2 必须冻结阶段 1 的准确持久回执/审计、forward 历史及维护版本，并同时断言：

- platform_legacy_owner 仍为 singleton=1/subject=legacy:admin/R/alias_enabled=1/F/D/E；native owner 表为空。
- F 仍为 role=user、username=`provestx` BINARY、profile=`Provestx` BINARY；D 原登录/profile 值及行存在性不变，F/D 未停用。
- `beforeLogin` 和原 `beforeDisplay` 的 NOCASE 占用者只有 F 或无人；R enrollment 为空。
- grants/revisions 等 authority 元数据与 manifest 相同；没有该绑定的后续任免或业务写入。存在后续变化或配置多义时停止自动回退，保持 fence，提交新的准确恢复计划。

下列 SQL 均展开 G2，并绑定同一个完整 phaseEnvelope；profileExists 分支由固定 manifest 决定：

```sql
UPDATE auth_users SET username=:beforeLogin
 WHERE id=:F AND role='user' AND username='provestx' COLLATE BINARY
   AND EXISTS (SELECT 1 FROM legacy_owner_operations WHERE G2);

-- beforeProfileExists=1：
UPDATE account_profiles SET display_username=:beforeDisplay
 WHERE user_id=:F AND display_username='Provestx' COLLATE BINARY
   AND EXISTS (SELECT 1 FROM legacy_owner_operations WHERE G2);
-- beforeProfileExists=0 时改为 DELETE 命中同一准确 Provestx 行。

DELETE FROM platform_legacy_owner
 WHERE singleton=1 AND subject='legacy:admin' AND revision=:bindingRevision
   AND alias_enabled=1 AND former_account_id=:F AND destiny_account_id=:D
   AND evidence_ref=:evidenceRef
   AND EXISTS (SELECT 1 FROM legacy_owner_operations WHERE G2);
```

追加新 audit：与阶段 1 同形状，reason=`OWNER_ROLLBACK`，新 eventId；action 仍为 `owner_activation`，没有新增不兼容的 action 枚举。保留正向审计，不能更新为失败或匿名 actor。末端确认 G2/完整审计、两 owner 表为空、R enrollment 为零、F 登录/profile 值及物理行存在性准确回到 before、D/authority 未改；任何零行或忽略写入须触发条件重复 INSERT 强制整批 ABORT，不能依靠 SELECT 返回值回滚。失败不撤销已提交的阶段 1。

两个阶段及配置持久回读通过后，在 fence 内恢复原准入版本，验证原普通 F 登录和旧 `admin` 恢复路径，再解除 fence。审计、activation/rollback operation、普通账号、私人快照、课件、原生会话和其他角色全部保留；不逆写密码或 Secret，不删除表、索引或 retired revision 历史。重新激活另用新 revision、新 operation，并重新验证密码登记新会话。

## 当前剩余条件

Stage5已实现并验证**隔离开发**维护 fence、合成完整备份/独立D1恢复及两阶段 rollback executor；结果、精确提交和边界见后续报告。真实 F/D 身份证据、生产 schema/资源清单、生产维护准入/完整写入口、跨资源受控备份/恢复、生产 provider/装配、生产部署及窗口批准仍未取得。本文件不能授权真实执行；未对真实账号/权限/数据实施步骤，未调用付费模型或新增资源。
