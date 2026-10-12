<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 2 A：身份、任务事务与正文审计交付

基线 `b936329f0238c7a6f011c9bcb36f6c73151353ae`，独立分支 `codex/stage2-a-auth`。仅实现 A 模块和合成验证；未注册公共路由、创建迁移、填真实 owner/旧主人映射、修改真实权限、发布或调用模型。共享契约仍为 unnc-stage2-v1。

## 集成顺序与必须核准的接口接缝

1. 协调者统一生成 0006–0008，保留 0001–0005 旧列/约束与真实记录。下方列出的新增字段只是设计输入，没有生产 SQL。新授权/保护表缺失时拒绝，不回退旧 admin 万能权限。
2. 建立 createIdentityPort，所有 v2 请求先精确路由与 authorizeStage2Request，再读实际限额内的 body。一般 JSON 声明长度预检 64 KiB；确认路由为 2 MiB，覆盖 30 项完整/JSON 逃逸输入。B 实际流计数必须使用 stage2BodyLimit(route) 的同一上限；multipart 实际文件仍为 20 MiB。不能把 v2 管理角色送入旧 handler 的固定 admin scope。
3. 调用 createGrantManager、createTaskConfirmationPort、createAdminAuditPort；BodyReaderPort 使用 createBodyReaderRegistry 注册 B 课件 reader 和显式资源映射 reader。production 不导入 synthetic fixtures。
4. 先验证迁移和端口再装配 UI/HTTP；只有完整 schema 就绪后才能启用 STAGE2_ACCESS_ENABLED。重置保护即使 flag 关闭也依赖新保护/审计表，因此 A 包不能裸部署旧数据库。

任免 expectedRevision 是目标账号的授权版本，不是 owner 自己的版本。当前契约没有管理员账号列表接口，AdminAssignmentView 接收服务端查证的 selectedTarget；若需要账号目录新接口，请由协调者统一扩契约。任免事务只改管理员能力，不提供 owner bootstrap/转移或真实数据授权。

## A → B 任务确认计划

createTaskConfirmationPort(env, identity, {readOwnData?, now?}) 实现 TaskConfirmationPort，同时提供服务端组装助手 gate、winningGate、committedCondition、save。readOwnData 的参数是可信 actor UUID；只能返回本人任务快照及核验的课程目录。默认适配只读取该 UUID 的 user_workbench_snapshots，绝不读取 personal 或全局旧任务缓存。

prepare(principal, operationId, serverRequestHash, selectedTasks, courseId, materialVersionId) 只读，不提交或外呼。严格校验 UUID、hash、30 任务上限、重复 draft UUID（大小写等价）和已解决截止；具体 excerpt/候选课程真实性仍由 B 的 DraftValidationPort 验证。任务 ID 为 site_<operation UUID>_<draftTask UUID>，不会覆盖旧任务 ID。

每个 plan 由私有 WeakMap 绑定，冻结对象和 SQL bindings；客户端构造或复制的 plan 不能用于 gate/verify。服务端 requestHash 是 B 对完整已严格解析确认请求计算的 canonical JSON SHA-256，不接受客户端 hash。

```ts
const taskPort = createTaskConfirmationPort(env, identity, {readOwnData});
const plan = await taskPort.prepare(actor, operationId, requestHash,
  selectedTasks, courseId, materialVersionId);
// prerequisite 只能来自 B 服务端固定 SQL 和绑定参数，不能来自请求正文。
// 必须检查 intake owner/state/revision/attempt、draftRevision、原件可用等。
const taskGate = taskPort.gate(plan, intakeAndDraftPredicate);
const won = taskPort.winningGate(plan);
const applied = taskPort.committedCondition(plan);
await env.DB.batch([
  bind(taskGate),
  // 新课程/版本可能是 task links 的 FK 目标：先用 won gate 插入。
  // 此处所有正式写均须绑定相同 owner/operation/hash 并受 won 控制。
  ...materialVersionWrites(won),
  ...plan.statements.map(bind),
  // 其余 receipt/contributor/intake/task links 回执受 applied 控制。
  ...confirmationWrites(applied),
]);
await taskPort.verify(plan);
// B 再完整回读匹配 ConfirmationReceipt，不能只看 batch success 或 committed。
```

这是服务端参数化计划的组装示意，bind/materialVersionWrites/confirmationWrites 由 B 实现；不应向浏览器返回 plan 或内部 gate。原子调用必须覆盖 B 的全部确认状态，不能调用 save 后另写 intake。

gate 使用 account_access_operations 的专属内部 route `/api/local/v2/intake/confirm/task-gate`（不是 HTTP 白名单接口），绑定 actor、operation、hash、课程/版本和旧/新任务状态 revision。协调者需把此 gate 接到 B 的 intake/draft CAS 前置条件。所有 A 写依赖 gate；CAS、正文、证据或回执出现静默零行时，同 batch 内 NOT NULL 约束断言使整批回滚。断言检查分组，每 10 草稿一组，保留 30 上限；30 草稿为 66 条 A 语句、单条最多 86 绑定，避免 D1 参数限制。B 还须核自己的总语句数与限额。

状态继续使用 workbench_snapshot 的 site-tasks:<UUID> 行；确认计划回执使用独立 site-task-confirm-op:<UUID>:<operation> 行，避免与普通 tasks/save 的 site-task-op 回执撞 namespace。正常保存调用 taskPort.save：可信 UUID、own:tasks:write、现有 CAS/回执；不碰旧队列、Notion 或练习。

确认响应丢失时，B 优先按 actor+route+operation 回读已有完整确认回执，返回原结果，不重备 plan 或重发任务。verify 核 owner/hash/taskIds、正文及绑定 draft/版本/证据的不可变回执；不能把传输成功算保存。

读取接缝：原 /api/local/data 的普通账号分支仍只读 user_workbench_snapshots，公共入口尚未装配新网站任务。协调者需在启用的新账号读取投影中调用 overlaySiteTasks(env, ownData, await identity.taskScope(actor))（provided 来源），同时补 B 的稳定课程元数据。否则 v2 保存成功后旧 snapshot GET 不会自动显示新状态。此整合不得给旧个人作答或 Notion 操作放行。

## 正文审计与 UI 装配

createAdminAuditPort({db, identity}).read 在 describe 元数据后、read 正文前持久记录 approved；失败或零行及回读不一致不读正文。读取结果另记 succeeded/failed，结果审计失败不返回正文。权限在批准后、正文读完及结果审计后重查，角色变化即拒绝。净页支持严格 PDF/JSON/文本及经 magic 校验的 PNG/JPEG；图片只允许 material_clean_page，拒绝 SVG/HTML、重定向和原件回退。返回私有 no-store/Vary Cookie/nosniff 响应，只给不可还原审计事件引用。

handleAdminBodyRequest 是待挂载的精确 /api/local/v2/admin/body handler；拒绝也写 metadata-only 审计，任何 JSON 消费前完成路由、身份、Origin/CSRF 和大小检查。所有未知/多余字段拒绝，错误不含正文、凭据、对象 key 或账户存在性细节。

createMappedLegacyBodyReader 的 LegacyBodyMapPort 必须由服务端显式资源 UUID → 可信 task key/session ID、owner、证据引用、来源与窗口适配提供；无映射为空，没有 admin/global/personal fallback。describe 不读 payload；read 重新核对映射和元数据。该适配也可映射新 UUID 主人的 site_ 任务，不能把一个 legacy_scope 的归属映射当成全表读取资格。

AdminBodyView 注入 audited readBody transport，默认禁用；显示管理范围与审计披露，选择目的并确认后才请求。AdminAssignmentView 注入 assign transport 和已查证 selectedTarget，只有 platform_owner 的任免能力显示可操作；目标/账号/授权变化替换内存作用域。AccountTasksView 注入可信 me principal 与 CSRF，使用 /v2/tasks/save，按 actor/grantRevision 重置编辑与重试内存；旧 TasksView 无新增 transport 时维持旧禁写边界。卸载/切账号取消请求并屏蔽晚返回的旧 onChanged。

## 协调者统一迁移的附加字段需求

- 身份表详细需求见下方。account_grant_state 是 CAS/即时撤权所需的新增辅助表，须由协调者核准纳入 0006，未自行写迁移。
- account_admin_audit 固定 14 字段，以 audit-events.mjs/d.mts 为准，action 为 body_read/administrator_assignment/password_reset，phase 为 approved/denied/succeeded/failed。内部旧密码重置目标允许可信数据库中的稳定 slug ID；新 API 的目标仍严格 UUID。审计不得包含正文、密码、token、原件路径/key。
- account_access_operations 的主键 (actor_id,route,operation_id)，receipt 为不透明私人 JSON；保留任免与 task-gate 独立 route。不能清理仍被正式回执引用的操作行。
- material_task_links 要求 (owner_id,task_id,material_version_id) 主键，另有 draft_task_id、evidence_json。evidence_json 是 {version:1,sources,deadline,kind}，记录明确的 source/proposed/none 截止性质，正文在 account_task_content。B 的版本必须在同事务内先于 FK links 创建，完整确认最后回读。

## 验证证据和剩余边界

Node v24.19.0，npm 11.9.0；现有工作树依赖缺 @noble/hashes，故只在 A worktree 按未改 lockfile 执行一次 npm ci（792 包）。package-lock SHA-256 `8f57a691897962cba57cc06a3329dc7fe47a7c897073f75f2e869c907bb5be3c`。

测试分层：新身份/任免包含真实 D1（最终数量见下）、新任务 56（28 实际本地 Miniflare D1）、新正文审计 51（7 实际 workerd/D1）、新重置与既有定向重置共 79（其中 15 实际 workerd/D1）。各测试合成用户/非持久数据库/loopback/无外呼，完整最终命令和计数以 draft PR/交付消息为准；它们不等于 B 确认编排、统一迁移或生产验收。

尚需协调者：统一迁移正向/重复/回滚与旧结构保护，实际跨模块确认及业务正文注册，公共 HTTP/页面挂载，B+D1 联合故障与恢复，Safari 和获准真实部署。没有真实用户登录、owner bootstrap、权限修改、生产数据库操作或付费调用。

## 身份与任免接口细节


`createIdentityPort(env, { legacyRole })` 返回 `AccessIdentityPort`。`legacyRole` 可传旧服务端签名校验器，默认拒绝未版本化旧 Cookie。`resolve` 只读取可信会话；`revalidate(principal, capability?)` 再次认证同一请求并读取当前授权，返回新的 `AccountPrincipal`。principal 必须由同一 adapter 的 resolve/revalidate 登记，复制客户端 JSON 不能授权。token 与 Request 只存在内部 WeakMap，返回值没有 token。

入口先调用 `authorizeStage2Request(request, identity)`，再读 body。revalidate 只读会话，不刷新 last_seen，确保 Task.prepare 无写；initial resolve 保留原会话刷新。它精确检查契约路由、当前 UUID 能力、Origin、CSRF 与声明长度；返回 `{route, principal}`。上传仍需在实际流式读取时累计限额，未知 Content-Length 不等于无限制。一般 JSON 预检 64 KiB，intake/confirm 预检 2 MiB（stage2BodyLimit）；PDF multipart 预检 21 MiB，B 的实际文件上限仍为 20 MiB。

`identity.taskScope(account)` 始终为自身 UUID；新增管理角色不会取得旧 `legacy:admin`。`verifiedLegacyOwner(db, identity, principal, {legacyScope, writerSource, createdAt})` 仅供带可信来源与时间的具体旧记录读取，必须匹配人工核实映射；不会改新写入 scope。legacyScope 使用旧存储的 `admin` 或 `personal`，不是客户端声明。

`createGrantManager(db, identity).assign(principal, strictInput)` 处理管理员任免；唯一 owner 来源是 platform_owner 单例。expectedRevision 是目标账号的 grantRevision。仅修改 business:manage、business:body:read；不能任命 owner 或修改 owner。actor 与 route+operationId 的唯一回执先作 CAS gate，每项写入依赖 gate/目标状态；最后断言目标状态、两项能力及完整审计，缺失则故意触发回执主键冲突，使整个 D1 batch 回滚。重放逐字段回读审计后返回原回执；不同内容复用 operationId 返回 409。requestHash 为递归字典键排序后的 JSON SHA-256。

## 统一迁移的字段输入

集成负责人生成迁移；本模块要求旧 0001–0005 表结构保持。

| 表 | 必要字段与约束 |
|---|---|
| account_profiles | user_id PK/FK auth_users.id；display_username NOT NULL，ASCII 显示值 casefold 必须等于旧 username |
| account_grant_state | user_id PK/FK；revision NOT NULL，不透明版本，字符 `[A-Za-z0-9_-]`、1–50 字符；无行且无 grant 为 ungranted |
| account_capability_grants | (user_id,capability) PK/FK；revision NOT NULL；revoked_at nullable ISO；该账户所有行 revision 与 state 相同；platform:admins:assign 不可由此表授予 |
| platform_owner | singleton INTEGER PK CHECK=1；user_id UNIQUE/FK；revision NOT NULL，格式同 state；空表，不自动种任何真实身份 |
| account_legacy_owner_map | legacy_scope PK；account_id FK；evidence_ref、revision、writer_source、valid_from、valid_until NOT NULL；窗口合法且与具体记录来源同时匹配；只由获准人工映射填充 |
| account_access_operations | (actor_id,route,operation_id) PK，均 NOT NULL；request_hash、receipt、created_at NOT NULL；assign route 固定 `/api/local/v2/admins/assign`；不得与 intake/task gate 共用 route |
| account_admin_audit | 使用 audit-events.mjs 的 14 字段：event_id PK、request_id、action、phase、actor_id、grant_revision、target_owner、target_kind、target_id、target_revision、page、purpose、reason、created_at；不可存正文、token、路径、key |

任免 grantRevision 格式 `g:<state>.o:<ownerRevision或->`。新 owner/administrator 是能力模型，旧 auth_users.role 与 auth_sessions.role 仍保持 user；撤权不依赖客户端刷新角色或旧会话中缓存的能力。任免同一事务永久清除目标所有旧重置票据；删除静默零行/缺表将整体失败。未来另获准的 owner bootstrap/旧主人映射填充也必须同步撤销此前票据，不能让旧票据在降权后复活。密码重置的保护优先于旧 role，并由 reset 模块在全链 SQL 重新校验。

`STAGE2_ACCESS_ENABLED` 默认关闭；只有迁移完成并验证后才可显式设 `true`，启用注册 batch 的独立 profile 与 /auth/me 显示字段。auth_users.username 仍为 ASCII lower-case 唯一登录键，profile 保留原输入大小写（原注册 regex 不放宽）；旧 profile 缺失显示旧小写，不猜原大小写。reset 保护模块即使 flag 关闭也依赖新保护/审计 schema，因此整个 A 包不能裸部署到旧 schema。本阶段没有开启生产 flag。

## 验证与限制

Node v24.19.0，npm 11.9.0；使用集成者依既有 lockfile 安装的依赖，没有自行修改 package/lock。`tests/stage2-access-identity.mjs` 使用实际 Node SQLite 事务与合成账户，验证身份伪造、精确路由、pre-body、CSRF/Origin、撤权、旧映射、幂等、回滚、显示大小写/登录和注册失败原子性。`tests/stage2-access-identity-d1.mjs` 使用实际本地 Miniflare D1，验证并发同操作及 audit/state/grant 的 RAISE(IGNORE) 均整批回滚；adapter 代码由 Node 调用 D1 binding，尚不是最终 Worker HTTP 入口验收。

当前 workerd 最晚支持 compatibility date `2026-05-22`，D1 测试明确采用此日期。首次用当前日 `2026-10-12` 时启动被运行时拒绝，随后修正；首次 fixture 按分号拆迁移时误拆注释，已先去掉注释再拆。两者均没有 skip 或外部服务回退。

尚需统一迁移的约束/重复执行/失败回滚、完整 Worker 路由和浏览器、跨模块确认与管理审计联合验收；没有生产数据、真实凭据、真实授权、Safari 或付费模型验收。

实际定向结果：`node --test tests/stage2-access-identity.mjs tests/stage2-access-identity-d1.mjs` 为 17/17（13 SQLite/边界 + 4 Miniflare D1），0 fail/skip，9.68 秒；`node --test tests/multiuser-accounts.mjs` 为 53/53，0 fail/skip，83.68 秒。类型检查通过；自有 TS/JS 的 ESLint、Prettier 与 git diff --check 通过。联合集成者仍需在最终提交上统一重跑受影响检查。

## 最终检查记录

- 联合受影响 Node 回归：344/344、0 fail/skip，命令 `node --test --test-concurrency=2 tests/stage2-contracts.mjs tests/site-tasks.mjs tests/preview-account.mjs tests/password-reset*.mjs tests/stage2-access-identity*.mjs tests/stage2-access-reset.mjs tests/stage2-access-reset-worker.mjs tests/stage2-access-audit.mjs tests/stage2-access-audit-worker.mjs tests/stage2-access-tasks.mjs tests/multiuser-accounts.mjs`。该批之后，仅确认字节限额与任务错误 envelope 接缝有补修，下面按最终代码补查。
- 最终身份/任免 24、任务 56、正文审计 51，逐模块全部通过；最终端口联合重跑 131/131、0 fail/skip（22.17 秒）；实际本地 D1 42 项，其余为 SQLite/边界检查。任务含即时外键顺序/回滚和 HTTP mapper 局部验证，未注册公共 handler。
- 密码重置最终 79/79（新/旧核心+旧完整+旧 Worker+新 SQLite/Worker）已由上述联合回归覆盖，纯审计 helper 后续未改行为。旧 CLI/迁移和账号/preview/site-task 回归也包含于联合命令。
- Chromium 新 UI 53/53（正文15、任务18、任免20）；旧密码重置页面16/16；旧任务页面8个检查组通过，1280/375px，Notion退役请求0、真实账号写入0。均loopback和合成资料。Safari/真实环境未执行。
- strict TypeScript、全部35个分配文件的 ESLint/Prettier、git diff --check 通过；package/lock、公共契约/入口/schema/migrations/发布配置差异为0。
- `CLOUDFLARE_DEPLOY=1 npm run build` 通过，portable profile、未发布；保留已有大chunk/动态路由静态分类提示，不称生产或新v2公共入口已上线。

独立安全复查实测修复了：prepare 会话更新时间副作用、管理员撤权后旧重置票据复活、确认 JSON 容量不足，以及任务正文/证据完整性、D1绑定数及统一错误状态码接缝。反例保留，无删断言或 skip。
