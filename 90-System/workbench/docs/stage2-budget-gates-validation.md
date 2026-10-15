<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 候选：AI 预算四门禁离线验收

运行时代码固定为 `1b28ea5a43ad9a1177f30b24239c778a1854350d`，开发分支 `codex/stage2-contracts`、draft PR #9。北京时间 2026-10-13 完成。该批次只修补预算与出站边界，未集成 PR #12、#13 或私人学习模块。

四项门禁现以默认拒绝真实出站的方式关闭：跨午夜预算占用、模拟授权与真实网络隔离、旧批改/拆题入口封口、缺可信人民币价格及输入上界时拒绝报价。**真实模型执行器尚未实现或注册，不能据此声称真实 AI 验收通过。** 用户批准的金额上限不自动授予数据发送权限。

## 实现

- `cloud/intake/budget.ts`：唯一人民币池仍为 `platform-ai-budget`，北京自然日 10 元、累计 100 元、验收 20 元包含于累计。用户或 AI 阶段不能另建人民币池；数据范围差异不铸造新额度。新增 `platform-ai-budget-v2` 状态，保存服务端 `reservedAt`、`dispatchedAt`、`settledAt`。旧状态缺字段时拒绝读取，不自动清空额度或转换生产数据。
- 发送检查发生在可能延迟的 audit `begin` 之后。`beforeSend` 原子检查当前北京日限、到期时间及一次 dispatch 标记；重复发送和 dispatch 确认丢失均拒绝。`reserved`、`unknown` 持续占用每一天；`consumed` 保守计入预留日至服务端结算日之间所有日期。跨午夜调用会多占用日期，而不会丢失发送/完成日。累计从不因日期变更重置。
- dispatch 标记后不允许 `not_sent` 退款；不同结算 hash 不允许覆盖原结果。结算前检查拒绝已知无效结果进入底层审计。底层写入或 CAS 失败仍保留预留；后续集成需继续保持审计与预算恢复一致。
- `cloud/intake/deepseek.ts`：`approved_live` 在价格与真实预算装配未齐时始终 `MODEL_DISABLED`，甚至不调用批准回调。离线 HTTP 协议测试改用 `mode: synthetic`、专用 `syntheticHttp.respond(body, signal)`；无默认 fetch，不提供真实 URL 或凭据。XTS 或调用者自称已批准的 CNY 都不能接上真实适配器。
- `cloud/model-egress.ts`：旧 `gradeItem`、`checkDrill`、`gradeItems`、`previewGrade` 及独立 `generateFollowups` 都经中央门禁；已删除 grader/followups 的直接 fetch。只有可信服务器/测试代码显式绑定的模拟回调能执行，env 对象副本、配置密钥、旧模型/URL 变量均不能取得绑定。回调仅接收请求数据和 signal；这属于依赖注入，不是对任意服务器代码的沙箱。
- `cloud/grader.ts`、`cloud/followups.ts` 固定 `deepseek-flash`、关闭 thinking、JSON、非流式、最多 8192 输出 tokens；请求总字节上限 256000。跳过题、guided 汇总和已缓存拆题无需模型绑定。拆题在 claim 前拒绝未绑定请求。
- `cloud/model-pricing.ts`：可信 CNY 目录为空，只有经过审查的版本化源码才能加入记录；调用者价格、正数预留、字节估算、零价和环境开关均不能代替价格证据。预留算法使用完整 context 输入上界、峰值未命中输入价、输出上界与整数向上取整；未证明的模型/图片路径保持关闭。没有以 USD 换算人民币或臆造价目。

## 价格证据与剩余真实调用前置

2026-10-12 18:15:54 UTC 起定向读取官方资料。[英文价格表](https://api-docs.deepseek.com/quick_start/pricing/) 可读，当前 Flash 为 DeepSeek-V4.1-Flash，价目为 USD、context 写作 1M。[中文人民币价格页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 多次读取失败，直接读取也收到代理 403；人民币现价无法核验。1M 的精确整数展开尚无严格证据，不能把约定性解释作为已核验上界。

[Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 说明输入及输出受 context 限制，`max_tokens` 限制输出。保守预留须包含完整 context 输入容量，不能减去请求的输出容量或依赖缓存命中。[Vision 官方上界](https://api-docs.deepseek.com/guides/vision/#token-usage) 明确每张图片最多 1024 tokens，因此不再称图片 token 上界本身未知；当前图片出站仍因整体人民币价格/输入界限及未装配的可信路径关闭。Files 上传/储存计费及 GIF 帧语义也未证明，不启用 Files API。

下一批真实执行器必须把可信当前 CNY 价格版本、最坏输入/输出费用、数据发送许可、同一全局池及发送/结算 ledger 绑定在一起，再统一做恢复验收。此次没有创建这种 live 注册入口；不能靠开启 env flag 或提供 API key 补齐。该批未读取或配置真实凭据、未调用付费模型、未新增付费资源。

## 有限验证与来源

[机器可读证据及日志 hash](evidence/stage2-budget-gates.json) 记录执行 SHA、是否为 dirty 树、锁文件、依赖、配置和源码指纹。锁定 node_modules 复用，不宣称新执行 npm ci。

| 检查 | 执行来源 | 结果与复用限制 |
| --- | --- | --- |
| SQLite/实际本地 D1 预算、恢复、跨午夜、禁止退款、XTS/CNY 零出站 | 干净固定 `1b28ea5` | 21 passed，0 failed/skipped；Miniflare 临时 D1、禁止外部服务，没有生产数据库 |
| 最终中央门禁：未绑定/复制 env 拒绝，固定 Flash 模拟请求 | 干净固定 `1b28ea5` | 2 passed，0 failed/skipped；仅补查随后变化的 graderModel 签名与中央模块 |
| AI 草稿及价格拒绝 | `2fbc05d` dirty，相关最终源提交于 `10020e0` 且随后未变 | 23 passed，0 failed/skipped；按相关源码一致性复用，不称最终干净 SHA 重跑 |
| 旧批改、预览、drill、拆题、迟到 claim 回归 | `2fbc05d` dirty，提交前模拟实现 | 60 passed，0 failed/skipped；运行后只有 graderModel 无用参数签名及中央文件格式差异；未记录启动时完整源码指纹，保留为支持证据，不声称严格最终 SHA 复用 |
| Worker/server/client/SSR 构建、TypeScript、受影响文件 lint/格式 | 干净固定 `1b28ea5` | 全部通过；构建既有 proxy/chunk/plugin/动态路由分类提示，不属于生产资源测量 |

首轮 15 预算检查包含于最终 21；单独 9 audit-usage 包含于 60；最终 2 检查也覆盖其中已有断言。不累加重叠项，不宣称新全套浏览器验收或全库审计。未删断言或 skip 测试；test-name-pattern 只选择受影响检查。

原三修补的 R2 上限及 orphan claim/reference fence 文件（`adapters.ts`、`repository.ts`、`service.ts`）与 `3e3170d` 完全相同，复用[原有限验证](stage2-offline-foundation-validation.md)及其 SHA/配置，不重跑未改解析/清理模块。此次独立六文件只读审查没有发现真实出站、退款或跨午夜漏日限；审查建议的结算前审计检查另固化于 `1b28ea5`。

## 集成交接

集成负责人独占预算/价格/出站装配、公共接口、路由入口与共享 migration。账户身份实现者继续独占账户显示/登录模块及定向测试；材料实现者继续独占个人原件优先、净副本共享及贡献者显示模块和定向测试。两方都不修改 `cloud/model-egress.ts`、`cloud/model-pricing.ts`、`cloud/intake/budget.ts`、`cloud/intake/deepseek.ts`、公共 router 或 migration；由集成负责人在本 SHA 后合入并统一安全/恢复验收。

PR #12/#13 和私人学习模块仍未集成。本批不合并 main、不迁移/部署、不任免真实账号或更改 provest/destiny 私人数据。生产仍是已验收的 v0.5.13。
