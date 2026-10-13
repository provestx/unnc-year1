<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# DeepSeek 人民币计价：离线事实与请求上界边界

本批从 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45` 独立开发，只新增 `cloud/pricing-offline/`、定向测试及本文。当前官方人民币价已核实；完整请求的硬费用上界仍未满足证据要求，**所有请求模式继续拒绝，live 保持关闭**。离线 token 算术、图片 token 上限和输出参数校验可供协调器审阅，不能据此登记真实执行器。

既有人民币平台池仍为北京时间自然日 ¥10、累计 ¥100，验收 ¥20 包含于累计。[四门禁报告](stage2-budget-gates-validation.md)及[晨间交付](stage5-morning-handoff-20261013.md)中的预算、unknown 占用和发送门禁继续适用；本文仅更新本批核实的价格与计数证据。预算批准不授予凭据配置、私人数据外发或付费调用权限。

## 版本化官方证据

`catalogue.mjs` 导出冻结的 `DEEPSEEK_CNY_CATALOGUE`。审查时间为 `2026-10-13T02:21:57Z`；24 小时有效期是本地拒绝过期的策略，不是服务商承诺的保价期。模型名只接受 `deepseek-flash`，固定记录当次文档对应的 `DeepSeek-V4.1-Flash`，币种只接受 CNY。模型、价格版本、币种或时间未知时拒绝，不做 USD 换算，不接受调用者自报单价或上界。

| 官方来源 | 本批可采用的事实 | 尚不能证明的范围 |
| --- | --- | --- |
| [中文模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) | Flash 峰值未缓存输入 ¥2/百万 token、输出 ¥8/百万 token；费用按输入与输出 token 计量 | 价格可能变动；静态快照不保证后续托管服务永远同价，亦不证明账号实际结算币种 |
| [Chat Completions](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) | 显式 `max_tokens` 为 1–393216；限制 completion；`reasoning_tokens` 是 completion 明细 | 完整输入的本地计数与当前托管计费用量等价性 |
| [图像理解](https://api-docs.deepseek.com/zh-cn/guides/vision/) | 每图最多 1024 token，逐张独立计算；每请求最多 600 张 | 图片上限不涵盖消息封装、图像占位符、其他文本及工具 schema；本批不启用 GIF、WebP 或 Files 路径 |
| [模型列表](https://api-docs.deepseek.com/zh-cn/api/list-models/)与[官方 Codex 配置](https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/codex/) | 模型示例记录 `context_window=1048576`；schema 定义为输入与输出总容量；Codex 配置也明确使用该整数 | 示例及客户端配置尚不足以绑定当前 alias 的全部 accepted/billable 输入与服务端硬上限；数值作为有来源的候选记录，未用于放行 |
| [Token 用量](https://api-docs.deepseek.com/zh-cn/quick_start/token_usage/) | 字符比例及图片尺寸计算器属于近似值；官方提供 [V4 tokenizer](https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip) | 字节数、字符比例或计算器结果不能冒充硬上界 |
| [V4.1 编码参考](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/main/encoding/README.md)与[deepseek-recipe](https://github.com/deepseek-ai/deepseek-recipe) | 官方 tokenizer 与完整消息编码参考存在，覆盖多轮、工具、思考和图像占位符 | 本批未固定下载物/实现版本、审计全部封装或证明与托管计费一致；不能称官方实现不存在 |

峰值与非缓存是保守选价：不依赖请求时间、节假日判断、预期缓存命中或赠送余额。目录保留官方 URL、核查时间、模型版本与证据状态。公开文档读取成功，直接 HTML 抓取受代理 403 限制；`rawHtmlSha256: null` 明示本批没有原始 HTML hash，不冒称已有完整原文快照。日后证据变化应新增审阅过的目录版本，不能让 env 开关或调用者字段扩充可信目录。

## 新模块的集成接口

协调器可导入以下独立离线接口；本批不修改既有 `model-pricing.ts`、budget、DeepSeek 适配器、公共契约、路由、SQL 或根依赖。

| 模块与导出 | 输入／结果 | 可使用的边界 |
| --- | --- | --- |
| `arithmetic.mjs`：`calculateTokenRateCostMicros({inputTokens, outputTokens, inputMicrosPerMillion, outputMicrosPerMillion})` | 整数 token 与整数微元单价；返回总费用的整数微元上取整 | 纯数学工具，参数中的价格没有来源可信性；不作平台报价 |
| `deepseek-cny.mjs`：`calculateDeepSeekCountedTokenCost({model, currency, priceVersion, inputTokens, outputTokens}, now)` | 使用目录峰值价；返回 `costMicros`、价格/模型版本，及 `basis: 'counted-tokens-only'`、`requestUpperBound: false`、`liveEnabled: false` | 只回答给定 token 数的公式费用；不验证这些数字覆盖某个真实请求 |
| `deepseek-cny.mjs`：`imageTokenUpperBound({model, currency, priceVersion, imageCount, format}, now)` | 仅 JPEG/PNG 范围，每图最多 1024 token，图片数不得超过 600 | 仅图像 token 成分；不能成为完整请求输入证明或图像 live 许可 |
| `deepseek-cny.mjs`：`validateDeepSeekMaxTokens(value)` | 强制显式整数 1–393216 | 不采用模型默认值；通过校验不证明完整输入费用 |
| `deepseek-cny.mjs`：`requireDeepSeekRequestUpperCost({model, currency, priceVersion, inputMode, max_tokens}, now)` | 拒绝请求，不能返回允许发送的价格对象；有效已知候选仍抛 `UNPROVEN_REQUEST_BOUND` | 文本与图片模式均关闭；无调用者价格或自报 bound 注入入口 |

`now` 接受安全整数的 Unix epoch 毫秒，默认当前时钟；定向测试显式传入合成时刻。`imageCount` 与 `format` 需由可信解析提供，函数不读取图片或证明调用者的自报元数据。

未来预算装配只能使用经审查的**请求费用上界**；不能把 `counted-tokens-only` 的 `costMicros` 当作可发送报价、预算预留 proof 或默认 trusted CNY 对象。图片成分上限同样不能单独解锁图片模式。

## 舍入、溢出及未知输入

算术使用整数，按总和计算后向上取整到微元（1 元 = 1000000 微元）：

```text
costMicros = ceil((inputTokens × inputMicrosPerMillion
                + outputTokens × outputMicrosPerMillion) / 1000000)
```

当前目录价分别为 2000000 与 8000000 微元/百万 token，因此给定 token 数的费用为 `2 × inputTokens + 8 × outputTokens` 微元。实现用大整数计算中间乘积，拒绝负数、小数、非有限数、非安全整数及无法安全返回的结果，不以浮点溢出、截断或零价继续处理。

这项 ceiling 证明的是**官方 token 费用公式的数学上取整**。官方价格页未说明逐请求最低收费、最终扣费精度或取整方向；[余额接口](https://api-docs.deepseek.com/api/get-user-balance/)示例的小数位不能替代结算规则证据，因此结果不宣称已验证的账号最终扣款上限。核查前/过期时间、错误版本、非 CNY、未知模型、未经支持的图片格式和缺失 `max_tokens` 均不能回退到估算或默认允许。

## 请求硬上界与后续验收缺口

严格请求上界至少需要以下任一路径经审查后成立：

1. 绑定当前 `deepseek-flash` 服务与价格版本的精确服务端约束，证明所有接受并计费的输入 token（包含封装、工具、思考历史及图片）均受该总容量限制。届时可按**完整 context 输入容量加显式输出上限**保守计算，不减去请求输出容量，也不必另强求逐请求 tokenizer。
2. 固定并审计官方 tokenizer、V4.1 消息/工具/图像编码参考与支持的请求字段，证明本地上界覆盖托管服务实际计费的完整 prompt；陌生字段和编码路径继续拒绝。

`1048576` 已有官方示例与配置来源；剩余缺口是其对当前托管 accepted/billable 请求的约束绑定，不能写成“官方完全没有精确整数”。每图 1024 与显式输出 393216 已有规范说明，也不能再列成未知。

真正进入真实验收前还需账号 CNY 确认、最终结算规则核实、另行授权的凭据配置/样本外发及受限真实验收，并由协调器绑定唯一人民币池、发送标记、unknown 保守占用与结算恢复。单次真实返回符合预期只能证明该样本，不能自动证明所有可能请求的硬上界。

## 本地验证入口

在 `90-System/workbench/` 运行：

```sh
node --test tests/deepseek-cny-offline-bound.mjs
```

定向测试使用纯本地合成数据，检查价格版本/时间拒绝、峰值非缓存公式、微元 ceiling、安全整数与溢出拒绝、图片成分边界、显式输出上限及所有请求模式始终拒绝。执行 SHA、实际通过数、退出码及日志由本批交付证据记录；不把既有四门禁/晨间报告的历史结果转记本批新模块，也不据本地通过宣称真实模型验收。

本批不读取真实 key，不向 DeepSeek API 发送请求，不充值、配置生产、集成或部署；公开官方文档核查属于价格证据读取。
