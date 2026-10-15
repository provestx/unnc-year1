<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 两个私有 R2 绑定的具体审批增量

基线 `1fbfdb778143f10b9518732ac8f0d4f77e0dcbf9`。新增模块只有离线提案、独立服务器审批与 metadata 校验，没有 transport、环境凭据、资源创建、上传、绑定、切流或 secret value 读取；根协调器独占 production-state adapter/既有 guards 接入。

唯一增量是固定 account `b47e61f0f5f8d4c78c85f941a07ffa50`、Worker `unncstudy-workbench` 的两项：

```js
{ name: "MATERIAL_ORIGINALS", type: "r2_bucket", bucket_name: "unncstudy-private-originals" }
{ name: "MATERIAL_CLEAN", type: "r2_bucket", bucket_name: "unncstudy-private-clean" }
```

[官方 Workers API](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/) 的 R2Bucket 确认这些字段；Wrangler 4.92.0 `wrangler-dist/cli.js:45851` 同样生成 `r2_bucket`。官方允许可选 jurisdiction；本具体审批不允许任何额外字段，不能归一化后忽略。新增 fingerprint 是完整三字段 raw binding 的 canonical SHA256，与既有 bindingDescriptors 的算法一致；同名错误桶、额外 raw 字段及不同完整 fingerprint 均拒绝。

`proposeReviewedResourceBindingDelta({ sourceCommit, baseline, preservedMetadata })` 返回深度冻结、没有权限的 proposal。baseline 是现有 production-state 的完整安全 JSON；其 canonical `baselineSha256` 不只 hash 名称列表。所有旧 binding descriptor 字段/fingerprint、settingsBindings 原样保存，不允许新目标名称碰撞。认证 secret descriptor 只接受 `name/type`，secret value/访问器在遍历或复制前拒绝；旧未知安全 metadata 不被删去。

`preservedMetadata` 必须有五个非空 SHA256：`nonBindingSettingsSha256`、`routesSha256`、`cronSha256`、`assetRetentionSha256`、`authSecretMetadataSha256`。根 adapter 必须从实际版本/settings/routes/schedules/保留策略与只含名称类型的 auth metadata 构造这些 hash，不能让用户填写 hash 充当观察。`assetRetentionSha256` 仅钉住原 ASSETS binding/settings.assets metadata，不证明实际 ASSETS 字节；字节覆盖仍须独立 gate。完整 baseline、两确切新增、完整 expected descriptors 和这五项一起绑定 `proposalSha256`；缺证据的旧 baseline 不放行。

`registerReviewedResourceBindingDelta({ actionApprovalRoot, inventoryReader, now, timeoutMs })` 返回 WeakMap authority；两个读取端口必须独立且只由已审阅服务器代码组合，函数在注册时捕获。默认 `productionReviewedResourceBindingDelta` 永远未注册；没有生产安装入口、动态路径/env import 或 JSON 自授证。已有 A 包空资源 receipt、pure proposal 和克隆对象都不能替代新行动批准。

`verifyReviewedResourceBindingDelta(authority, { proposal, phase, actualMetadata })` 读取独立行动根，校验实际 inventory 与其 canonical receipt hash，再完整重读行动根/expiry，才返回 opaque proof。行动根严格返回 `unnc-reviewed-resource-binding-action-v1`，字段为 `action: "add-exact-material-r2-bindings"`、固定 `accountId/workerName`、`sourceCommit/baselineSha256/proposalSha256/phase/expiresAt/additions/inventoryReceiptSha256`。receipt map 严格只有两个目标 bucket；审批必须真实独立固定 scope 与已保存回执，字段格式正确不等于完成真实审计或部署批准。

`inventoryReader.read({ accountId, bucketName }, { signal })` 返回规范安全 receipt：`schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1"`、固定 account/bucket、`exists: true`、`publicDevelopmentUrlEnabled: false`、`customDomains: []`、`storageClass: "Standard"`。实际七字段 canonical digest 必须等于独立批准 map，不接受自报 receiptSha256。根 reader 只能通过显式只读 transport 从实际 fixed bucket/r2.dev/custom-domain JSON 构造此投影；原响应的其他字段可留在内存，不输出正文。存在/空桶/private metadata 不授权资源创建、数据读写或绑定。

actualMetadata 是严格安全资源投影 `{ accountId, workerName, bindings, settingsBindings, preservedMetadata }`。`phase: "candidate"` 另必须有 `candidateBindings`，active/settings 保持 baseline，只有 candidate 为 old+两新增；`phase: "applied"` 的 active/settings 均为 old+两新增，禁止 candidate 字段。所有旧字段/fingerprint、五项保留 hash 精确一致，无 replacement/removal/extra；两 phase 不能互相替用。投影只能由根实际只读 adapter 构造；本模块不替代现有版本/流量/源码/任务/快照/资产字节/回滚 guards。

`assertReviewedResourceBindingDelta(proof, { sourceCommit, baselineSha256, phase, actualMetadata })` 同步检查真实 WeakMap proof、scope、实际投影 digest 与 expiry；JSON/clone proof 无效。异步验证总期限 1..30000ms，超时后不晚到签发。真实权限审计仍阻塞，不重试/替代审计，不启用生产。验收仅新增测试文件和新增 mjs 的 ESLint/Prettier，未复跑旧完整 CI。
