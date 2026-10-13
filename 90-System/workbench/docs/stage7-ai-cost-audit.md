<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage7：固定候选 AI 安全与费用独立审计

审计候选 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，应用源码 `8fbc417a2677023458b413c7c09378c437a155d5`，交接与原证据 `0f5c662545e45b969a6b8dc49576714299077af0`。本路分支 `codex/stage7-ai-cost-audit`；局部补丁固定于 `43736936b363c4ba086f3f3be194f99923210daf`；依赖恢复后的定向复验及学习 HTTP 观察固定于 `5558d4d3b8e7cbe8ebae5d99c12286fc7918f71d`。主协调器 `01a12fd6-bfb0-76a7-bb96-4a396b7860dc` 负责入口、公共契约、预算装配、迁移与最终集成。本报告没有审计后来推进的主线 HEAD。

结论：真实 AI 仍须保持关闭。两项生产适配器的严格输出放行前缺口交协调器统一处理；本路仅修复一项离线 capture 函数的证据完整性问题。成功执行的观察用例证明了缺口存在，不能当成安全 schema 或真实 AI 验收通过。所有输入都是合成材料；真实模型调用、计费、生产资源写入、凭据读取和部署均为零。获取固定 Git 源码、锁定开发依赖及推送审计分支不属于资料/模型出站。

## 关键阻塞与责任

| 严重性 | 固定源码位置 | 触发与结果 | 处置与现有覆盖 |
| --- | --- | --- | --- |
| P1，已知发布/真实执行阻塞 | `cloud/model-pricing.ts:31`、`cloud/intake/deepseek.ts:204`、`cloud/model-egress.ts:72` | PR15 目录记录了人民币价格事实，但完整 accepted/billable 输入硬上界、账号实际 CNY 结算、逐请求发送许可、共同预算/dispatch/结算装配及独立 OCR 路径尚缺。任何凭据、env 或 counted-token 数值都不应启用调用 | 保持关闭，由协调器装配。新离线接缝证明价格算术返回 `requestUpperBound:false`，请求报价 `UNPROVEN_REQUEST_BOUND`，实际 `approved_live` 为 `MODEL_DISABLED`，approval、ledger、注入 fetch 调用均为零。不是线上漏洞 |
| P2，上传原始 JSON/envelope 接缝 | `cloud/intake/deepseek.ts:182`、`:359`、`:368`；对应 `harness/ai-acceptance/checks.mjs:16`、`:127` | 重复内部键、重复 envelope `model`、两个 choices、对象形式 `choices` 均被实际 syntheticHttp 适配器接纳为 `succeeded`。PR18 原始 parser 会拒绝重复键，capture 要求单 choice | 协调器提取共同严格原始 JSON 校验；要求 choices 为长度 1 的数组，检查固定 model/stop 后再验证严格草稿。现有 schema 用例只检查解析后的对象，没有这些歧义响应覆盖。新增五场景合成复现中的前四项确认此问题 |
| 观察，非已证实缺陷；撤回此前 P2 定级 | `cloud/intake/deepseek.ts:351`、`:402`、`:417`；`cloud/learning/model.ts:190`、`:203`；`cloud/intake/budget.ts:221`、`:439` | 合法内容缺 usage 时允许返回，同时账本/预约保持 unknown。实际隔离学习 HTTP 已确认 grade 完成，unknown 预约仍占 ¥1，同操作重试只回读 receipt、不再发送；混合上传/学习池仍拒绝超过 ¥10 的预约 | 这符合既有保守占额契约，没有证明日限、累计、退款或重发边界被违反。`tests/stage2-intake-ai.mjs:545`、`tests/stage3-learning-model.mjs:504` 明确允许该行为。PR18 要求停止未来真实候选批次，但当前没有 live runner；不能据此禁止现有合法结果返回。本路不修改该行为或释放 unknown。原复现保留为观察及未来执行器验收条件 |
| P2，旧批改严格输出缺口 | `cloud/grader.ts:95`、`:142`、`:150`、`:160`；`cloud/followups.ts:119` | 在可信服务器显式绑定的合成响应下，旧 grader 接受包裹文字、重复 verdict、额外字段、字符串 `core_error`、错误 model、非 stop 和多 choices；字符串 `"false"` 被转成 true。本轮单一响应同时证明上述缺口，未逐项独立归因。followups 的宽松解析仅静态核查 | 协调器统一严格 schema、布尔类型及响应边界。中央门禁仍拒绝未绑定 env、示例凭据和 env 副本，既有旧入口均通过它；没有真实出站绕过。旧入口回归仅复用既有原 SHA 证据，不能以旧成功判定测试证明严格输出 |
| P3，已局部修复，离线函数证据完整性 | 候选 `harness/ai-acceptance/captures.mjs:19`、`:20`、`:22`、`:23`；补丁 `:19` 起 | 导出 `verifyCapture` 以 `upstream.bytes` 计算绑定 hash，却验证独立 `upstream.text`。错误日期 OCR bytes 加正确 OCR text 被接纳。CLI 原本从同一文件派生两者，实际 CLI 对该错误文件拒绝，因此不是 CLI/生产漏洞 | 只从最多 128000 字节的 Uint8Array 严格解码一次；旧 text 若存在必须一致；所有后续检查使用字节派生文本。新增六项定向回归通过。所有成功 verdict 仍 `coordinator_capture_unverified / dispatchVerified:false / realModelAcceptance:not_established` |

## 费用、来源与安全边界

共享人民币池仍为 `platform-ai-budget`：北京时间自然日 ¥10、累计 ¥100、验收 ¥20 包含于累计。新增检查使用实际一次性 Miniflare D1 与现有 `D1BudgetStateStore/FiniteBudgetGuard`，混合学习 resource 及上传 intake 预约；未知学习预约占 ¥1，另九个上传预约填满日限。重新构造 guard、相同请求重试及北京跨午夜后仍只有十个预约、总占用 ¥10，第十一个被拒绝；unknown 不退款、不重复 dispatch。最初该检查没有调用学习 bridge 或完整 HTTP 应用；依赖恢复后新增两项实际隔离 HTTP 检查，经过现有学习 bridge 确认响应丢失与缺 usage 均保守持有预约，未扩展到身份权限审计。累计/验收耗尽数值边界、CAS 丢失、发送/结算跨午夜和旧状态拒绝仅保留原预算证据作为历史支持，不冒称本轮重新通过。预算文件相对1b28已有资源域扩展，不能把该整文件当逐字节未变复用；本轮没有重新耗尽 ¥100/¥20。

PR15 的 counted-token 算术与请求准入严格分开。新拒绝探针在目录核验时刻注入固定时钟，使用 token 数字仅测试拒绝接缝，不证明当前价格或完整请求 token 上界；`costMicros:2105344`、条件批次 ¥8.41728 都不是许可。无新的官方价格查询，无 tokenizer 下载，无 Files/图片真实出站。

来源单元、逐字摘录、禁止主动内容和明显注入语句的确定性规则仍在 `lib/intake/validation.ts:40` 起；这些规则明确不保证识别所有提示注入。重复键复现说明在解析前的危险值可被覆盖、无法被后续对象校验观察，所以需要原始 JSON 层的拒绝。题 proof 静态审查核对了 `cloud/materials/question-evidence.ts:20` 的唯一 verified 行、版本/manifest/set revision，以及 `cloud/materials/service.ts:179` 起的完整题集 hash、净页 hash、excerpt hash 和来源 unit 绑定，缺证据关闭。未发现新题源绕过，但真实来源签署、OCR/capture 与生产账本认证仍未装配；本轮不把合成 trusted stub 当生产 proof。

## 新验证、复用与限制

2026-10-13 补充核对撤回“缺 usage 返回结果”为 P2 的定级；此前证据索引中的定级仅是已撤回判断。未知计费保守占额本身正确，实际未证明产品或预算违规。两个固定包已各用一次有限下载恢复，archive 的 SHA512 与候选 lock 完整一致，解包及依赖 overlay 只在 /tmp 与本路 node_modules 内，未运行 package scripts、未修改锁或共享依赖。资料/模型出站仍禁用。

| 来源 | 实际结果与范围 |
| --- | --- |
| 干净固定复验 `5558d4d3b8e7cbe8ebae5d99c12286fc7918f71d` | 混合 D1/旧入口观察 **2/2**、capture 回归 **6/6**、实际学习 HTTP **2/2**，三个独立 child 均 status0/signal=null，fail/skip/cancel0；captures 与三个测试文件 lint 通过，三个测试文件格式检查通过。执行前后 clean，源码 hash 稳定。capture 保留原 harness 格式，不属于仓库 format glob；未宣称此文件格式重排或整仓 CI 通过 |
| 首次恢复后 HTTP 支持运行 | **1 pass/1 fail、child1**：第二项测试误期望顶层 `state`，现有路由实际返回 contractVersion/receipt；该次并未执行完 unknown 状态断言。源码快照和结构化失败记录保留，未保存完整 stdout，不冒称有原始日志。修正测试为准确 receipt 和持久 session/ledger/pool 断言后，在上述干净固定 SHA 完整通过 |
| 干净固定补丁 `43736936b363c4ba086f3f3be194f99923210daf` | 新 D1 混合资源池/旧 grader 观察 **2/2**；OCR 绑定回归 **6/6**；两个独立 Node child 均 status0/signal=null，fail/skip/cancel 均0。三个文件定向 ESLint status0。执行前后 clean，定向源码 hash 稳定。没有把旧 grader 的缺口观察算为安全验收 |
| 同一固定补丁 | 格式检查 childstatus1，缺少 `node_modules/prettier/bin/prettier.cjs`；**未通过**。没有完整 type/build/CI 重跑；生产代码除离线 capture 一处未变，旧应用构建证据保留原 SHA |
| HEAD4670，相关目标文件与候选一致的支持复现 | 上传五种响应及四种 baseline capture 分支的原始 JSON 结果。记录其实际来源，不宣称整工作树当时 clean；captures 局部修改不影响上传目标文件 |
| 首次新增完整 HTTP 探针 | **0 pass/3 fail**：前两项未到业务运行，bundle 缺少锁定 `@noble/hashes@2.4.0`；第三项观察本身成立，但测试误期望整个 usage 为 null，实际是带 null tokens 的 metadata 对象。原脚本及完整日志保留，后续独立观察已纠正断言。没有把未执行的学习 HTTP unknown 成功提交写成通过 |
| 依赖 | 复用环境既有 node_modules，未 npm ci；Node24.19、Miniflare4.20260515.0、Wrangler4.92、夹具 esbuild0.27.3、zod3.25.76 等逐项记录。初始依赖图不完整，缺少 noble/prettier；offline npm pack noble 因 ENOTCACHED 失败。当时无网络包下载。后续只下载 noble2.4.0/prettier3.9.10 并核对 lock 完整性，采用本路隔离 overlay；所需检查已恢复，未运行完整 npm ci 或证明整个依赖图等价，无锁变更 |
| PR15/PR18 历史证据 | pricing 7 文件、PR18 生产11/harness11 目标文件相对 `6ff5d9ddc8312c4700accd470819a55a56c5e84b` / `139b2ab6dc43d0f5acb80c40e416f92db397cf71` 与4670逐字节一致；本路只改 captures。PR15 原11、PR18 原138（runtime `7f07bbe738b50f78653c55125ea026285c453311`）仅按原来源复用；captures 变化后不能用原138替代新该接缝验收 |

机器证据索引为 [stage7-ai-cost-audit.json](evidence/stage7-ai-cost-audit.json)，最初固定 SHA 记录为 [formal-result.json](evidence/stage7-ai-cost-audit/formal-result.json)，依赖恢复后的正式结果为 [restored-formal-result.json](evidence/stage7-ai-cost-audit/restored-formal-result.json)。可运行三组定向检查：

```sh
node --test --test-reporter=tap --test-concurrency=1 tests/stage7-ai-cost-seams.mjs
node --test --test-reporter=tap --test-concurrency=1 tests/stage7-capture-binding.mjs
node --test --test-reporter=tap --test-concurrency=1 tests/stage7-learning-usage-observation.mjs
```

目录中的 baseline `.mjs` 是原始复现脚本/源码快照，保留当时绝对路径与 HEAD 检查；不是在任意最终 HEAD 上自动可运行的 CI 命令。新定向 tests 才是补丁后的可复现入口。本路学习 HTTP 和新增测试格式检查已恢复并通过；未执行整仓 type/build/完整 CI、生产/真实模型验收。协调器统一处理两项严格输出接缝与真实执行器装配；unknown 占额行为无已证实缺陷，不要求改动。本路不合 main、不部署。仓库要求的对话重命名因当前工具无该能力而未执行。
