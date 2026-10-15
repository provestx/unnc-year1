<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 契约冻结验证记录（历史证据）

本文保留初版冻结契约与模拟适配的执行记录，不是当前 1.0 的验证结论。当前 revision 4、实际 A/B 装配和代码归档 `4d163fae1325d8c17827b1b143b18d94ada5f65c` 的分组证据见 [1.0 验证报告](stage2-1.0-validation.md)。

基线 `f8615ec98583776e36b5aaa560a0d6a5ab1d084d`，分支 `codex/stage2-contracts`。最终契约提交 SHA 由交付消息与 draft PR head 给出；以下验证针对该提交内未再修改的代码文件。仅新增共享契约、模拟适配和文档，生产入口没有引用。

环境 Node `v24.19.0`、npm `11.9.0`；依赖按现有 lockfile 安装 792 个包，无 package/lock 修改。`package-lock.json` SHA-256：`8f57a691897962cba57cc06a3329dc7fe47a7c897073f75f2e869c907bb5be3c`。首次安装因默认 `/home/agent/.npm` 不可写失败，改 `--cache /tmp/unnc-stage2-npm-cache` 后成功；不是自动审批拒绝。

| 实际命令（应用目录） | 结果 | 范围 |
|---|---|---|
| `node --test tests/stage2-contracts.mjs tests/site-tasks.mjs tests/password-reset-core.mjs` | 36/36 pass，0 fail、0 skip | 新契约 8 项 + 既有任务 CAS/账号隔离及密码重置核心；合成账号、本地 SQLite/模拟适配，不是新角色或真实 D1 验收 |
| `npm exec tsc -- --noEmit` | 通过 | 仓库类型检查 |
| `npm exec eslint -- lib/stage2-contracts.ts tests/fixtures/stage2-adapters.ts tests/stage2-contracts.mjs` | 通过 | 新代码 lint |
| `npm exec prettier -- --check lib/stage2-contracts.ts tests/fixtures/stage2-adapters.ts tests/stage2-contracts.mjs` | 通过 | 新代码格式 |
| `git diff --check` | 通过 | 空白错误 |
| 定向 `rg` 共享契约/fixture 导入 | 仅测试引用 | 生产 app/cloud 未接入新契约或 mock |

新契约测试覆盖 strict 字段、模型越权字段拒绝、长度/枚举/UUID 边界、确认 operation/revision 绑定、大小写及旧用户名约束、无泛化写白名单、普通合成身份不可任免、终态不可恢复。尚未进行新功能 Worker 构建、Miniflare 并发、浏览器、真实 PDF 净化或付费模型测试；这些由后续两路实现及唯一集成负责人验收。生产旧 CI 的通过数仅是基线证据。
