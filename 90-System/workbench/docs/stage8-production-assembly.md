<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 8：受审生产装配与逐步迁移

本轮补齐开发分支的服务端装配代码与可恢复迁移接口。生产注册表仍为空；合成检查不会生成生产审批，不执行远端迁移，不任免或修改真实账号，不配置凭据，也不发送付费模型请求。

## 单一入口与职责

- `cloud/production-authority.ts` 从服务端独立审查根读取绑定来源 SHA、部署版本、真实资源 ID、关闭 epoch、表结构和七组证据的审批。启用模型时另需独立 `modelExecution` 记录及准确的端口与预算配置 digest。JSON 副本、请求参数、环境开关及资源名不能替代 WeakMap 中登记的 authority。当前缺失或过期的审批拒绝装配。
- `cloud/production-assembly.ts` 只接受明确提供的 D1、分离的私人原件/净副本 R2 和受审后台路径，构造真实 Intake、Material、PrivateLearning 模块。安装同一原始 D1 handle 的维护围栏，完成读回后才登记 runtime；并发首次请求共享同一装配 Promise，失败不发布半成品。
- `cloud/production-admission.ts` 将初始化、关闭、开放分为单独受审的服务端操作，绑定完整输入 hash、assembly digest、时限及原子 SQL 条件。没有 HTTP 管理入口。初始化只能关闭；重试必须使用原 operationId 和输入。
- `cloud/stage2-runtime.ts` 的非隔离构造必须持有上述 authority 和对应维护绑定。重新绑定使旧 runtime 失效。生产定时处理读取确认的 D1 维护状态；开放时有界处理最多 100 个持久 outbox 引用，关闭时只做 dry run。队列路径保留实际发送和重试语义。
- `cloud/worker.ts` 在请求、定时和队列处理前以构建时实际 `appCommit` 核对装配来源并尝试受审装配。错来源不能复用已缓存 runtime。失败的请求返回无内部信息的私有 503；有效队列引用重试。公共版本响应仍独立于数据库与认证。

Worker 冷启动可以恢复已接受的开放或后续关闭状态，但必须找到准确 operationId 的独立审批记录，并核验持久不可变收据、原输入 hash、assembly digest 和接受时间。原操作窗口结束不撤销已接受状态；当前装配审批仍必须有效。缺少根记录或状态漂移时不登记 runtime。

## 迁移契约

`scripts/production-migration-ledger.mjs` 没有默认远端执行入口。调用者显式供应数据库、真实资源 ID、确切来源 SHA、独立审批根和确认的关闭围栏。共享迁移清单固定为 `0006` 至 `0011`，各 SQL hash 来自现有冻结 proposal；本轮不改 SQL、不修改旧严格迁移器，也不写显示名回填或旧主人身份映射。

每次 `applyNext(expectedMigrationId)` 只处理一个明确 ID。完整 schema catalog、此前 journal 和关闭 epoch 在 DDL 同一个 D1 batch 内核验；DDL 与不可变 receipt 原子提交。已接受 ID 的响应丢失重试回读原收据，不推进下一步。只有初始精确 catalog 已获独立审批时，才允许按匹配对象恢复部分 `0011`；任意近似结构或非预期漂移拒绝。

`workbench_migration_journal` 为此接口唯一新增的内部 journal，不承载用户正文。最终读回包含 catalog、不可变触发器、连续迁移链与外键检查。生产装配的业务 schema hash排除内部 journal，与迁移端的规范化口径一致。

## 验证边界

`tests/stage8-production-migrations.mjs` 使用真实本地 SQLite 与 Miniflare D1，覆盖六步、partial 0011、关闭 epoch 翻转、batch 前 catalog 漂移和提交后响应丢失。`tests/stage8-production-assembly.mjs` 使用真实模块、SQLite/Miniflare D1、两个临时 R2 和合成原生用户，覆盖缺证据、错 schema、authority 克隆、错 DB、缺围栏、显式 bootstrap、冷启动、独立动作审批、原子否决和实际 outbox 上传解析。

这些是有限的装配功能检查，不是被平台阻止的独立权限审计。七组 evidence 的测试读端均明确为合成夹具；测试通过不能填入生产 permissionAudit 或其他真实资源证据。原件准备耗时那一次诊断未复现旧问题，原因仍未确认；本轮未增加该诊断次数或放宽原件等待预算。

开发支持运行曾发现夹具 Cookie 名与非隔离模式不一致、上传初态/可选字段断言与当前 DTO 不一致，以及定时 helper 的类型遗漏；修正分别保留了认证、实际状态、无 modelJob 和所有成功/拒绝断言。最初支持输出未全部保存为原始日志，因此不把这些运行包装为冻结 SHA 的正式证据，也不登记成 CI 失败。正式运行必须另绑定提交、配置、锁文件、实际依赖、真实 child 退出及日志 hash。

## 完成生产验收所需事实

代码不能凭空确认真实 D1/R2 绑定、原生用户 UUID/可信权限版本、完整私人对象备份与独立恢复、生产 schema 状态或独立权限审计。本轮未重试被阻止的权限任务，也未重试失败的凭据发现。只有真实证据由授权的审查根提供后，才能形成绑定确切来源和资源的初始化/迁移/开放操作包。

模型默认关闭。`model-request-proof.ts` 已提供独立服务器证据加载接口；实际审查根仍未安装。模型接入还需要完整序列化请求的硬成本上界、实际账户 CNY/最低计费/舍入及结算事实、显式私有内容发送授权和受审 transport；既有预算上限不等于一次真实调用的授权。具体接缝见 `stage8-production-model-wiring.md`。完整恢复证据和上传 Worker 的真实字节验证分别由独立适配模块提供，内存快照或自报 hash 均不能代替。

CI 将全部 Node 检查与全部 29 个浏览器文件分为两个并行 job，分别保留原 30 分钟时限及独立 SHA/依赖/构建证据 artifact，再由 `regression` 要求两者成功。此前受保护发布尾部字节保持原 hash `6a7e9706e3e2f85ad834ecd9c588c71de68196f38ef847628feed5ef646fce80`，开发分支推送不会触发该生产发布。
