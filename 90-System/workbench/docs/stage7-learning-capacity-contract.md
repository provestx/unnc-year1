<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# L-FLOW-02 读取容量契约与 B 路接缝

根协调器新增 `lib/learning/response-capacity.ts`，没有修改并行 B 独占的 `lib/learning/client.ts` 或 `app/learning/PrivateLearningPanel.tsx`。wire 仍为 unnc-stage2-v1/revision6，session DTO、保存请求、operation/hash/receipt、权限、预算和 SQL 不变。**客户端尚未接通，此时不能声称 L-FLOW-02 已整体修复。**

独立审核现有 `lib/learning/domain.ts` 与 `cloud/learning/repository.ts` 的长度/数组边界：每个 UTF-16 code unit 的紧凑 UTF-8 JSON 最多6字节，覆盖控制字符与孤立 surrogate 的 JSON 转义。合法当前存储会话最多20题、每题20引用、100答案；每答案8000字符及一份评分，评分含2000字符反馈、4000字符后续题与20引用，job另带最多20份 validatedGrade。完整 producer envelope 最保守 **10,137,905 B**；旧仓储64字符时间串即使取任意Unicode的更宽边界，完整 envelope 仍最多 **10,175,033 B**。10 MiB=10,485,760 B，余量310,727 B。不是只按CJK三字节估算；source、标点、键名、UUID/sha和重复grade均计入。

| 部分（producer UTC ISO最长27字） | 保守字节上界 |
| --- | ---: |
| 单来源引用 | 112 |
| 单题 | 27,021 |
| selection | 15,320 |
| 完整 source | 555,932 |
| 单 grade item | 39,131 |
| grade set | 782,691 |
| job | 783,736 |
| 单 answer | 87,977 |
| 100 answers 数组 | 8,797,801 |
| session其他字段及标点 | 389 |
| session + envelope | 10,137,905 |

时间长度来源是 producer `Date.toISOString()`（最大27字）以及 repository 的 `max(64)`；不能用客户端没有max的 datetime parser单独推出无限字符串上界。仓储/领域 schema 若变动，必须重新核定容量，不能复用本表。

B 路完成冲突恢复后，由协调器接通以下接口：

1. 导入 `boundedLearningJson`、`LEARNING_DEFAULT_RESPONSE_MAX_BYTES`（1 MiB）、`LEARNING_SESSION_RESPONSE_MAX_BYTES`（10 MiB）。reader严格累计实际字节、fatal UTF-8、异常cancel并释放reader；渐进解码不再保留完整chunks与第二份合并字节buffer。返回值仍须经过原严格 schema/owner/source/op校验后才能使用。
2. request增加内部可选 `responseLimit` 参数，默认1 MiB；只有成功的确切 session GET选择10 MiB。receipt、history、mastery、initial以及错误 envelope仍用原1 MiB，不整体扩大其它响应。
3. 映射reader失败为原 `LearningClientError("INVALID_RESPONSE")`，保持未知提交的同 operation恢复。更新原“超大session流必须cancel”回归输入为新的session上限+1，保留其拒绝与cancel断言；不要删/skip。

已有基于e601客户端原字节的[待集成最小补丁](patches/stage7-learning-session-reader.patch)。补丁只是review材料，不盲目覆盖B的新409分类/恢复；协调器在B交付后按其最终文件适配。根侧新 `tests/stage7-learning-capacity.mjs` 验证44份完整答案可读、最大数组/JSON转义与实际仓储decoder和客户端schema一致、不同Unicode分片精确、超限cancel及非法UTF-8拒绝。这些是**reader/DTO契约验证**，不是当前未接通客户端队列或生产验收。

最终必要验收：在实际 client + HTTP handler + SQLite/本地D1上连续合法保存44份8000字符CJK答案，再刷新完整回读；结果丢失后的相同operation重放仅一条receipt/答案。保留已提交的第44份，不删答案、不称未保存。取得B最终SHA后再固定这组集成测试，不能将临时适配器当最终源码。

Node极值reader/decoder压力观察不认证真实Worker峰值内存、GC、并发、D1行/查询上限或存储规模。当前仓储保存完整session evidence，history读取最多100份完整payload；其资源放大仍需正式装配验收，发布保持关闭。unknown预算预约和真实出站门禁不变；此契约不授予模型发送或真实资源操作。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
