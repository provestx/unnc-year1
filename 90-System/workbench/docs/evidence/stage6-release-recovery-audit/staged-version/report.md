<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 6 retain / candidate version boundary audit

固定候选：`4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`。应用/构建来源：`8fbc417a2677023458b413c7c09378c437a155d5`。

范围：只读 `retain-production-assets.mjs`、`release-version.mjs`、`remote-code-release.mjs`、其直接调用的 production state guard 与相关离线测试；阅读 `AGENTS.md` 和 `docs/stage6-production-assembly-review.md`。本工具没有对话重命名接口。未重复 PR16 的固定 40 文件哈希检查。

## 关键结论：P1 发布前候选身份未绑定（条件性发布阻塞）

- `scripts/production-release-state.mjs:345`–`362` 读取版本详情后只返回 bindings；`408`–`421` 的结果没有候选注释、源码 SHA、产品版本或已审查构建摘要。
- `scripts/production-release-state.mjs:485`–`509` 的 `assertStagedRetainedState` 只要求 candidate UUID 等于 latest、旧 active/public build 未变、candidate bindings 与基线一致。其参数没有 expectedCommit / expectedVersion，无法拒绝绑定完全相同的错误构建。
- `scripts/remote-code-release.mjs:163`–`164` 及 `203`–`217` 在上述校验之后直接选择 candidate UUID 的 100% 流量；`195`–`201` 的 exact main 校验只绑定调用方声明的 SHA 与 remote main，没有把该 SHA 绑定 candidate UUID。
- `scripts/remote-code-release.mjs:221`–`232` 才执行公开版本和提交验证。因此当前“切流后发现并回滚”的机制，不能替代切流前候选身份准入。

触发条件：用户或 CI 传入另一已上传、是 latest、与旧生产资源描述完全相同的 staged UUID，并同时传入旧生产保留基线与当前批准的 expectedCommit/expectedVersion。无需新资源、secret 变更或 D1 写入。此处是部署输入误配/证据混用的防线缺口；不能由本离线结果认定目前生产已经发生错误切流，也不是公开网页的未认证攻击路径。Stage 6 的生产 runtime/资源装配仍未完成，仍须保持 closed。

复现：`node /tmp/stage6-retain-audit/repro-staged-provenance.mjs`。该脚本读取固定候选的真实 reader、真实 staged/final retained guards、真实 task-proof guard，通过 esbuild 执行真实 remote orchestration；只有文件写入、spawn、lease、传输和 public verifier 注入合成实现。`globalThis.fetch` 设为立即失败，process env 编译为合成 lease owner。

合成远端 candidate annotations 为 `v0.5.13` / `cdcd...`，批准声明是 `1.0` / `abab...`。真实 reader 丢弃候选身份，真实 staged guard 返回 true。记录的选择顺序是：

1. `bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb@100%`（错误候选）
2. 合成 public verifier 在选择后拒绝 wrong commit
3. `aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa@100%`（已知旧版本）
4. 真实 retained guards 与 task-proof guard 校验回退，记录 `rollback-verified`，最终 release 仍返回失败

这证明的是准入边界和选择顺序，未使用真实 provider、公开站点或生产凭据；public verifier 在本新增复现中是明确注入的合成回调，不把它写成真实线上验证。

证据：`repro-result.json`、`repro-orchestration-log.json`、`repro-output.log`；结果含 `stagedGuardAcceptedWrongCandidate:true`、两个 candidate identity projection 均 false、真实网络请求 0、真实部署 0。

已有覆盖：本次以空进程环境运行以下精确命令，实际 73 / 73 通过，原始日志 `existing-tests.tap`：

```sh
env -i PATH=/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin:/usr/local/bin:/usr/bin:/bin CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false node --test tests/retain-production-assets.mjs tests/remote-code-release.mjs tests/production-release-state.mjs
```

这是辅助定向验证。测试运行前未采集即时 HEAD 与 clean/dirty 状态，不能称 clean 固定 SHA 验收；本审计首次读取 HEAD 是 4670，运行后观察共享 maintenance 文件 dirty，随后其他 agent 提交使 HEAD 成为 `002039027ed5ea9716639e12c70c20359422c59e`。测试后小范围 `git diff --exit-code` 确认五个相关 script 和三个相关 test 在 `8fbc417` 到 `4670` 无差异，当前工作区对 HEAD 也无差异。新增复现另在结果 JSON 单独记录即时 executionHead / executionWorktreeStatus，将 auditedBaseline 与执行 checkout 区分。

`tests/remote-code-release.mjs:127`–`134` 的 fixture staged/released 身份固定一致；`490`–`537` 测混合公开版本及发布后失败，`556`–`563` 测资源/状态 preflight 错误，但没有“另一个合规绑定候选的 UUID 与 approved SHA 不符”案例。原测试使用真实 public verifier，正好说明现有错误版本检测主要发生在 acknowledged deploy 之后。

最小建议（由协调器统一集成入口/契约）：

1. 让 stage 输出一份严格校验的候选证明：UUID、源码完整 SHA、产品版本、构建/公共资产摘要，以及对应保留基线；将原子证明贯穿上传结果、审批和 deploy，不再分别接受未绑定的 UUID / baseline / 当前 checkout 声明。
2. `readProductionReleaseState` 增加候选的安全身份元数据投影，在第一次 stage 校验和最后一次 pre-cut 校验中要求候选 UUID、版本、完整 SHA 与批准证明完全一致。可用 provider 的 `workers/tag` / `workers/message` 检查错误选择，但这些字符串不能单独证明实际代码字节确由该 SHA 构建；仍需可信构建证明/产物摘要。
3. 对缺失、错配、旧证明、错误版本、错误 SHA 的候选，要求在任何 `versions deploy` 前拒绝。新增测试保留真实 reader/guard，通过合成 API 给不同候选身份，断言 deploy/rollback 调用均为 0；保留发布后回退测试。

## 其余本范围结论

保留前端准备与代理已有公共白名单、私有路径拒绝、symlink 拒绝、JWT/路由覆盖拒绝、Worker 前置鉴权和原 private assets 透传覆盖；本次未发现第二个足以阻塞当前 1.0 候选的实质性问题。保留摘要只记录公共前端当前字节的 hash，没有声称证明生产 ASSETS 的完整字节或独立恢复。

`validReleaseVersion` 支持历史 suffix，而 `validStateVersion` 不支持；合成矩阵记录在结果 JSON。当前 `1.0` 两者均接受，因此本次不升级为另一个发布阻塞，不扩展修复范围。

最小上线准入：最终已装配 SHA 的真实 CI/浏览器证据；可信源码与 server/public bytes 的一致构建证明；预切流候选 UUID 与上述证明严格绑定；保留资源和 private asset 保护的批准证据；最终 pre-cut 状态与租约；切流后公开完整 SHA/版本和保留状态回读、已知旧版本选择及失败关闭路径。跨 D1/R2/队列恢复和 production fence 由本路其他审计负责，不以本 retain 单测替代。

没有公共源码补丁或 PR；当前结论按授权交协调器集成。当前共享 worktree 中 maintenance 文件的修改由其他 agent 负责。
