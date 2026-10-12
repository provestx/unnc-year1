<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 开发候选 · 契约兼容修订 6

后续[Stage5离线契约与验收](stage5-release-preparation-validation.md)增加服务器内部维护/备份/回退端口，不新增公共HTTP管理端点或修改本修订wire DTO。运行 `d8afec5`、定向测试修正 `9d56f40` 的职责与唯一SQL0011所有权以该报告为准；下列Stage4来源保留为历史依据。

运行代码 `38a7868433585e0ac32c339c31211b17fa1172ae`、固定联合测试 `2abce3b6202369b11d6ee12d2d0148e4f796aabb`；`CONTRACT_VERSION=unnc-stage2-v1` 保持，`CONTRACT_REVISION=6`，产品 1.0 尚未发布。本修订承接[修订 5](stage2-contract-revision5.md)，实际闭环和证据见[本批报告](stage4-development-integration-validation.md)。

## 身份与管理接缝

`TrustedPrincipal` 新增有条件可信分支 `LegacyOwnerPrincipal`：`kind=legacy_admin,accountId=null,dataOwner=legacy:admin,username=Provest,role=platform_owner,grantRevision=lo:<bindingRevision>`；能力只有 `business:manage/business:body:read/platform:admins:assign`。这不是原生 UUID，不进入 self/exact-version 的材料、课程、任务或私人学习适配。只有 `/me`、platform 和 audited-business 精确路由允许该主体；客户端传入同形状对象仍不可信。

`AccessIdentityPort.revalidateLegacyOwner/legacyOwnerTransactionChecks` 冻结准确 token hash、NULL-user admin 会话、enrollment 创建时间与绑定 revision、有效期及完整 owner/name mapping。`revalidateBusiness` 支持原生管理员及该 legacy owner，供独立正文审计使用；原生 UUID 的权限/FK/审计 codec 保留。任免走严格原 wire requestHash 和目标 grantRevision CAS，绑定 revision 在持久回执和审计中另行核对；停用目标不能查询或通过手填 UUID 任免。新增特权角色仍撤销此前密码重置票，不能继承旧私人范围。

激活仅显式服务内部开发 helper；原生 F 改名不换 UUID/密码，destiny 特殊显示仍按稳定 ID 投影。`provest` 大小写变体转原 admin Secret verifier，仅重新成功验证的该入口 v2 会话同批登记 owner；旧 cookie、旧 v2 admin 或从 `admin` 新登录均不自动提升。数据库行、环境 flag 或用户名不赋权。只有服务端绑定的隔离 loopback DB 对象能启用桥接，无生产 HTTP 激活/停用 endpoint。

## 材料生命周期公共接口

路径前缀 `/api/local/v2`，均 authenticated/self，并要求原生可信 UUID 和本人范围；写操作另要求 `own:uploads:write`。同源/CSRF、private/no-store、Vary Cookie、严格 query/schema 和 64 KiB 写正文上限继续生效。

| method/path | 严格输入 | 响应 |
| --- | --- | --- |
| GET `/materials/lifecycle?materialVersionId=<UUID>` | 仅此 query、无重复键 | `{contractVersion,lifecycle}` |
| GET `/materials/trash` | 无 query | `{contractVersion,materials}`，本人回收站视图数组 |
| POST `/materials/withdraw` | `{contractVersion,operationId,materialVersionId,expectedRevision}` | `{contractVersion,operationId,requestHash,action,material}` |
| POST `/materials/restore` | 同上 | 同上，action=`restore` |

`expectedRevision` 为 UUID/null；初次无 lifecycle 行使用 null。内部严格 parser 移除 wire `contractVersion`，requestHash 为 canonical `{ownerId:可信UUID,action,input}` 的 SHA256；客户端不能指定 owner、时钟、receipt 集合、存储键或共享判定。回执不是 learning 的 `{receipt}` 包装，客户端按准确 action/op/hash/version 验证再读本人当前状态。相同 operation/hash 可恢复；改内容复用 op 为 409；未知回执保持原请求、锁住编辑并重试，不创造新操作。

`MaterialLifecycleView` 严格字段为 `materialVersionId,revision,state,receiptIds,withdrawnAt,retentionUntil,canRestore,sharedMaterial,otherActiveReferences,permanentCleanupRequiresConfirmation:true`。receiptIds 去重且至多1000；state=`active|withdrawn`，sharedMaterial=`retain|trash_restore_only`，otherActiveReferences 为非负整数/null。withdrawn 必有 revision/收据及准确30日区间；active 无回收时间且 canRestore=false。只有可靠证明其他有效引用为0时才可标 trash_restore_only；不明引用=null/retain。它是操作时引用快照，不是下载授权或净化证明。

撤回捕获并撤销本人同版本**所有当前已提交有效收据**，不涉及他人原件、净页、初始题或贡献者持久行。恢复只恢复该墓碑捕获的收据，核对 payload/撤销时间、本人原件实际 bytes/hash/media/版本/所有权，且必须早于 exclusive 30 日到期；数据库真实时钟参与末次事务检查，不能靠客户端或测试 app 时钟延长。其他独立撤销的收据不会复活。RECLAIMED=410、REVISION_CONFLICT=409；服务不删任何存储对象，永久清理须另行批准。

## 贡献者与私人学习资格

`SharedContributor` 为严格 union：正常 `{accountId:UUID,displayName:string}` 或匿名 `{deleted:true}`。正常显示保留大小写、最大200；匿名响应中没有旧 ID/名字字段。服务端可信停用状态动态投影所有确认路径（包括旧 operation replay）、本人材料库及显示，不能只隐藏 DOM。`deactivateSyntheticAccount` 是显式合成 UUID allowlist 内部 helper，撤销该账号会话/reset ticket，保留稳定账号和私人数据；没有生产删号 API，完整注销政策仍待审阅。

`MaterialPort.learningSourceRevision` 是服务端可选接缝，读取当前 active lifecycle UUID/null，不接受 HTTP 输入。可靠 source fingerprint 在非空资格 revision 时纳入该值；无 lifecycle 的旧 fingerprint 保持字节兼容。`VerifiedSource` 持久 DTO 新增可选 `qualificationRevision:UUID`，D1 commit guard 冻结当前 scope 状态和 revision。撤回再恢复即使收据 payload 完全相同，也不能让旧异步评分或旧写操作通过。

恢复后当前可靠题内容仍相同的旧本人会话可返回可选 `readOnly:true`；原答案保留并可归档，界面禁用修改/批改。只有旧 epoch 变化可走该历史读分支；收据、proof 或题正文不可靠仍拒绝。相同选题重新开新练习取得新 source fingerprint，能正常保存和模拟批改。`readOnly` 是响应属性，不写入历史会话或授予共享范围。

确认事务在最后 D1.batch 同时冻结准确原生会话与 lifecycle 状态/revision；prepared confirmation、任务、版本、初始题、贡献者、收据和操作证据不能绕过撤回而重新授予资格。原件下载也在读取实际 bytes 前后重新核对正式收据；暂存原件仍按本人 intake 规则。

## 唯一迁移与装配负责人

共享迁移提案 `cloud/migrations/stage3-drafts/0010-owner-material-lifecycle.sql` 新增：platform_legacy_owner、legacy_owner_sessions、legacy_owner_operations、legacy_owner_audit、account_lifecycle、material_lifecycle、material_lifecycle_operations；包含双向 owner 互斥、一次激活 revision、旧 owner 操作/审计不可变触发器及引用索引。SQL 0009 不变；0009/0010 都未注册，只有一次性开发 fixture 应用。

`createStage2Runtime` 显式接收 `legacyOwnerBridge/accountLifecycle`，`createStage2Modules` 显式 `materialLifecycle`；默认旧装配不查新表或授予新能力。preview `--lifecycle` 接入真实 auth 表单、同一 DB/identity 和 React 材料回收站，仍全是合成身份/内容/模型。生产包另见[身份方案](stage4-production-identity-plan.md)。

公共契约、认证/路由、入口、SQL 提案、proof/预算/出站及 D1 组合由唯一集成负责人修改；后续账号实现仅改 `cloud/access/legacy-owner.ts`、`lib/access/legacy-owner.ts`、其模块测试与说明，材料实现仅改 `cloud/materials/lifecycle.ts`、`lib/materials/lifecycle.ts`、其模块测试与说明，UI 实现仅改对应 panel/client/test。新增迁移或入口需求提交精确 SQL/端口给集成负责人，其他分支不直接写共享入口或 migration。真实模型、生产改名/授权/迁移/部署和物理清理保持关闭。
