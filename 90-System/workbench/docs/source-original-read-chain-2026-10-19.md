<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 来源与原件重复读取：下一轮精简方案

本轮只建立证据与文件分配方案，没有修改业务代码。证据分支从 `main` `eb54dc43` 建立；动态采样在独立 detached worktree 的 PR135 `714ac979` 上执行，以免把 PR135 的收益重复记入下一轮。来源相关文件在两个 SHA 上相同。

## 已确认的调用链

真实配置的 production assembly、本地 Miniflare D1/R2、原生合成账号，一题正式批改及一题引导批改，外部模型响应固定；均发送一次 fixture 请求且完成，重放不再次发送。包含 `X-Learning-Readback: session`。开启 source map 和异步调用栈采集，本轮耗时不用于性能比较。

| 每个批改 HTTP 请求 | 次数 | 实际用途 |
| --- | ---: | --- |
| 来源 snapshot JOIN | 15 | 下表按调用方拆分 |
| 独立资料 lifecycle 查询 | 15 | 每个 snapshot 后再查一次 |
| batch 内来源完整字节断言 | 13 | 4 次业务提交、7 次生产授权 probe、2 次 ledger 最终检查 |
| R2 original get | 2 | executeGrade 执行前一次；readSession 回读一次 |
| 总 SELECT | 正式 478 / 引导 475 | 包含 batch 顶层语句，子查询不另算往返 |
| SQL API 调用 | 正式 411 / 引导 409 | batch 算一次调用 |

15 次 snapshot 的调用归属：

| 调用方 | 次数 | 源码入口 |
| --- | ---: | --- |
| requestGrade、claim、validated、complete 提交守卫 | 4 | `cloud/learning/commit-guard.ts:118`、`cloud/learning/service.ts:132` |
| executeGrade 中原件读取前后 | 2 | `cloud/learning/private-source.ts:500`、`:519`，上游 `service.ts:743` |
| authorizeLearning 生产出口检查 | 7 | `cloud/production-model-ports.ts:580` |
| readSession 中原件读取前后 | 2 | `cloud/learning/private-source.ts:500`、`:519`，上游 `service.ts:419`、`stage2-router.ts:424` |

因此，不能把第二个 R2 get 归因为 executeGrade 自己重复下载。两个读取跨越模型执行和会话回读边界；当前单独的执行路径已有“只读取一次原件”优化。

## 建议先分配的两项（不需要修改 learning/service.ts）

### A. 只省去 ledger 最终 batch 之前的重复 probe

必要业务文件：`cloud/production-model-ports.ts`；相关验证文件：`tests/learning-revalidation-integration.mjs`、`tests/stage8-learning-model-ledger.mjs`，必要时新增专门用例。`cloud/learning/model-ledger.ts` 只读核对，原则上无需改动。

已实测正式和引导各存在两对：trace batch 5→6（ledger begin），8→9（beforeSend）。前批各 6 条 SELECT，后批各 8 条；前批全部谓词和全部绑定值，在后批前 6 条中完全一致，后者额外包裹 false/null 抛错以回滚。调用链为：

`model-ledger checks → transactionChecks → authorizeLearning → db.batch(6)`，随后 `model-ledger begin/pendingChecks → db.batch(相同6 + ledger检查/写入)`。

建议拆开“构造并校验 guard plan”与“立即执行 guard plan”。仅内部 ledger 的 `transactionChecks` 返回 plan，由 ledger 的原子 batch 执行；其他 egress、预算批准、发送前 revalidate 仍立即执行。不要给请求参数或全局环境增加可绕过的开关，不移除 ledger 的 false/null 抛错、pending/job/CAS 守卫，不挪动其他调用边界。

按已观测链路，若实现并通过验收，可少 2 次 SQL API 调用、12 条 SELECT。原子 ledger 内 2 次来源断言保留，来源断言总量 13→11。这里只确认重复谓词及绑定值，尚未声称实现后的错误时序、账务恢复和撤权行为等价。

必须验证：在 plan 返回与最终 batch 之间分别撤销 receipt、withdraw、改变源文本、取消 job、撤权/过期会话，均不得进入模型；ledger begin 失败回滚且保留原有保守计费语义；beforeSend 失败不重发；重复请求及返回丢失不重复收费；取消信号后停止后续 I/O。专项当前还在调整 not_sent 规则，A 必须由主线程分配文件后再动，不能用旧测试覆盖新失败语义。

### B. snapshot 与资料 lifecycle 合并为一次观察

必要业务文件：`cloud/learning/private-source.ts`；验证 `tests/learning-source-snapshot.mjs`、`tests/learning-revalidation-integration.mjs`、私有原件与资料生命周期相关测试。涉及 intake 的调用方也需回归，但不需要修改其 service。

`readPrivateOriginalSnapshot()` 先执行 snapshot JOIN，再单独读 lifecycle（`:296` 附近）。在启用 materialLifecycle 时，用外层 owner/version 过滤的 LEFT JOIN 一起返回 lifecycle，保持缺失行语义和 UUID/state 校验；未启用时仍走旧 SQL，不能要求旧 schema 存在 lifecycle 表。保留 load 在 R2/hash 前后两次观察及事务内来源/lifecycle 谓词，不做跨 await 的权限缓存。

兼容性陷阱已由本地 SQLite/D1 实证：`sourceDigest` 对完整 `snapshot.row` 求 hash（`:336`），问题 setId/questionId/setRevision 又从该 digest 派生。若把新 lifecycle 列直接塞入 row，即使没有生命周期记录，也会改变现有题组 ID。必须先剥离新列、按原 rowSchema 投影，保证原有 row、digest、题号和 setRevision 完全不变；lifecycle 继续单独参与 qualificationRevision 与守卫。

SQL 等价性探针在 SQLite/D1 各通过一次，覆盖缺失、active、withdrawn、恢复 active 共 8 次观察：合并结果中的原 row 与旧查询逐字段相同；投影后的 digest 不变；不剥离新列的反例每次都会改变 digest。此探针只证明 SQL 观察与 hash 输入兼容，不代表完整实现、并发撤销和取消信号验收已完成。初版探针的空 lifecycle payload 被 schema 拒绝，已改为合法合成记录；该 harness 错误不算网站故障。

按本 fixture 预计少 15 条 SELECT 和 15 次 SQL API 调用，完整实现后才可记为收益。A+B 无重叠：相对 PR135 的静态预算为正式 SELECT 478→451、引导475→448，SQL API411→394/409→392。不是实测候选结果，也不意味着生产耗时同比下降。

## 更深一层及需要主线程划分的共享范围

1. **避免反复完整解析/哈希源正文**：当前 11 次 commit/authorize 守卫都重读、解析并验证完整来源，再执行精确字节断言。可研究把不可变的已验证内容证明与“此刻仍有效”的 SQL 谓词分离：证明只由服务端构建，绑定 DB/owner/version/receipt/selection/fingerprint，禁止接受 DTO 自报证明；每个必要异步边界仍执行当前权限、会话、生命周期、来源和 job 的真实 SQL。候选文件为 `private-source.ts`、`commit-guard.ts`、`production-model-ports.ts`，可能还需 `source.ts` / 内部 port。不要直接按 versionId 做全局缓存；principal 在桥接/重校验后可能更换对象，缓存作用域不能假定。需要明确生命周期、不可变数据防篡改、跨账号及 scope 泄漏测试后才能分配实现，当前不计收益。
2. **去掉回读第二次 R2**：必须调整 `cloud/learning/service.ts:417` 的 readSession 契约及 `stage2-router.ts:424` 的同请求回读。仅当前 grade 请求可携带服务端已验证的原件证明，仍需当前 D1 与身份检查；普通 GET、刷新/另一个进程、恢复和未知状态不能继承证明。单纯改成 metadata-only 会改变当前“原件存在且 hash 正确”的返回条件。本线程不触碰该共享 service，交主线程分配。
3. **更大查询量来自身份复核组合**：PR135 后本 fixture 仍有 61 次 session、144 次 account lifecycle、72 次 authority JOIN。下一候选是每次复核用一次当前原子 JOIN/CTE 同时观察 session/user/lifecycle/profile/grants/owner，而不是省掉复核边界或加 TTL 缓存。必要文件至少 `cloud/accounts.ts`、`cloud/access/identity.ts`、`cloud/access/grants.ts`，且 legacy owner、name policy、维护模式、取消、撤权事务守卫需独立完整验收。这里只作后续方向，不把合并查询视作已经安全实现。

建议分配顺序：A（单文件且证据直接）→ B（单文件但必须保住旧题组身份）→ 明确范围后研究内容证明与身份单次原子读取。第二次 R2 的共享 service 改动交整合负责人，不在本分支实施。

结构化证据见 [source-original-read-chain-2026-10-19.json](evidence/source-original-read-chain-2026-10-19.json)。完整 source map 调用栈、两次生产装配 fixture、绑定值 hash 对照、SQL 探针和 TAP 留在独立证据包。生产延迟仍未测；没有真实 AI、生产读取/写入、CI 或部署。
