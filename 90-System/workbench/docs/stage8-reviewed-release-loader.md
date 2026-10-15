<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 审阅发布证明 loader 第一增量

基线为 `ea4ecf991f31c244a8bb6353e3bb3d2e6b38df3a`。新增纯服务器 loader，独立审批根、实际构建输入及完整模块字节一致时才返回既有 opaque verifier；返回前完成一次确切已上传版本的完整字节回读。之后 `remote-code-release.mjs` 原有两次字节验证继续使用该 verifier，并再次校验审批根与构建输入。生产 CLI 仍关闭；本增量不读取凭据、不安装生产端口、不上传、不创建资源、不迁移、不切流。

## 接入 API 与信任边界

```js
const loader = createReviewedReleaseLoader({
  approvalRoot, // 独立控制且经过审阅的审批读取端口
  evidenceStore, // 构建/上传记录，单独读到仍不可信
  buildInputReader, // 原子源码快照、配置/锁/工具链字节与实际 child 记录
  moduleReader, // 按完整清单逐项读取真实构建模块字节
  uploadedVersionReader, // 对确切 account/Worker/version 的完整 multipart Response
  now, // 服务器时钟；默认 Date.now
  transportTimeoutMs, // 默认 30000，允许 1..30000；不得扩大既有上界
});
const verifier = await loadReviewedReleaseVerifier(loader, {
  expectedCommit,
  expectedVersion,
  stagedVersionId,
});
// 根协调器在既有发布编排中注入 reviewedBuildVerifier: verifier。
```

每个读取端口只有服务器注入的 `read(query, { signal })` 回调。构造时捕获回调，不通过 HTTP、环境 JSON、标签或未验证证据的自报 hash 创建端口。`approvalRoot` 必须来自独立控制的审阅来源，不得包装同一 `evidenceStore` 或用户请求；同一对象或同一回调被直接拒绝。函数来源与组织上的独立审阅不能靠 JavaScript 自动判定，属于根协调器的服务器装配审阅责任。拥有构造器的可信服务器代码可注入合成端口；这不等于真实生产审批。

loader、verifier 均以私有 WeakMap 保存能力，JSON/克隆对象不能替代。`productionReviewedReleaseLoader` 不在注册表中，调用即拒绝；没有注册 API、默认 fetch、凭据读取、环境开关或降级路径。异常只返回关闭发布的通用消息，不附原始响应、路径、字节或凭据。

## 读取约定

`approvalRoot.read(scope)` 返回严格 `unnc-reviewed-release-anchor-v1` 对象，只包含：

| 字段 | 约束 |
| --- | --- |
| `approvalSha256` | 独立审阅固定的 approval canonical SHA256，不从待验证 bundle 重算并授信 |
| `accountId` / `workerName` | 固定为既有 verifier 的 `b47e61f0f5f8d4c78c85f941a07ffa50` / `unncstudy-workbench` |
| `sourceCommit` / `version` / `versionId` | 与 scope 的确切源码 SHA、产品版本、上传 UUID 一致 |
| `sourceManifestSha256` / `configSha256` / `lockSha256` / `toolchainSha256` | 审阅固定值，必须与实际读取字节及 build evidence 一致 |
| `expiresAt` | 有效的服务器毫秒时间，与 approval 完全一致；异步读前后重查 |

`evidenceStore.read({ approvalSha256, sourceCommit, versionId })` 只返回 `approval`、`buildEvidence`、`uploadReceipt`、`artifactManifest` 四组对象。原有 schemas 与 canonical digest 继续由既有 verifier 验证。build evidence 另包含 `sourceManifestSha256`、`configSha256`、`buildRun`；锁与工具链字段复用原 schema。`buildRun` 是实际 child 记录的固定快照：

```js
{
  command: ["npm", "run", "build"],
  exitCode: 0,
  signal: null,
  spawnError: null,
  timedOut: false,
  timeoutMs, // 1..1800000
  startedAt, // 服务器毫秒时间
  finishedAt, // >= startedAt 且总时长 <= timeoutMs
}
```

`buildInputReader.read(scope)` 返回 `sourceCommit`、`cleanCheckout`、`files`、`configBytes`、`lockBytes`、`toolchainBytes`、`buildRun` 七个字段。它必须在受控构建环境捕获实际干净源码、所用最终配置、锁、已安装工具链及真实 child 原记录，不能把 evidence JSON 原样回传作为独立观察。`files` 为 `{ name, bytes: Uint8Array }[]`。loader 对字节重算 `{ schemaVersion: "unnc-build-source-files-v1", files: [{ name, bytes: byteLength, sha256 }] }`，按 name 排序，使用既有 canonical digest。配置、锁、工具链对实际字节做 SHA256。源码文件与 Worker 模块路径禁止绝对路径、空段及 `.`/`..`；集合最多 4096 项、单项最多 64 MiB、总计最多 128 MiB。配置/锁/工具链各最多 4 MiB。

`moduleReader.read({ sourceCommit, name, bytes, sha256 })` 返回清单中的实际 `Uint8Array`；长度与字节 SHA256 完全匹配才接受。既有模块清单的入口、集合、类型、重复项等检查保留。

`uploadedVersionReader.read({ accountId, workerName, versionId })` 返回真实 `Response`，保持原 verifier 所要求的 `cf-entrypoint` 与完整 multipart body。标签不授信，返回 JSON 或 hash 表不能替代完整上传字节。loader 首次回读与后续原 verifier 回读均在流读取前后重新加载同一个独立 anchor、实际输入、实际模块；同一版本第二次字节变化仍拒绝。总读取期限不超过原 30 秒，首次读流共享 loader 的取消信号；之后使用原 verifier 每次独立的期限。响应体中断、无限等待或超界均拒绝并取消读取。

受控输入端口须提供一致的原子快照，生产装配应使用审阅固定的不可变构建目录；此模块不创建跨进程文件锁。公开资产的保留/替换、真实运行配置的资源绑定与上传 readback 由原 retained 发布及下一层资源装配独立验收，完整代码模块证明不能替代这些检查。

## 根协调器仍需实现与审阅的接缝

1. 在已验证候选上生成并审阅实际 source/config/lock/installed-toolchain/module/build-child 记录，提供受控只读端口；合成 fixture 不成为生产审批。
2. 明确仅 stage 上传的授权与前置构建审批，根协调器统一编排。接受上传回执后，由独立审批源固定确切 versionId、上传回执摘要和最终 approval 摘要；本 loader 只加载上传后的证据，不自行上传或以标签代审批。
3. 装配真实已获准的 exact-version 读取端口，验证资源绑定、最终 Worker 配置及资产策略；凭据配置与资源授权另依用户确认，不写入证明文件。
4. 全部装配、维护备份/独立恢复、运行安全门槛及获准的发布条件齐备后，才接入 retained CLI。被平台阻断的权限审计不得改写、换环境或借本 loader 重试。

定向验收使用新 loader 测试与原 `staged-build-provenance`、`remote-code-release` 合成测试，另运行变更文件 ESLint/Prettier。实际 child、干净源码 SHA、相关源码/配置/锁/工具链 hash 和原日志记录在本增量自有 evidence 目录；不重复已通过的完整候选 CI。

## 固定源码验收与交付

正式源码为干净 `ce42089c09dc4cad8ebfe8ddfd97998e1a019aa9`。2026-10-13 11:59:28–11:59:34 UTC 三个独立 child 均 exit0、signal=null、spawnError=null、未超时；前后 HEAD、相关源码/配置/锁、已安装依赖标识及实际 Node 二进制 hash 稳定。新 loader **51/51**，连同原证明及发布编排两个完整文件共 **95/95**，fail/cancel/skip/todo 均0；变更文件 ESLint 与 Prettier 检查通过。没有运行 build、浏览器、重复完整 CI 或生产验证。

[完整 evidence 索引](evidence/stage8-reviewed-release-loader/index.json)及其中 [原始测试日志](evidence/stage8-reviewed-release-loader/tests.log)绑定正式源码。测试日志 SHA256 为 `3f409a633fcd1e096e231d7fadcb8747b9cf172714af27371657edf3aa9f64bd`。证据后续提交只追加说明与原始文件，运行源码与上述输入未改变。预提交的合成 100ms 初始化失败和 late stream 错误单独记录于 [pre-submit-observation.json](evidence/stage8-reviewed-release-loader/pre-submit-observation.json)，不是 CI；原控制台未保存为完整 raw 文件，不能冒充完整失败日志。修复使用明确 multipart wire fixture及 guarded pull/cancel 状态，合成与生产读取上界均保留，不删除断言或 skip。

根协调器可合入运行源码及 evidence 后接下一层 stage-only 装配。**真实独立审批来源、受控实际输入读取器、确切上传 readback 和资源/资产装配仍未安装；这是真实工程与审阅缺项，不能仅配 key 就开放生产入口。**
