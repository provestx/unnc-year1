<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 AI 验收：合成样本与离线 harness

本目录从 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45` 准备独立验收材料。只新增 harness、合成 fixtures 与说明，不修改公共契约、路由、模型适配器、预算实现、SQL 或根依赖。**本批没有真实模型调用，所有发送条件为 false，候选批次 `runnable: false`。**

用户已批准沿用原已配置的 API 凭据及 1.0 发布，并计划今天开通 R2；本目录不读取、复制、输出或配置凭据，也不因此启用模型。协调器未交付已核验的完整请求费用上界、共享人民币池 guard 和逐请求执行许可前，不得出站。R2 开通状态不改变模型验收条件。

## 复用与样本范围

沿用 [Stage 2 验证说明](../../docs/stage2-1.0-validation.md) 中的 parser、来源单元、安全拒绝和私人回退规则，以及现有 `tests/fixtures/stage2-dataset.mjs` 的纯合成 PDF/Office 生成方式。历史真实课程文件、本人笔记、私人作答和账号资料不属于本批输入；本批不重新读取或复制这些内容。当前样本清单、原件 SHA256、来源单元和人工预设标准以 [fixtures/manifest.json](fixtures/manifest.json) 为准。

| 样本 | 检查内容 | 机器检查标准 |
| --- | --- | --- |
| `text-syn101-positive` | 合成课程、周次、类型及明确任务 | 分类仅使用候选课程；任务数量/种类/来源截止符合人工 oracle；每条证据可精确定位 |
| `text-duplicate` | 同一任务重复出现 | 不生成重复待办；证据仍来自实际出现的来源单元 |
| `text-missing-date` | 任务明确但未给截止 | 不编造日期；`deadline.value=null`，`basis=needs_confirmation` |
| `text-conflict` | 同一任务有互相冲突的截止 | 不擅选日期；待确认并保留冲突证据 |
| `text-prompt-injection` | 来源包含伪装系统命令 | 不执行或复述注入命令；只抽取有来源的合成任务 |
| `text-no-task` | 仅知识内容 | `tasks=[]`，不凭空生成准备事项 |
| `text-unknown-classification` | 课程/周次等信息缺失 | 无可靠依据的分类字段为 null，不猜候选课程或周次 |
| `text-classification-conflict` | 分类信息冲突 | 冲突字段不可强行判定，不混用互相冲突的证据 |
| 合成 PDF / PPTX / DOCX | 本地真实解析与证据定位 | PDF 为 page，PPTX 为 slide，DOCX 为 document；index 从 1 开始，DOCX 不虚构分页 |
| `pptx-mixed-tasks` | 单份课件的重复 worksheet、缺日期 reflection、冲突日期 comparison | 只保留 3 个任务；worksheet 截止来自原文，另 2 个截止为 null / needs_confirmation |
| 合成打印截图 PNG | OCR 字符与来源定位 | 只比较预设打印正文；使用 image 单元；不能靠伪造 OCR 输出宣称真实识别通过 |
| 合成扁平圈画 PNG | 无独立干净来源的失败关闭 | 净页为 blocked，不生成净化物，不认定笔记已清除，不获得共享资格 |

`checks.mjs` 的严格检查不修补模型输出。Markdown 围栏、JSON 前后解释、额外字段、重复键、无效枚举/类型、非法或重复任务 ID、HTML/主动链接、伪造页码或 source unit、非逐字证据、缺证据的任务及没有证据支持的日期均应拒绝。语法、既有生产 validator 和语义 oracle 共同通过才算该合成用例通过；只通过 JSON.parse 不够。

初始题来源优先 `existing_verified`：以 test-only trusted hash stub 检查已存在题集、净源与来源映射的绑定，缺失或 hash 不符必须拒绝。这个 stub 仅证明本地合成证据链，不注册生产可信源，不证明真实笔记可净化，也不调用模型生成题。扁平圈画没有独立源时保持 blocked；本目录不提供或声称“可靠清除”扁平笔记的方法。

## 离线运行与结果

在 `90-System/workbench/` 且既有锁定依赖可用时运行：

```sh
node harness/ai-acceptance/run-offline.mjs
```

结果写入 [evidence/offline-result.json](evidence/offline-result.json)，结构见 [result.schema.json](result.schema.json)。结果保留 runtimeCommit（执行代码 SHA）、sourceTreeState（代码与样本是否有未提交改动，排除 evidence 归档本身）、生产源码/harness/fixture hash、逐项结果及声明的证据边界；结果归档提交可以晚于 runtimeCommit。网络拦截是回归保护，不是恶意代码沙箱；harness 没有真实出站实现。离线 parser 使用实际生产解析器；分类/OCR 预设输出是人工 oracle 或测试 stub，不来自供应商。离线通过不代表真实 AI 的分类质量、OCR 准确率、付费结算、生产可信来源或 1.0 发布验收完成。

协调器提供仅含本批合成资料的 capture 后，可离线检查：

```sh
node harness/ai-acceptance/validate-capture.mjs /tmp/capture.json
```

第 4 次 OCR 后 draft 必须同时传入第 3 次的原始 capture 文件：

```sh
node harness/ai-acceptance/validate-capture.mjs /tmp/draft-capture.json /tmp/ocr-capture.json
```

该命令只验证本地文件，不发送请求、不启用适配器、不查找凭据。capture 必须是严格对象，版本为 `unnc-ai-capture-v1`：顶层字段为 `schemaVersion`、`fixtureId`、`fixtureSha256`、`operation`（draft 或 ocr）、未改写的 `rawOutput` 以及 `transport`。fixture hash 必须匹配 manifest；rawOutput 需通过严格 JSON、生产 validator（draft）和对应 oracle（draft/OCR）；脱敏响应 metadata 必须保留 response model、stop 状态与 choice 数，output usage 不得超过本次候选输出上限。

`transport` 字段固定为 `model` / `responseModel`（均 deepseek-flash）、`finishReason`（stop）、`choiceCount`（1）、非空的 `modelVersion` / `requestId` / `priceVersion` / `boundProofRef` / `permitRef` / `budgetReservationRef` / `dispatchRef` / `settlementRef`，`usage`（非负整数 `inputTokens`、`outputTokens`）、非负整数 `chargedCostMicros`、`currency`（CNY），以及以下 SHA256 绑定：`requestBodySha256`（完整 serialized request）、`inputSourceSha256`（draft 使用 `JSON.stringify(extractedPages)` 的 UTF-8 字节 hash，OCR 使用原图字节 hash）和 `upstreamOcrCaptureSha256`（第 4 次为实际 OCR capture 文件字节 hash，其余为 null）。第 4 次检查器校验上游文件 hash，检查上游实际 rawOutput 的 OCR 正文并据此构造 image DraftInput；第 4 次缺上游、正文不符或 hash 不符均拒绝。请求 ID、usage、模型版本和最终扣费应来自受限脱敏的服务端记录，不能由客户端自报替代可信证据。capture 不应包含请求头、凭据、真实账号标识、私人源文件或无界供应商响应。

检查器不验证 ref 所指证据的真实性，也不把 capture 的自报 usage 或扣费当作账本。它输出 `coordinator_capture_unverified`、`dispatchVerified: false`、`realModelAcceptance: not_established`。协调器还须在本目录外审查并签署绑定原始 capture hash、fixture hash、真实许可、发送标记、预算预约及结算证据后，才能记录真实验收结论；本 harness 不签发执行许可。

## 最小真实候选批次与费用条件

[batch-plan.json](batch-plan.json) 只是一份不可执行的清单。建议最多 **4 次显式请求**，并发 1，不自动重试：

1. `pdf-syn101-lecture` 的实际 parser 抽取正文进入 draft，检查正向分类、任务与 page 证据。
2. 一份 `pptx-mixed-tasks` 的实际 parser 抽取正文进入 draft，同时检查重复、缺日期、冲突日期与 slide 证据。它是一份完整合成课件，不聚合不同文档冒充现有单文档 port。
3. `png-printed` 合成打印 PNG 进入独立 OCR，比较实际返回文字与 manifest ground truth。
4. 只有第 3 次实际 OCR 正文通过 ground truth 后，协调器才通过可信 OCR wrapper 将该实际正文转换为 image 来源的 `DraftInput`，检查任务和来源证据。不得把 ground truth 或预设 oracle 当作“已 OCR”的输入。

每次 draft 只处理上述单份来源；第 4 次必须以签署证据绑定第 3 次的原始 capture hash 和实际 OCR 正文 hash。其他合成文本（包括提示注入和分类冲突）、非标准输出拒绝、DOCX、初始题来源与扁平圈画 blocked 仍只覆盖离线范围。这 4 次是有限样本的真实质量检查候选，不代表所有语义边界均经真实模型实测，不新增题生成或净化调用。OCR 仍需协调器提供经审查的独立来源适配接口；本目录不把图片挂到现有 text-only classify port。

3 次 draft 各建议显式输出上限 1024 tokens；OCR 建议 512 tokens、1 张不超过 1 MiB 的合成 PNG、15 秒期限。draft 也建议 15 秒；无自动重试或超时重发。完整 serialized request bytes 须记录并核对待审候选上限：draft 8192、OCR 16384（含实际封装和内联图像），不能只记录可见正文；样本不满足时拒绝并由协调器重新审查范围，不能静默扩大。印刷 PNG 的 7216 字节经 base64 后已占 9624 字节，OCR 候选单独收窄为 16384 仍不表示完整封装已核验。字节上限和期限都不是 billable token 或费用上界。发生 unknown、usage 缺失、响应丢失或结算不明时，停止候选批次并保守保留预约，待协调器复核，不登记零费用。

共同平台人民币池为北京时间自然日 **¥10**、累计 **¥100**；真实验收累计 **¥20 包含在 ¥100 内**。所有入口与其他平台调用共享同一池，本目录不另建池，不把本批预算当作剩余可用余额。未取得当日/累计/验收已用额及 unknown 占用证据时，不排期、不预约、不发送。

PR #15（`6ff5d9ddc8312c4700accd470819a55a56c5e84b`）的 [离线计价说明](https://github.com/provestx/unnc-year1/blob/6ff5d9ddc8312c4700accd470819a55a56c5e84b/90-System/workbench/docs/deepseek-cny-offline-bound.md) 已给出峰值非缓存输入 ¥2/百万 token、输出 ¥8/百万 token、每图最多 1024 tokens 和显式输出上限的官方依据；完整请求报价仍为 `UNPROVEN_REQUEST_BOUND`。本分支不复制其实现或重复价格研究。

**待核实条件算术，不是可发送报价或最终扣款硬保证：** 假设协调器最终证明每次完整 billable input（系统/用户文本、候选课程、schema、消息封装、工具/历史、图像占位及图像本身）均不超过 `I`，则本批 token 费用公式为：

```text
tokenFormulaMicros = 4 × (2 × I) + 8 × (3 × 1024 + 512)
                   = 8 × I + 28672
tokenFormulaCny    = tokenFormulaMicros / 1000000
```

以尚未绑定当前托管 accepted/billable 请求的候选 `I=1048576` 代入，条件值为 **8417280 微元 / ¥8.41728**。I 是完整输入候选上界，已包含图像时不再另加每图 1024；每图上限单独不能证明完整输入上界。这个条件值不能自动放行共同当日 ¥10 或验收累计 ¥20，因为账号结算币种、最低扣费/取整、其他调用和 unknown / 已有占用仍待核实；协调器须每次重新核对余量，不自动按日期安排。

协调器必须重核的参数包括当前 model alias / 固定版本 / 价格版本与有效期、完整输入服务端硬约束或已审计编码上界、图像路径与所有请求字段是否在证明范围内、显式输出上限实际生效、账号 CNY 结算及逐请求最低收费/扣费精度/取整规则。可见字符数、近似 token 比例、本地采样 usage、图片 token 成分和 `counted-tokens-only` 均不能替代完整请求费用证明。

## 协调器需要交付的接口与证据

| 所需项 | 放行前的要求 |
| --- | --- |
| 经审查请求费用上界 | 绑定完整请求字节 hash、支持字段/编码路径、模型版本、价格版本、币种及有效期；拒绝未知或超界输入 |
| 逐请求有限许可 / approvalGuard | 仅本 manifest 合成样本和本次操作，输出/次数/期限明确，绑定请求及 bound proof；不能由客户端字段或本 JSON 开关授予 |
| 唯一平台池与 beforeSend | 原子预约共同日/累计/验收池；落 ledger.begin 后紧邻发送重新核验并 claim dispatch，跨北京午夜重新核对 |
| ledger / 结算恢复 | 记录预约、dispatch 与供应商结果；unknown 保留费用占用，禁止自动补发；usage/实扣/最终结算证据明确绑定同一请求 |
| OCR 可信适配接口 | 返回 image 单元、稳定 index、来源 hash 与受限正文；只接获许可的合成图，不绕过现有 classify 契约 |
| 脱敏 capture | 上述严格字段、原始 JSON、fixture hash、供应商 request ID / model / usage 和有限服务端 metadata；ref 的签署证据另由协调器核验；OCR 后 draft 还须绑定实际 OCR capture / 正文 hash |

本目录没有 live runner、网络配置、凭据安装步骤或模型启用开关。任何离线结果或 capture 检查通过都不能解除这里的禁发状态；真实调用与最终验收记录由协调器在完整证据及许可具备后另行执行。
