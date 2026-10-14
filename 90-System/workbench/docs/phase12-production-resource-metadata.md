<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 实际资源元数据与绑定增量接入

`scripts/production-resource-metadata-reader.mjs` 只接显式 server-owned 的只读 `request(url, init)`；不发现环境凭据、不读 D1 正文、不创建或绑定资源。

`createProductionResourceMetadataReader({request, timeoutMs?, maxResponseBytes?})` 返回本模块登记的 opaque reader。`readProductionResourceBindingObservation(reader, state)` 从固定 Cloudflare account/Worker、state 的确切 active/latest UUID 读取实际版本 bindings、settings、deployments、latest versions、production routes/custom domains/subdomain 和 schedules。两轮完整观察必须相同，bindings 必须与传入 state 一致，active 必须单版本 100%，latest 必须仍为指定版本。克隆/JSON/自造 `.read()` 不能代替此 reader。

HTTP 请求、流式正文、长度和 UTF-8/JSON 均有界；拒绝重定向、不完整分页、版本别名和元数据漂移。只返回旧 binding descriptor 及五项摘要，不返回原 settings/routes 正文。secret binding 只投影 name/type，不读取 value/text 字段。此处检查的是认证 secret **元数据**，不能以 name/type 相同声称 secret 值已被独立比对。

`createProductionBucketInventoryReader({request, timeoutMs?})` 只允许 `unncstudy-private-originals`、`unncstudy-private-clean`。它实际 GET bucket、managed r2.dev、custom domains，确认 Standard、r2.dev 关闭、custom domain 列表为空后生成严格七字段回执，供独立绑定行动审批核对。它不列 bucket 对象，不读取学习正文；已创建的空资源回执本身不授予绑定权限。

`readAndVerifyProductionResourceBindingDelta({reader,authority,proposal,phase,state})` 先实际读取，随后调用独立审批和库存校验，返回 `{bindingDeltaProof,bindingDeltaMetadata}`。将其与确切 `candidateCommit`、`candidateVersionId` 或 `candidateVersion` 一同传给既有 `assertStagedRetainedState` / `assertSameRetainedState`。baseline 全对象摘要、候选/应用 phase、source commit、实际 descriptor 及五项保留摘要全部匹配才能接受两项精确新增 R2。原快照计数、active/latest、公开版本及默认旧绑定拒绝逻辑继续生效。

五项摘要保留 non-binding settings、routes/domain/subdomain、cron、ASSETS binding/settings metadata、认证 secret metadata。`assetRetentionSha256` **只表示 ASSETS 元数据保持**：它不证明原文件字节、完整库存、路由正文或备份完整性，必须继续使用既有独立覆盖/备份 gate。

生产 registry 和发布入口仍没有登记实际 reader、审批 root 或增量 proof；本模块不会使候选上传、实际绑定或流量发布自动可执行。后续接入只能由根集成负责人在具体范围获批后组合已有 server-owned ports，不能从 CLI/环境 JSON 获取权限。

端点依据是安装且固定的官方 Wrangler 4.92.0：`wrangler-dist/cli.js` 中 `src/config/from-dash.ts` 的 production environment routes/subdomain 和 schedules 读取，以及官方 SDK `workers/domains`、`r2/buckets` 与 managed/custom domains 读取。脚本/Worker 元数据语义参见 [Cloudflare Workers API](https://developers.cloudflare.com/api/resources/workers/)，R2 参见 [R2 API](https://developers.cloudflare.com/r2/api/)。实际生产 API 响应与权限尚未在本轮读取；响应缺字段或权限不足直接关闭操作，不默认补空值。
