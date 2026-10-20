<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 网站管理权限移交：候选与执行前确认

基线：`8bf4ffb`，本地分支 `codex/password-reset-provest-20261020`。本轮只准备代码和隔离本地验证，没有生产账号、权限、配置、凭据或数据写入，没有运行发布、真实 AI 或真实密码操作。完整移交的具体清单尚待主线程向用户做执行前确认。

## 身份与已有实现

- `admin` 是 Secret 验证的旧身份：原生会话中的 `user_id=NULL, role=admin`，或旧签名 cookie；不是可任命的 UUID 普通账号。不能通过复制一个 `auth_users.role` 值完成安全移交。
- 目标是现有原生 `auth_users.username='provest'` 的唯一活动 UUID，继续使用本人原有凭据。`provestx` 是另一身份，不能按 GitHub 仓库所有者、显示名或历史 legacy 别名替代目标。
- 原生管理权限来自 `platform_owner` 单例和 `account_capability_grants/account_grant_state`；`auth_users.role` 仍为 `user`。owner 自动获得 `business:manage`、`business:body:read`、`platform:admins:assign`，另有所有普通账号相同的本人学习能力。
- 历史 legacy-owner bridge 可以把专门登记的 NULL-user admin 会话映射为显示名 `Provest`。它有独立 binding/enrollment/回退协议；生产原生账号模式禁用这个登录别名，不能为本次任务重新激活、改名或复用该方案。
- 仓库历史证据 `docs/evidence/owner-bind-reset-ticket-readonly-2026-10-16.json` 只证明当时存在一个原生 provest、当时尚无 owner；不是当前生产绑定的证据。本轮没有读取生产数据库。

## 精确权限清单

| 网站能力 | 现有服务端授权位置 | 本地候选 / 生产方案 |
| --- | --- | --- |
| 普通账号清单、直接重置、签发本人重置链接 | `cloud/accounts.ts` 原为 `identity.role==='admin'`；重置核心在 `cloud/password-reset.mjs` | 候选仅允许精确原生 provest UUID + 现有 owner revision + 有效原生会话；旧 admin、provestx、普通管理员全部拒绝。没有创建 owner 或扩大为全部管理员的代码。 |
| 网站维护状态与说明：读取、开关、预计恢复时间、retryAfter | `cloud/access/site-maintenance.ts` 原同时允许 legacy admin 和 native owner | 候选移除 legacy admin 的 GET/POST 权限；保留现有 native owner，写入时仍核对 owner revision 与有效会话。目标 owner 的生产绑定须先核实为 provest。 |
| 维护期间管理人员通行 | 同上原直接豁免 `identity.role==='admin'` | 候选移除旧 admin 豁免，保留现有 native owner 和已任命管理员；不扩大 smoke 身份或注册例外。 |
| 查找任免目标、任命及撤销普通管理员 | `/api/local/v2/admins/target`、`/api/local/v2/admins/assign`；`cloud/access/identity.ts`、`grants.ts`、`account-directory.ts`、`stage2-router.ts` | 已要求可信 owner 和 `platform:admins:assign`，无未绑定 admin 通用例外。确认原生 provest 已是唯一 owner 后直接继承；不复制或删除其他人的现有 grants，不允许撤销最后 owner。 |
| 查看他人学习/材料正文 | `/api/local/v2/admin/body`；`cloud/access/audit.ts`、`body-readers.ts` | 已要求可信 `business:body:read`，按实际目标和用途留审计；审计失败不返回正文。provest owner 已派生此能力；保留已任命管理员原权限，不把学习资料归属改为 provest。 |
| 后台入口、状态与管理信息显示 | `app/page.tsx`、`app/account/*`、`app/admin/*` | 主集成任务负责共享 UI。本候选只改密码重置专页与 CLI；UI 必须使用服务端返回权限，不再由 admin 登录名显示管理入口。 |
| 本人课程、资料、任务、练习、批改与历史 | `cloud/handler.ts` native policy、v2 本人服务 | 学术能力不是待迁移管理权。生产 native policy 已让旧 admin 的 data/tasks/data 返回空恢复壳，其余旧 `/api/local/*` 拒绝；现有底层学习数据保留，不复制、不清空、不重新归属。 |
| 平台 AI 金额/题数额度 | 当前运行时代码常量及预算服务 | 当前没有网站 owner 调整额度的持久化管理接口；AGENTS 的第二批事项。无可从 admin 复制的现成设置权限，本轮不新增。 |
| 发布维护 fence、owner 激活/回退、备份与恢复、生产资源准入 | release-maintenance、production-authority、GitHub workflows | 运维权限不等于网站账号权限；本次不移交 GitHub/Cloudflare 权限，不修改 Secret、生产审核记录或运维凭据。 |

## 本地代码边界

`cloud/access/password-reset-authority.ts` 是密码专用服务端判定：核对原生 session、稳定 UUID、精确 `provest` 账号行、唯一 owner 及 revision。它不发放通用 capability、不接受前端 actor/role、不自动绑定 owner。重置清单的 SQL 和两条修改事务的批准审计均包含同一授权条件，避免 KDF/读库期间撤销会话后仍提交。批准/成功审计记录实际 provest UUID 和 owner revision，保留目标限制、原子改密和旧目标会话/票据撤销。

`/auth/me.account.canResetPasswords` 是只读显示依据；后端仍逐请求授权。该字段读取失败时为 false，不阻止已有会话身份查询。密码专页的切换账号、失焦、迟到响应清空规则保留；CLI 改为 provest 登录并核对服务端权限，不接受凭据参数或新增凭据。

维护候选只删除 admin 的管理/豁免分支，保留 native owner 的最终写入校验，以及普通用户、smoke、注册和会话原有边界。既有维护写入没有使用正文/任免审计表；若要求增加维护专属审计，应单独评审相应事件与持久化方案，本候选不伪造已存在审计。

## 共享 UI 集成要求（未改共享 UI）

主集成任务 `01a153a7-ed32-7671-b90b-7358e64ec0d6` 应在 `AccountSession.account` 类型加入 `canResetPasswords?: boolean`，把 `canManagePasswords` 改为服务端标志为 true 并保留现有会话验证/退出中的锁定条件。当前位置 `app/page.tsx` 仍检查 admin role 并排除 provest，必须同步修复，否则后台 API 虽已正确，provest 仍看不到入口。

同页传给 `SiteMaintenance` 的 `canManage/canBypass` 仍包含旧 admin 判断；移除该判断，保留 trusted stage2 owner/administrator 对应条件。admin 保留登录、查询会话、退出和空恢复壳，不能出现管理入口或“恢复管理员”操作按钮。不要通过隐藏按钮替代服务端拒绝。

## 生产执行前必须确认的具体动作

以下动作当前均未执行，不能因本地测试通过自动实施：

1. 以只读结构化查询确认原生 provest 唯一、活动、UUID 正确；`platform_owner` 总数、精确 UUID/revision 与现有 legacy-owner/map/enrollment 状态一致。回执仅保留计数和必要非敏感身份绑定摘要，不读取凭据或密码哈希。
2. 若唯一 owner 已是该 provest UUID，无需角色写入。若尚无 owner，可另行确认既有 `bind-native-owner` 工作流的具体 apply；它会先撤销目标 provest 的旧重置票据，再绑定 owner，属于真实权限/数据写入。若其他 owner 或 legacy-owner 仍存在，现有脚本会拒绝；必须停下设计准确旧绑定到新 UUID 的原子交接，不能先删 owner 或用空表绕过冲突。
3. 由 provest 本人重新登录并确认管理会话后，才撤除旧 admin 的网站管理入口。保留 admin Secret 和数据，权限由服务端代码归零；不旋转共享 `SESSION_SECRET` 或生成任何新凭据。
4. 是否在同一获准维护窗口撤销 `auth_sessions WHERE user_id IS NULL AND role='admin'` 的现存会话，以及对应 legacy-owner enrollment，须确认准确范围和期望行数。旧签名 admin cookie 无法从会话表枚举；候选的所有管理入口直接拒绝它们，所以不能依靠只删除 v2 会话来宣称权限清零。保留数据和最后 owner。
5. 旧 admin 已签发且未消费的重置链接仍是可用的独立临时凭据。当前票据表没有签发者字段，不能精确只撤销 admin 的票据。确认选择：在维护窗口撤销全部未消费重置票据，或等待最长 15 分钟有效期结束后再宣布移交完整；不通过真实签发或改密来验收。
6. 确认后仅把代码集中到主集成的一次草稿 PR；不自行合并、发布、运行生产工作流、调用真实 AI 或代替用户进行真实账号重置。生产验收的具体登录/动作仍由用户执行。

## 本地验证范围

全部使用合成账号、一次性 SQLite、真实本地 workerd/D1 或回环 HTTP 浏览器 mocks。覆盖 admin/旧签名 admin/provestx/普通管理员拒绝、原生 provest 允许、审计身份、owner/账号名/session 在提交前变化、Origin/CSRF、密码派生预算、事务失败回滚、受保护目标、旧会话和票据撤销、浏览器切换账号/失焦/迟到响应、CLI 隐蔽输入及注销。维护专项检查旧 admin 对开站和维护状态均无法 GET/POST 设置或获得通行豁免，保留 native owner 的恢复能力。

验证记录见 [本地证据](evidence/admin-permission-transfer-local-2026-10-20.json)：重置专项 131/131，浏览器 16/16；相关账号/身份/维护选择中 70 项已通过，唯一需要更新新增响应字段断言的身份文件随后 17/17 通过。维护与 smoke 扩展检查为 12/13；失败的 smoke 上传后台队列断言已用未改动基线源码复现，不在本候选顺带修复。TypeScript、ESLint、Prettier 和差异格式检查通过。合成本地验证不代表生产绑定或真实权限已迁移。
