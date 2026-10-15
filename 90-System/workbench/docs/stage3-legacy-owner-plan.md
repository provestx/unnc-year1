<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 旧管理员稳定主体：开发桥接与生产审阅方案

本批从 `122a2993bc84e5f201026706e7091245b55478fc` 开发基线继续。新增独立模块 `cloud/access/legacy-owner.ts`、`lib/access/legacy-owner.ts`，只在开发数据库及合成身份上验证。共享契约、认证入口、授权路由、正文审计、会话登记及迁移提案由主集成者统一接线。本文件不是生产执行批准，不查询真实账号或 Secret，不执行生产改名、授权、迁移或部署。

## 身份与范围

旧 Secret 管理员继续是固定主体 `legacy:admin`；会话仍为 `role=admin,user_id=NULL`，不制造 UUID、不复制密码 hash、不把普通 provest 提升为 owner。经明确绑定的原普通 provest 保留原 UUID，仅在获准的开发激活事务中改为登录 `provestx`、显示 `Provestx`。指定 destinyrr 保留原 UUID、ASCII 登录和存储 profile；`⁺destinyRR₊` 仅通过已有稳定 ID 名字策略投影。

新的 owner principal 为 `kind=legacy_admin,accountId=NULL,dataOwner=legacy:admin,username=Provest,role=platform_owner,grantRevision=lo:<bindingRevision>`。能力仅为 `business:manage`、`business:body:read`、`platform:admins:assign`。不给 UUID 私人学习、上传、材料自有范围，不复制原 admin 的私人资料给新增管理员。旧未绑定 legacy principal 仍为空能力。

授权入口必须按主体和路由范围共同裁决。`capability=authenticated` 不能单独放行 legacy owner；`self`、`exact-version` 及 UUID loader 继续只接 native account。网站正文管理使用专用审计，不能借平台 owner 能力直接读取私人学习服务。

## 显式装配与重新登录

服务端显式调用 `bindLegacyOwnerBridge(db,{mode:"isolated-development",bindingRevision,formerProvestAccountId,destinyAccountId,evidenceRef})`，绑定准确的数据库对象。主集成者必须先验证隔离开发环境与 loopback 来源。数据库行、用户名、环境字符串和客户端请求都不能自行启用 bridge；复制 DB/env 对象不继承 WeakMap 绑定。`unbindLegacyOwnerBridge` 撤销当前进程准入，保留已有数据和审计。

`readLegacyOwnerBinding` 在同一查询中核对 native/legacy 全局 owner 数、所有绑定字段、原普通账号已释放 `provest` 并是 `provestx/Provestx`、destiny 登录和 ASCII profile 一致。缺少配置不启用；配置与数据不符、双 owner 或 schema 缺失均拒绝。`resolveLegacyOwnerLogin` 仅把确切 ASCII `provest` 大小写变体转到原 `admin` Secret 验证器，不回退尝试普通账号密码。

只有重新从 `provest` 别名验证密码并由主集成者在 `issueSession` 同批登记的 v2 NULL-user admin 会话可获得 owner。专用 `legacy_owner_sessions(token_hash,binding_revision,created_at)` 引用原 `auth_sessions`，随会话删除撤销。激活不会把现存 v2 admin 会话自动登记；旧签名 cookie 永远保留旧身份。旧 `admin` 登录保留恢复原 legacy 能力，重新从该入口登录也不登记 owner；两个名字共享原 `admin` 失败 rate key，防止别名放大猜测预算。Secret 保留原值。

## 共享迁移清单：主集成者所有

- `platform_legacy_owner`：固定主体 `legacy:admin` 的单例、绑定 revision、别名准入、两个稳定 UUID 和 evidence reference。
- 原 `platform_owner` 与上述表的双向 INSERT/UPDATE 互斥触发器；两类 authority reader 和事务仍检查总 owner 数。触发器不自动修复既有冲突。
- `legacy_owner_sessions`：准确会话 hash 的 owner enrollment，严格绑定当前 revision；原账号、会话及 UUID FK 不放宽。
- `legacy_owner_operations`：固定 actor `legacy:admin`，按 actor/route/operation ID 唯一，保存请求 hash、绑定 revision、严格 JSON 回执及时间；另加 partial UNIQUE INDEX `legacy_owner_activation_revision(binding_revision) WHERE route='owner_activation'`，同一绑定只能有一次激活历史。
- `legacy_owner_audit`：独立固定 actor，保留 request/action/phase、绑定 revision 和目标元数据。不得把已认证 legacy actor 写成旧 UUID 审计的匿名 `actor_id=NULL`。

模块导出 `legacyOwnerAuditColumns/Insert/RowMatches` 供正文审计复用。专用表需要不可变审计策略；本模块不提供删除审计、任意主体 owner bootstrap、生产 schema 执行器或 HTTP 激活入口。

新审计的 target ID 只接受 UUID/null，不复制旧密码重置的 slug 兼容例外；revision 只接受有限 metadata 符号，reason 只接受大写安全代码，时间必须为有效的毫秒 UTC ISO。正文、token、hash 和文件路径均不能写入这些字段。

## 开发激活、任免与恢复

`activateLegacyOwnerBridge(db,plan)` 只处理初次空 owner 的激活 CAS：确认旧登录/profile、目标名占用、destiny 原 profile 和两个稳定 ID；记录 winning operation；同批改原普通账号登录/profile、写固定 owner 绑定、保存准确审计和回执。末端强制约束失败确保被忽略的 profile、绑定或审计写入整体回滚。UUID、hash、会话、其他账号角色及私人快照不改。

相同 operation ID/hash 回读同一完整回执和审计；同 ID 不同内容拒绝。退役的绑定 revision 不能用于新的激活 operation，防止删除后重建使旧 enrollment 恢复 owner。重新启用必须用新 revision、新 operation，并重新验证密码登记新会话。激活不执行既有 owner 的替换或转移。

`createLegacyOwnerGrantManager` 只接受可信身份端口的 `revalidateLegacyOwner` 和 `legacyOwnerTransactionChecks`。准确会话、enrollment、绑定、无 native owner、已释放登录名及目标授权 CAS 条件直接并入 operation INSERT 的 winning gate；不能仅预检或在 batch 结束后检查 SELECT 返回值。所有授权变更、重置票撤销和审计写入均依赖 winning operation，末端断言缺失会强制整批回滚。重试回执也核对持久 binding revision 与准确审计。

主集成者负责最终 HTTP/CSRF/WeakMap 身份、入口显示及正文访问的联合测试。独立模块测试只证明本模块的合成 SQLite/D1 事务性质，不代替最终组合验收。

## 生产审阅与回退，仍待具体批准

1. 只读核实真实两个稳定 UUID、当前登录/profile、目标名占用者及 owner 状态；不读密码、Secret、答案或原件。缺乏唯一可信证据时停止，不猜 ID。
2. 提交固定源码、DDL、非秘密绑定版本、准确 before/after、操作 ID/hash、维护 fence、备份恢复证据和窗口供批准。共享租约不能替代注册/登录写入 fence。
3. 在批准的维护 fence 内原子提交普通改名、固定主体绑定、审计和回执，再启用对应非秘密代码/绑定版本；数据库和 Worker 配置不是跨资源原子事务。原 hash 和 Secret 不改。
4. 响应丢失先读持久回执，再用原 operation ID 重试。数据库已提交而代码启用失败时保留 fence，不抢占登录或重建账号。
5. 回退先撤销 bridge 准入和 enrollment，再按已记录 before/after 与版本作新的 CAS 恢复计划；保留旧 `admin` 恢复路径及所有历史审计。目标名被占用、已产生后续数据或外部配置改变时停止自动逆写。

生产执行器、真实身份绑定、部署、owner 旋转及带新 revision 的跨资源回退尚未授权执行。真实模型保持关闭；本模块不调用模型或增加付费资源。
