<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 确切已上传版本读取与独立发布行动 broker

基线 `6112ee8641eda611e5ef026ef419f69e1419c50a`。本增量仅增加只读内容端口、行动 broker 和合成测试；根协调器独占 `publish-cloud.mjs` 接入。没有实际请求、凭据读取、上传、切流或资源修改。

`createReviewedVersionContentReader({ request })` 返回冻结的 `read({ accountId, workerName, versionId }, { signal })`。显式注入的只读 request 仅收到固定 account `b47e61f0f5f8d4c78c85f941a07ffa50`、Worker `unncstudy-workbench` 的 HTTPS `/client/v4/accounts/.../workers/scripts/.../content/v2?version=<UUID>`，GET、redirect:error 和调用方 AbortSignal。此路径由已安装 Wrangler 4.92.0 的 `wrangler-dist/cli.js:298630` 的 `parseModules` 核对。没有默认 fetch、环境凭据、latest 回退或替代 URL。完整 multipart Response 交给既有 loader/verifier，后者验证模块集合、类型、长度及实际字节并限制读取期限；JSON/hash 表不能替代正文。

`parseReviewedPublishCommandArgs(args)` 必须明确收到四个旗标及四个单值参数，缺失、重复、未知参数均拒绝：

```text
--yes --code-only --retain-production-assets --deploy-retained-version
--expected-commit=<40位源码SHA> --expected-version=<产品版本>
--staged-version-id=<已上传UUID> --baseline-sha256=<64位canonical摘要>
```

返回冻结 scope `{ action: "select-existing-version", expectedCommit, expectedVersion, stagedVersionId, baselineSha256 }`。不读环境变量、不加载路径模块；`--stage-retained-version` 和 `action: "stage-only-upload"` 明确表示尚未实现并关闭发布。

服务器审阅组合调用 `registerReviewedPublishCommand({ actionApprovalRoot, releaseLoader, execute, now, approvalTimeoutMs })` 返回私有注册表中的 opaque handle。默认 `productionReviewedPublishCommand` 未注册；根协调器只有完成真实端口审阅后才可显式调用一次 `registerProductionReviewedPublishCommand(ports)` 安装同一进程的生产 handle，不能替换已安装端口。args、环境 JSON、克隆对象及 build verifier 不能登记行动能力；不存在动态 import 或自动安装。

`actionApprovalRoot.read(scope, { signal })` 是独立于 build anchor 的部署行动审批根，返回严格 `unnc-reviewed-publish-action-v1`：`action/accountId/workerName/sourceCommit/version/versionId/baselineSha256/expiresAt/evidence/stagedBaseline` 加 `schemaVersion`。所有目标、源码、版本、baseline 摘要均与 scope 精确一致。`evidence` 严格包含非空 SHA256：`fullCiSha256`、`independentSecurityAuditSha256`、`resourceVerificationSha256`、`backupSha256`、`rollbackSha256`。这些引用必须由独立审批根先核验对应证据及其源码/目标/基线关联；字段存在和 hash 格式正确不会自动完成真实审计或授权。

审批根携带独立保存的实际 `stagedBaseline`，broker 对有界 JSON 私有副本计算既有 `stagedEvidenceDigest`，必须等于 scope/审批里的 `baselineSha256`。固定 target/数据库、生产快照必要字段和 protectedTaskState 必须存在；深度冻结副本交给 execute，禁止再从环境 JSON 重建。完整资源、保留状态及任务证明继续由现有 remote guards 校验，broker 不替代它们。

`runReviewedPublishCommand(handle, scope)` 顺序为：校验行动审批与证据引用/expiry → 调用既有 `loadReviewedReleaseVerifier(releaseLoader, loaderScope)` 完成实际 multipart 证明 → 完整重读行动审批并比较 canonical 摘要 → 再查 expiry → 立即进入注入 execute。execute 收到冻结 `{ ...scope, stagedBaseline, reviewedBuildVerifier }`；verifier 为原 WeakMap 中的真实能力，克隆无法使用。审批读取和 loader 准备阶段总期限为 1..30000ms（默认30000），超时后不能晚到执行；execute 的部署/回滚错误由既有编排处理，broker 不重复副作用。

可信服务器 execute 必须接回既有 `publishRetainedProduction` 并保留真实 credential/lease、源码 main、实际资源/任务状态、字节 readback、最终 traffic 检查及 rollback guards。回调来源和组织上的独立审批不能靠 JavaScript 自动推断；action root 不得包装请求、环境、build evidence 或同一个构建审批来源。未完成真实独立安全审计时保持生产注册表空；被平台阻断的审计不得通过本增量重试或替代。合成 ports/tests 不表示真实审计、发布审批或生产验收完成。

定向验证仅运行新增两个测试文件与新增源码的 ESLint/Prettier；不复跑旧完整 CI/测试群，不调用实际 execute/Cloudflare transport。
