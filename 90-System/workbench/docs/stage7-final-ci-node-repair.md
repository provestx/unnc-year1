<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 最终 CI：Node 旧测试契约修复

本次获准的 [38365714390](https://github.com/provestx/unnc-year1/actions/runs/38365714390) 于北京时间 2026-10-13 15:54:40 开始、16:07:09 失败结束。push/event/实际 checkout 均为 `7d173237edabbda5098093d86017151cf62fe965`，仅一次 push，无 dispatch 或重复触发。文档 3/3、runtime preflight 207/207 通过；完整 Node 实际选择 105 个 root/preflight 文件，1749 项中 1745 pass、4 fail、0 cancelled/skipped，退出 1。类型、lint、格式、Worker 构建和浏览器未执行；生产两个 job skipped。

四项失败均有明确旧测试触发条件：契约 additive revision 已为 6，旧断言为 4；SQLite/D1 outbox 两项调用默认 dry-run 的 `reconcile()`，正确没有派发；恢复读故障模拟未匹配增加 `intake_id` 后的 SELECT 投影。修复三个测试文件的精确版本断言、显式 `reconcile(false)` 和 operation 表读故障注入，并增加注入确实执行的断言。所有原 503、原件留存、相同操作恢复、无正式任务和不重复派发断言保留；未删测试、skip、增超时或改变运行代码。

源码冻结点 `8759a91d6f8ce212ccb7a0324559d14d3993ec05` 的三个完整文件 33/33 通过，0 fail/cancelled/skipped；直接 child 退出 0、signal/spawn error 为空。变更文件 lint/格式均退出 0。各进程前后 clean HEAD、源码、工作流、锁文件和已安装依赖 hash 稳定。命令、环境及原始日志在[证据索引](evidence/stage7-final-ci-node-repair.json)。本地 Node 24.19.0/npm 11.9.0 与 CI Node 24.21.0/npm 11.19.0 不同，因此这些结果属于最小修复验证，完整远端回归仍待执行。

207/207 的 runtime preflight 复用本次远端 `7d173237` 的实际结果：三个修复测试不在该十文件入口中，其源码、选择器和工作流均未修改。未把这个复用、并行 PR 格式结果或旧浏览器通过记录当作新候选整套 CI 通过。GitHub 已保存 provenance artifact `11797059210`，digest 为 `sha256:261d7d16dae4e88746678a89a5dc386dbde8247e2b84b2f8c4d880cd7571a7ff`；当前工具未下载其二进制归档，已安装 provenance 内容尚未读取。

最终交付提交只在上述冻结点后追加本次说明、CI 经验及不可变证据；准确最终 SHA 见交接回复。新候选未推送。下一次完整 CI 的范围仍为文档/runtime preflight、全部 root/preflight Node、类型/lint/格式、Worker 构建和明确的 29 个浏览器文件，预计 20–30 分钟；失败先复盘，之后的新候选仍需批准。

发布尚未执行。既有 Cloudflare 认证及真实账号/R2 binding、完整备份和独立恢复/回滚证据、材料原件准备间歇超时的未确认根因及被平台阻断的权限审计仍为既定门槛。当前修复未配置凭据、创建资源、迁移生产、修改真实账号或调用收费模型；具体既有资源证据见[接入核对](stage7-resource-binding-review.md)。
