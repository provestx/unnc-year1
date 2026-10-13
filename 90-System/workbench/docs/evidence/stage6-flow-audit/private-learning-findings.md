<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 私人学习数据流定向审计

审计候选：`4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`；应用/构建源码：`8fbc417a2677023458b413c7c09378c437a155d5`。本路只检查私人草稿、保存、批改取消、历史及恢复的幂等/边界。公共源码、SQL、权限、生产装配和发布均未由本路修改。

发现两项 P2 功能缺陷，均为候选代码在隔离合成场景中的结果，不能称为线上漏洞。此次执行实际 HTTP handler、实际 learning client 和内存 SQLite/D1 shim；材料、账号及持久行全部为合成数据，模型装配 disabled、模型发送计数为 0，没有外部 HTTP、生产 D1 或 Miniflare runtime 新验收。

## L-FLOW-01：确定性版本冲突后，原操作永久占据核对队列

- 严重性：P2。两个标签页/进程编辑同一会话后，旧页面不能继续保存、切换历史或重新打开当前状态；刷新可以重新获取状态，但未保存输入只在页面内存中。
- 源码位置：`lib/learning/client.ts:417` 在 pending 存在时拒绝新操作；`:434`–`:455` 无错误分类或显式放弃入口，仅在 mutation 与 owned readback 均成功后清空 pending。`cloud/learning/service.ts:248` 对过时 expectedRevision 确定性拒绝，`:264`–`:286` 才是后续保存路径。`app/learning/PrivateLearningPanel.tsx:189`–`:196` 将该错误视为未核对；`:206`、`:229`、`:256`、`:369`、`:421`、`:430` 把历史、输入和其他操作锁住，`:280` 仅提供原操作重试。
- 触发：A 已持有 revision R；B 用 R 成功保存为 R2；A 用 R 保存自己的新输入，服务器返回 409 REVISION_CONFLICT。
- 最小复现：脚本第一个用例使用真实 HTTP 路由推进 B 的保存，然后通过真实客户端队列保存 A。查询 `private_learning_operations`，A 的 operationId 下 `route='save'` 数量为 **0**，证明本次拒绝未提交；相同 operation/body 重试 2 次，累计 3 次均为 REVISION_CONFLICT，`queue.hasPending=true`；最新 owned session 可以正常读取，传入 R2 的新操作却被 PENDING_OPERATION 拒绝。持久答案仅为 B 的合成答案。
- 已有覆盖：`tests/stage3-learning-service.mjs:386` 验证并发 CAS 仅有一个赢家；`tests/stage3-learning-client.mjs:204` 验证丢响应保留原操作，`:232` 验证不匹配回执不能推进，`:256` 验证有效回执后接受更高的当前 revision。它们没有把“已验证的确定性拒绝”接到客户端恢复/UI 锁定流程。
- 建议：在保留草稿的前提下增加明确的冲突恢复动作，读取/校验当前本人状态，确认原操作没有可重放的成功回执后清除该被拒绝操作并更新 revision，再允许用户决定如何保存。区分 mutation 阶段确定性未提交与已收到回执后的 readback 失败；不得对网络异常、INVALID_RESPONSE、未知提交、GRADE_UNCERTAIN 或所有错误统一清 pending，不自动覆写并发结果。
- 修复后必须新增验收：两标签页的 stale 保存保留 A 的输入，显示/取得 R2，使用新的 operationId 保存一次；原拒绝操作没有持久回执。保留现有“提交成功但丢响应”同 operation/hash 重试只写一次用例。

## L-FLOW-02：合法累计作答超过 1 MiB，已保存会话不能被客户端恢复

- 严重性：P2。单次作答在规定内，正常连续保存却形成 UI 不能读取的持久会话；最后一次保存确已提交，继续核对不会重复写，但永远不能解除 pending。刷新后重新打开同一会话仍失败。
- 源码位置：`lib/learning/domain.ts:66` 允许每次 8000 字符；`cloud/learning/service.ts:269` 只限制 100 次累计作答，`:271`–`:278` 每次追加，`:179`–`:204` 返回完整数组。`lib/learning/client.ts:233`–`:249` 对整份 JSON 限制 **1048576 字节**，`:59` 接受最多 100 份答案，`:444` 要求读取完整会话才能清除 pending。
- 触发：同一会话连续保存 44 次各 8000 个中文字符的合法作答，尚未达到服务端 100 次上限。
- 最小复现：脚本第二个用例经真实客户端队列保存前 43 次均成功；第 44 次服务器保存并返回有效回执，随后的真实 session readback 返回 **1063187 字节**。最后保存请求为 **24242 字节**，符合 HTTP 的 64 KiB 输入上限。客户端抛 INVALID_RESPONSE，`queue.hasPending=true`。数据库中第 44 次原 operation 数量为 **1**，session 有 **44** 份答案；相同 operation 重试仍为 INVALID_RESPONSE，回执仍仅 1 条、无重复答案，直接 `client.session()` 也失败。
- 已有覆盖：`tests/stage3-learning-client.mjs:381` 验证超大流式响应被拒绝，但没有验证“服务器允许保存的累计会话”是否仍落在响应上界内；服务/仓储既有丢响应、历史重放用例证明幂等，不覆盖合法长作答的累计大小。
- 建议：由协调器统一请求/存储/响应的容量契约，按实际 UTF-8 JSON 字节数（包含转义、题源和反馈）证明上界。选择有界分页/历史正文读取，或明确的服务器累计容量门禁与可恢复的旧超限会话路径；若扩大客户端上界，须先证明最坏合法 DTO 与 Worker/浏览器资源上限匹配。不能只把此次最后保存视为失败、删除它，或只在 UI 截短答案；现有超限会话必须有读取恢复方案。
- 修复后必须新增验收：ASCII/CJK/emoji/JSON 转义输入在允许总量内可保存和刷新读取，越界在写入前给出确定性结果；丢响应重放只提交一次；已有超限历史能读取/分页且不静默丢答案。

## 证据与既有验收复用

- 本次历史执行命令：`node --test --test-concurrency=1 tests/stage6-flow-learning-audit.mjs`，Node `v24.19.0`，exit 0，2 个“缺陷存在断言”通过、0 failed/skip。**这证明两个缺陷仍存在，不是功能修复通过。** 原日志为 `learning-repro.tap`，其中两行 `FLOW_LEARNING_*_REPRO` 保存具体结果。
- 协调器要求将脚本移出回归目录，现在为 `repro-learning.mjs`；只调整 app/fixture 的相对路径，未再次执行业务用例。复现命令为 `node --test --test-concurrency=1 docs/evidence/stage6-flow-audit/repro-learning.mjs`。原执行脚本 SHA-256 为 `9fd96a86c236be6c45b372d85793bddd157095b79b320a8642948863d3107cbb`；迁移后脚本和所有关键源 hash 在 `learning-source-hashes.json`。历史日志 SHA-256 为 `96cfddbdb0817590d1d2a6f1c5dac11ff4fb908a5b3b9922e7aea9f0567c9f6c`。
- 原路径脚本 ESLint/Prettier 检查均 exit 0；迁移后仅核对路径存在、语法和格式。未运行整库、browser、build、生产/付费模型及 D1 runtime 验收。
- `docs/evidence/stage3-private-learning.json` 的 145 项验证仍绑定 `d485f8fd7c3ad1e954d29a3abfcaee2dc646f302`，不改称为本轮测试。当前 service/repository 在此之后增加 qualificationRevision/readOnly 历史恢复处理，测试文件 service/repository SHA 与旧证据相同。
- `docs/evidence/stage3-development-integration.json` 的 HTTP 10/10、浏览器 3/3 绑定 `0d186668ed8589a24e370c43e1114bd0a2aa1882`；`docs/evidence/stage4-development-integration.json` 的学习服务定向 6/6、客户端 10/10 绑定 `2abce3b6202369b11d6ee12d2d0148e4f796aabb`。Stage6 维护 HTTP 5/5 保留在 `docs/evidence/stage6-maintenance-assembly.json`，绑定 `7c9b6886ed1440c3ca46d161237c30a30e8b3f9e`。本轮不重复这些整组，也不改旧证据 SHA。
- 同页取消静态观察：`cloud/stage2-router.ts:325`–`:332` 在返回 grade receipt 前等待执行，Panel 等待期间 busy 锁住取消按钮。此次没有 browser/延迟输运复现，**不列为正式 finding**；已有服务/独立 HTTP 取消证据不能证明同页按钮可用。

本路的剩余阻塞为两项跨客户端/服务契约恢复修复及修复后的定向验收，交协调器统一集成。本路没有提交、推送 PR、合并 main 或部署。当前工具没有对话重命名能力；已向父协调器说明 AGENTS 的该工具限制。
