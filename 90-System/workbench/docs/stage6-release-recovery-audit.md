<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 6 发布与恢复独立审计

审计对象固定为 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，应用／构建源码为 `8fbc417a2677023458b413c7c09378c437a155d5`，交接来源为 `0f5c662545e45b969a6b8dc49576714299077af0`。本路代码补丁与定向验证固定在 **`002039027ed5ea9716639e12c70c20359422c59e`**，独立分支 `codex/stage6-release-recovery-audit`；由主协调器统一集成，未合并或部署。

结论：发布继续关闭。新增三类 P1 问题：离线备份证明的并发一致性缺陷、切流前候选源码／版本核对缺失、最终 CI 入口与测试选择不完整。第一项已给局部补丁和回归；后两项涉及发布契约／组合 CI，保留明确复现，交协调器处理。生产围栏、迁移账本及跨资源恢复仍是已知未装配准入条件。本报告没有真实生产事故观察，也不把开发门禁解释成线上漏洞。

证据总表见 [机器证据](evidence/stage6-release-recovery-audit.json)，包含原始成功、失败与中间修复失败记录、源码／锁哈希及 37 份归档文件的 SHA256。所有实际业务操作只在合成 SQLite 或注入的本地边界进行；GitHub 查询只读取 CI 元数据及已掩码日志。未读取 Secret、真实业务正文、生产资源或模型，未改公共入口、契约、SQL、绑定、配置或主分支。

1. **RR-1／P1：备份新鲜度检查没有冻结原始 closed revision。已局部修复。** 固定候选的 `cloud/access/release-maintenance.ts:1213` 先 `validateProvider(..., true)`，`:1220` 才读维护快照；`:1273` 的登记 guard 只冻结稍后获得的 closed 状态、schema 与 identity。触发条件是正常业务写入在全表读取后完成、随后关门，或在校验过程中 `closed→open→写入→closed`。两项 [原源码最小复现](evidence/stage6-release-recovery-audit/backup-race/result.json) 均观察到来源 1 行、备份 0 行，仍登记 1 条不可变证据且返回端口的两项 checks 都成立；复现 child exit0 表示断言缺陷成立，不是业务验收通过。

   既有用例覆盖完整备份、真实独立恢复、顺序关门、恢复数据损坏及 ordinary write epoch，未覆盖注册前后的这个窗口。补丁 [release-maintenance.ts](../cloud/access/release-maintenance.ts) 先核对 opaque provider，读取并验证 closed 的 revision／manifest／deployment，再做 freshness；之后按**原 revision**回读，登记批事务前后继续使用原 guard。新增三项 [回归](../tests/stage5-release-maintenance.mjs) 分别验证 open 起步拒绝、校验中重新开关拒绝、最后 SQL 批事务前重新开关导致整批取消；均要求证据数为零，已提交的合成业务行保留，维护维持最终状态。补丁仍限定 `isolated-development`，有特权的离线控制操作需要协调器串行编排。

2. **RR-2／P1：切流前没有将 staged version ID 与批准的源码／版本绑定。待协调器修复。** `scripts/production-release-state.mjs:345` 读取 version details 后仅返回 bindings，`:408` 的投影没有候选 commit／version；`scripts/remote-code-release.mjs:163` 及 `:203` 的 `assertStagedRetainedState` 只校验 version ID／retention，`:209` 随即选择候选，源码／版本一致性要等 `:221` 的公开检查。触发条件为 staged version ID 有效、bindings／旧资产／任务证明一致，而该 Worker 对应另一 commit 或 version。

   [合成 orchestration 复现](evidence/stage6-release-recovery-audit/staged-version/repro-result.json) 使用真实 reader、guard 和发布控制流，只注入文件、进程、租约和 HTTP 边界。批准 `1.0/ab…`，候选详情声明 `v0.5.13/cd…`，预检仍接受；记录先选择 `bbbb…@100%`，合成 public verifier 拒绝后才记录退回 `aaaa…@100%`。两次 deploy 都是注入的调用记录，真实网络、部署和凭据读取均为零。旧测试覆盖 version ID／bindings／保留资产／回退，没有覆盖切流前错误 commit；归档的 73 项辅助测试日志没有即时 clean checkout 与独立 child signal 记录，**不计为固定候选新验收**。建议采用可信的构建证明，将 version ID、commit、version、资产 manifest 和审批记录绑定；两次切流前预检都必须拒绝缺失、歧义或不符的证明。Worker annotation 可以作为不符时的拒绝证据，不能单独证明构建字节。此跨模块修复不在本路改动。

3. **RR-3／P1：集成候选缺完整 CI 入口，已有选择器还漏了 Stage 6 用例。待协调器修复。** `.github/workflows/workbench-regression.yml:6` 的 push 分支及 `:17` 的 job 条件都排除 `codex/stage2-contracts`，手动 dispatch 也会跳过；`:50` 和 `publish-site.yml:60` 的 `tests/*.mjs` 未选到 `tests/preflight/stage6-production-package.mjs`。`scripts/browser-regression.mjs:7` 的列表没有 `stage6-maintenance`／`stage6-focus-scope`。

   [失败哨兵复现](evidence/stage6-release-recovery-audit/ci-selection/selection-result.json) 只创建临时合成 pass／fail 文件，使用实际选择器字节；根层 Node glob 和 22 项 browser runner 都成功，而三个失败哨兵均未选中，直接选 preflight 则 exit1。远端 [run 38343035061](https://github.com/provestx/unnc-year1/actions/runs/38343035061) 关联 head 是 4670，实际 checkout 为 PR merge tree **`d1f7c903c1b5ed7331b7fdf35b97b4e26773f814`**，只有安装依赖与 formatting，Node24.21.0/npm11.19.0；不能称为 4670 的完整 CI。建议单独建立无发布能力的最终验证入口，显式记录实际 git HEAD、依赖与构建 manifest，增加 preflight／维护／身份失效接缝并使失败阻断。保持现有发布 job 的精确授权条件。

manifest 复核范围：本轮定向 `git diff 8f..4670 -- 90-System/workbench` 仅见焦点测试变化，交接的 codeRevision4670／applicationRevision8f 一致。8f 的 build、cc4 的 metadata／维护及 4670 的限定焦点结果继续按各自来源复用。没有重复 PR16 固定 40 文件哈希，也没有把它更新成生产准入证明。补丁会改变应用模块；最终装配的新构建与完整 CI 必须由协调器登记。

本路新验收：clean 补丁 SHA `0020390…` 的 **4/4** 实际隔离 SQLite 用例（新增并发3项＋受影响的稳定 closed 独立恢复1项）、非增量 TypeScript、两文件 lint／format 全部 child status0、signal=null、spawnError=null，源码／锁前后 hash 不变。修复前新增2项均失败（exit1，缺 expected rejection）；中间改动1 pass/1 fail 因拒绝返回 `UNAVAILABLE`，记录保留，随后增加 freshness 后的原 revision 回读。未重跑原 D1 单项或全套维护／回退／浏览器；本路没有新增 D1 或新完整 build 通过声明。依赖首次安装因默认 cache 不可写 exit254，指定 `/tmp` cache 后安装 exit0、锁未变；安装未执行 package lifecycle scripts。

已有闭合恢复证据仍有效的范围是**单 D1、合成数据、离线两阶段**。Stage5 原 [单 D1 证明](evidence/stage5-single-d1-backup-20261013.json) 固定 testedHead `c4625e59ca42919c3bc2bae2cc72c50fe98f8cda` 的 1 项通过，不扩展为 R2／队列恢复。原两阶段证据继续证明：先退休 enrollment，phase2 失败保留 closed、原绑定和不可变历史；同 manifest 重试，不恢复 enrollment。本路未发现新的两阶段业务缺陷，未重新执行该组。

迁移仍未注册：`scripts/stage6-production-package.mjs:135` 明确 `offline-review-only`／`registeredWithProductionMigrator:false`，`scripts/migrate-cloud.mjs:109` 的生产迁移清单没有0006–0011。`0011-release-maintenance.sql:3` 先建控制表、`:40` 后安装不可变 trigger；不能将它拆开后随意重放。[本轮 SQLite 中断观察](evidence/stage6-release-recovery-audit/migration-interruption/stdout.log) 在0011三张表后停止：singleton0、保护trigger0；从0006整段重放在0009报 `private_learning_sessions already exists`。这是已知未完成迁移器的离线证明，**不是实际生产中断**。后续需要绑定SQL hash的逐项账本、预期结构验证、未知提交回读和恢复步骤，不能循环重跑所有提案。

最小上线准入（每项需固定执行 SHA 与证据；当前均不足以放行）：

- 先核对准确生产 D1、native UUID 和完整 schema registry；元数据投影与数量不会授权 owner、迁移或替代备份。
- 先装配生产写围栏与默认 closed bootstrap，覆盖 HTTP、DB、文件、模型、队列及 reconciliation；不能删除现有开发限制或从未绑定的 permissive 返回推定生产安全。
- 按同一 closed revision 捕获 D1、私有原件／净副本 R2 对象清单及 bytes hash、持久队列／outbox／in-flight状态；在另一个隔离资源集合实际恢复并验证引用、逐对象／逐行、FK、重试与幂等，再登记不可变证据。当前8MiB单D1 artifact和R2／queue模板均不能满足此项。
- 审阅具体资源／绑定／权限行动，注册0006–0011账本并按依赖验证；任何部分结构、未知响应、缺份备份、恢复不符或迁移中断都保持 closed。closed期间的特权迁移／回退／备份操作由协调器串行安排。
- 修复 RR-2／RR-3，实际构建和验证最终装配 SHA；切流前绑定版本证明，完成独立恢复与两阶段回退验证后，再单独审阅准入开启。模型发送仍受独立预算与许可门禁约束。

上述生产行动、资源开通、配置和迁移未执行。主协调器应先集成本路局部补丁，再补发布契约及组合 CI；仅当完整跨资源恢复和生产围栏装配满足证据要求时，才进入具体行动的审阅。
