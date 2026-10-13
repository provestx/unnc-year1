<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 本地集成候选

测试候选 `4512a4ea29585a88a3cc7bf882adb3c600c57c6c`，运行代码冻结点 `bb9bdc138d52f6db140c328efa0558e00b94d331`，分支 `codex/stage2-contracts`。本次交付提交只追加来源证据和说明；最终交付 SHA 见协调器回复。本地提交未推送，远端仍为 `2c4d6471cebd2eb2d61cca688692c4bf187cd4aa`。PR20–26 已合入该开发分支，尚未合并 main。

客户端接通成功 session GET 的 10 MiB 有界读取，其它成功响应及错误仍为 1 MiB；保留 PR26 的错误状态、retryable、冲突恢复与同 operation/hash 重放。SQLite/D1 的 44 份完整中文作答可刷新，第 45 次已提交丢回执可精确重放一次，无模型发送。最大 DTO 的 reader 测试不等于生产存储或 Worker 峰值内存验收。

材料 busy/pending 已接入离开保护；撤回前确认当前作答版本，重试期间新编辑不能沿用旧丢弃同意。受验证的撤回回读隐藏旧预览，清理原件显示状态，同时保留本页作答和生命周期面板的核对结果。回读与成功 mutation 回执分别通知父级。旧合法模型 fixture 补齐严格 schema，全部原断言保留；旧不安全输出观察改为拒绝及无结果断言。

| 验证 | 实际源码 SHA | 结果 |
| --- | --- | --- |
| 客户端、容量 HTTP、R2、接口恢复、预算未知占额及选择器 | `f4bad702a0720f67f20d64c002cb2a4b986dd73c` | 57/57 |
| 旧模型调用路径定向复验 | 同上 | 15/15 |
| 本人库/课程读取恢复；内容版本离开保护 | `bb9bdc138d52f6db140c328efa0558e00b94d331` | 4/4；3/3 |
| 生命周期旧恢复用例 | `4512a4ea29585a88a3cc7bf882adb3c600c57c6c` | 5/5，原十秒准备预算 |
| 材料未知操作、取消切换、脏作答撤回、409 回读组合 | `bb9bdc138d52f6db140c328efa0558e00b94d331` | 1/1，含 3 场景 |
| 私人练习恢复 | `f4bad70` 的 3 个成功用例，加 `b7778994bb0ad6fa20feda1ed2c9a069fff57fcd` 的归档恢复复验 | 4 个用例覆盖，均保留草稿/幂等断言 |
| 非增量类型、变更文件 lint/格式、空资料 Worker 构建 | `bb9bdc138d52f6db140c328efa0558e00b94d331` | 全部退出 0；最终浏览器测试文件 lint/格式在 `4512a4e` 退出 0 |

以上为定向验证，未执行完整最终 CI。每个子进程保留实际命令、退出码/signal、前后 clean SHA、文件/配置/依赖 hash 及日志；复用的 Node 导入源码和配置未变，最后 Worker 构建以后仅修改浏览器测试文件。[证据索引](evidence/stage7-integration.json)记录精确来源及原失败。原件预览准备曾间歇超时；单独诊断及增加请求状态/完成观测后通过，**尚未确认原超时根因，也未断言问题已经消失**。保留原十秒总准备预算、原测试超时和全部断言；复发会写合成 metadata/UI 的失败事实。

新增 CI 复盘强制规则在 [AGENTS.md](../../../AGENTS.md) 第 16 条，修改前[原样快照](../../Versions/AGENTS/AGENTS-2026-10-13.md)已保留。[CI 经验记录](ci-lessons.md)复用 PR22 格式失败及更正，并记录 job 未创建事件。工作流已将 `runner.temp` 从 job env 移到合法的 step env，生产 job 尾部字节 SHA256 仍为 `6a7e9706e3e2f85ad834ecd9c588c71de68196f38ef847628feed5ef646fce80`。

用户 13:28 要求先批准最终 CI；协调器收到该要求时，之前发起的合并推送命令已在执行。它产生本任务的自动 push 回归记录 [38351646955](https://github.com/provestx/unnc-year1/actions/runs/38351646955)（`ba280722127c29f448bbf7eea32c4d9d903b9383`，北京时间 13:29:29）及 [38351648150](https://github.com/provestx/unnc-year1/actions/runs/38351648150)（`2c4d6471cebd2eb2d61cca688692c4bf187cd4aa`，13:29:30）。均为 completed/failure、jobs=[]，没有测试执行，不能算最终验收。已确认 context 静态缺陷，但没有服务端 annotation 证明唯一归因。[只读 run 记录](evidence/stage7-integration-remote-runs.json)保留实际事件。此后没有推送、远端合并或重跑；模型容量中断不是 CI 失败。

Workers Paid 已由父对话读取欢迎邮件确认。本地 Miniflare 的两实际私有 R2 binding 合成存取/隔离/清理 2/2 通过。当前环境的只读云端 bucket 查询因缺少已授权认证退出；真实 R2 binding、所属账号及云端合成回读仍缺证据。具体操作与缺项见 [资源接入核对](stage7-resource-binding-review.md)。未配置凭据、创建资源、调用付费模型、控制 Mac、修改真实账号或部署生产。

待用户明确批准：推送本次完整交付 SHA，触发 `.github/workflows/workbench-regression.yml` 的最终回归。范围为 release 文档/runtime preflight、全部 Node root/preflight、类型/lint/格式、空资料 Worker 构建和明确列出的 29 个浏览器文件，保存实际 checkout、锁依赖与构建产物证据。估计本次最终回归 20–30 分钟，单 job 超时 30 分钟；失败先按新规则复盘，再提交下一次运行供批准。该批准不包含生产迁移、发布或新费用。
