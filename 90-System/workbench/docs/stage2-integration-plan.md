<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 唯一集成负责人：隔离准备与联合验收（历史计划）

本文记录 b936329f 冻结后、A/B 交付前的 scaffold 和计划，不是当前实现状态。当前 A/B 已合入开发分支，1.0 / revision 4 代码归档 `4d163fae1325d8c17827b1b143b18d94ada5f65c`，实际公共入口、20 表隔离 SQL、恢复、目录和解析证据见 [1.0 验证报告](stage2-1.0-validation.md)。下文 19 表/未挂入口/正在实现为历史记录，不能替代新报告。

起点是冻结契约 `b936329f0238c7a6f011c9bcb36f6c73151353ae`。A 任务 `01a12f98-ef4f-7360-910f-685ff476a0c5`、B 任务 `01a12f98-8b4b-702b-8581-d207530700c9` 正在独立分支实现；尚未收到其完成 SHA。本次只修改集成负责人所有的新增文件，不修改 A/B 文件或已冻结的契约、共享 fixture、路由矩阵。

## 当前可复用准备

- `cloud/stage2-router.ts`：依赖注入的 v2 装配骨架，明确要求可信 IdentityPort 与 mutationGuard；缺模块 503，无默认身份、模型、存储或 mock。前置身份/能力/平台 owner/Origin/CSRF、声明及实际 body 上限、strict query/JSON/multipart、私有响应、异常信息去除、净页 redirect 拒绝已具备。GET me 逐字段输出，避免 A 的身份内部 token 意外流出。
- 该骨架 **没有导入 cloud/handler.ts 或 cloud/worker.ts**。生产页面、旧账号 guard 和现有接口不受影响；不是已经联通 A/B 的功能。
- `cloud/migrations/stage2-drafts/0006–0008`：19 个附加空表、2 个显式索引草案，保留旧 0001–0005、严格 auth 表和 legacy/private 行。本阶段不注册 `scripts/migrate-cloud.mjs`，也不写 cloud/schema.sql 或发布脚本。没有角色、profile、owner、映射或样本数据 INSERT。
- `scripts/stage2-schema-plan.mjs`：只读返回 DDL/文件 hash 和 schema catalog 比较，没有 apply CLI、D1/network/credential 访问。测试中的 apply 只在 `new DatabaseSync(':memory:')` 执行事务。已有同名不兼容表在 DDL 前拒绝，不用 IF NOT EXISTS 掩盖漂移。
- `tests/stage2-router.mjs`：显式合成端口和标记，观察 body getter/服务调用，证明骨架拒绝时无 body/模块调用；成功 dispatch 仅代表 mock 路由装配。不能据此声称 A 授权/审计或 B 解析/确认完成。
- `tests/stage2-schema.mjs`：本地 SQLite 真实 DDL/外键/唯一约束/回滚/重放，旧表 DDL、列及全部合成值前后相同。它不证明 Worker D1 batch 并发、资格校验、净化或真实权限已验收。

SQL 草案字段是供 A/B 查询需求核对的存储设计输入，尚未冻结为最终可上线 migration；A/B 不抢写迁移。收齐双方 SHA/查询清单后由集成负责人统一校准，并向父对话报告。若需要改变 TS 端口、wire schema、枚举或路由，先通知父对话及 A/B，再统一版本和测试，不静默改现有契约。

## 收到实现 SHA 后的合并顺序

1. fetch 精确 A/B SHA，验证共同契约祖先；比较改动文件与所有权清单，先检查共享入口/SQL/package 或真实资料是否越界。保留两路各自测试命令、配置、依赖 hash 与未验证项。
2. 在 `codex/stage2-contracts` 开发分支合入 A 身份/task-plan/audit 模块，B intake/material/provider/safety 模块。冲突局部处理，不覆盖对方文件或改写已推送历史，不合并 main。
3. 校准迁移草案和 catalog 校验；明确循环引用、状态/回执复合 owner 约束及确认事务 gate 的最终列/索引。先 SQLite，再 Miniflare 的隔离 D1 实测，之后才把经过核对的本地开发 migrations/入口装配提交。
4. 给 Stage2Adapters 编写明确 A/B wrapper，确认 mutationGuard 使用可信 session 的 CSRF 与同源检查；将双方自有错误映射为 Stage2BoundaryError，不把实现异常正文返回客户端。补齐任免/任务保存/课程列表/组合 BodyReader，移除测试适配依赖。
5. 只有双方端口及联合反例通过后才挂到 handler 的 v2 分派位置，位于旧普通账号 blanket 403 与 legacy fallback 之前，但保留旧路由原权限。未匹配 v2、缺模块或能力读取失败均不得进入旧固定管理员 scope。
6. 管理正文路径须连通 A 的持久化授权/拒绝事件及正文读结果审计，包含同一个服务端 requestId；原有骨架的前置拒绝没有审计持久化实现，必须补上对应 wrapper 与故障测试后才算该路径完成。自有下载不能绕过管理审计。
7. 最后装配公共页面/共享类型/课程旧 ID 映射，确认个人作答评分权限没有扩大、个人数据不进入共享教材 DTO、网站不外呼 Notion。运行联合验收再交 draft PR，仍不部署、不生产迁移、不实际授予角色。

## 联合安全、并发与恢复验收矩阵

每项记录实际测试文件、代码 SHA、配置、lockfile hash、Node/Worker/SQLite/浏览器版本、命令与结果；未完成项保持“待端口交付”，不能以 mock 替代。生产旧 CI 只证明原基线。

| 场景 | 断言/故障注入 | 需要真实适配/运行时 |
|---|---|---|
| 身份与逐路由 | 未登录、preview、legacy、未知账号、伪造 owner/capability；错误方法/编码/尾斜线；拒绝发生在 body/暂存/模型前；两 UUID 互不读取 | A + router；Worker Request/签名会话 |
| owner 任免/撤权 | 用户本人合成 owner 可任免；普通 admin、伪 owner、重放换内容被拒；已登录撤权下一请求立即失败；审计与回执同事务 | A；隔离 D1 |
| 密码重置保护 | 列表/签发/直接 reset/redeem/CAS 均保护新特权；先签发再晋升票据拒绝；授权查询失败拒绝 | A；隔离 D1 + 既有 reset 回归 |
| 显示名/旧主人 | 5–15 ASCII、大小写保留，唯一/登录 NOCASE；无映射不授权；新 admin 不复制旧私人范围；旧数据逐值保持 | A + 集成迁移；SQLite/D1 |
| 上传收据/版本 | 魔术字节、扩展名欺骗、损坏/加密、体积/页数超限；服务端实际 hash；重复版本复用，跨 owner 原件不可复用引用；近重复仅建议 | B；真实合成 PDF + D1 |
| AI 分类草稿 | DeepSeek disabled 默认；synthetic 明示；枚举/长度/unknown owner/伪来源/提示词越权拒绝；未验证输出无 UI/正式写；人工编辑确认 | B；独立 schema/来源反例 + 浏览器网络 |
| 正式确认原子性 | gate 零行 CAS、任务 CAS 冲突、每条 SQL 失败；任一失败均零正式副作用；同操作同 hash 回执、换 hash 409；跨 owner 拒绝；不同提交并发贡献竞争 | A task plan + B confirm；Miniflare/D1 batch，不能只用内存 mock |
| 响应丢失 | commit 成功丢响应；页面保留待核对状态；原 operationId/请求重试得到原回执，不增任务或贡献；旧版本同回执重放不覆盖当前状态 | A/B + router；D1 + 浏览器 |
| 取消/恢复 | 校验/解析/模型进行中取消；晚返回被 attempt/revision fence 拒绝；恢复先重验证；committed/reclaimed 不可 resume | B；D1 + 人为延迟 worker |
| 回收保护 | 到期临时回收失败可重试；活动 worker 超时先 CAS failed；正式引用对象不删；保留 tombstone/回执，回收后需重新上传 | B；隔离对象存储 + D1 |
| 净化/资格/初始题 | 0 annotations 与扁平笔记可行性分开；失败页无原件 fallback；精确版本/旧版本/未提交/取消/回收/近重复资格；优先既有可靠初始题，无证据不生成 | B；合成/获准样本、D1、浏览器网络；无真实收费调用 |
| 贡献者显示 | 第一个有效确认的稳定 UUID；并发唯一 winner；重放/重复上传不改；按钮栏金色且显示名转义 | B + 集成页面；D1 + 浏览器 |
| 管理正文审计 | 每种网站正文 type；请求 target 与 owner/revision 来源可信；审计不可用时零正文读/零返回；正文失败追加结果；撤权/拒绝审计，普通下载不绕过 | A audit + B BodyReader；D1 故障注入 + 网络 |
| 旧路径与外呼 | 现有普通账号作答/评分/历史 mutation 仍拒绝；preview 临时体验保持；无网站 Notion 同步；无秘密/原件/个人答案进共享、缓存、日志 | 公共 handler/页面 + 全量 Node、Worker build、隔离浏览器 |

## 本次验证命令

实际 Node 命令：`node --test tests/stage2-contracts.mjs tests/stage2-schema.mjs tests/stage2-router.mjs tests/password-reset-migration.mjs`，**33/33 pass，0 fail、0 skip**；其中新增骨架/草案 20 项、既有冻结契约 8 项、既有密码重置迁移 5 项。`npm exec tsc -- --noEmit`、新增代码文件 ESLint/Prettier、`git diff --check` 均通过。最终提交 SHA 见本轮交付，代码和配置未在这些检查后修改。类型/依赖仍为冻结契约所用 Node v24.19.0、npm 11.9.0 和原 lockfile hash `8f57a691897962cba57cc06a3329dc7fe47a7c897073f75f2e869c907bb5be3c`。

本轮隔离 DDL hash：0006 `532465235137077411f5bda9a1769cc2a2973b8eb60df7f4dc16acc0e183fbf0`；0007 `fe94ee9d2764be9892e075ac3ecd4d8c4ea0ba5c2f42ea899fa2e80b50f2b348`；0008 `4cbc2a723c1c7a0a6f9ae21df9620b4dc43ae5142e5fd302c089573034ee49f6`。这些 hash 仅标明本次测试草案，不能作为最终schema批准或生产执行许可。
