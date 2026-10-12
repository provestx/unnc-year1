<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 开发候选 · 契约兼容修订 4

运行代码归档 `4d163fae1325d8c17827b1b143b18d94ada5f65c`；干净固定检出 `f9ee25ccf594e0628a94f10b0dfbe64231ecfd74` 已补齐最终构建、类型、解析/目录/恢复检查。各组执行代码树、真实解析/拒绝范围、原始元数据和后续审批边界见 [1.0 验证报告](stage2-1.0-validation.md)。

产品统一展示 **1.0**，package/lock 为 `1.0.0`，README 候选为 `1.0`。构建元数据和候选校验共用 `readCurrentVersion()`；线上已发布记录保留 `v0.5.13`。编号变更不授权发布。API `CONTRACT_VERSION=unnc-stage2-v1` 是稳定 wire schema 名称，保留兼容；`CONTRACT_REVISION=4`。修订 3 的身份、事务、五格式、modelJob 和 20 表隔离 SQL 不变。

新增精确只读路由 `GET /api/local/v2/admins/target?username=<完整用户名>`，要求可信平台 owner 且 `platform:admins:assign`。输入只允许一个 1–32 ASCII 字母数字下划线用户名，以兼容既有较长账号；不改变注册的 5–15 约束。服务端按 NOCASE 精确匹配，读取实际 UUID/当前 grant revision/保留大小写显示名，返回严格 `{contractVersion,target:{kind,accountId,username,role,grantRevision}|null}`。不做前缀目录、按显示名猜 UUID，不返回邮箱/正文/重置数据。普通管理员、普通账号、旧 admin/preview 在查询前拒绝；owner 撤权后不披露结果。任免仍使用原 POST `/admins/assign`，expectedRevision 为可信目标当前 grantRevision，不改真实角色。

主页面 `AdminTargetView` 查询后交 A 已验证的 `AdminAssignmentView`，要求核对实际 UUID/显示名和任免动作。目标/身份/权限变更清理旧输入。预览只有显式 `STAGE2_PREVIEW_OWNER=true` 才创建合成 owner；默认 Alice/Bob 预览保持。

独立审查 P1：上传 batch 抛错不能等价于回滚。先核对持久 operation；读回不明保留原件与索引。清理须原子 claim 未关联且仍 pending 的 artifact，并确认无 intake/original/receipt 引用；create 只能将该 pending artifact 晋升，迟到 batch 由断言整体回滚。已提交或幂等恢复的上传补投 parse outbox，不删除原件。

独立审查 P2：取消/新解析/新草稿会把旧用户编辑保留到独立只读副本，清空旧任务身份、证据 baseline、选择和修订；新草稿重新建立这些字段。未确认的网络失败请求继续保留固定 operation/hash；409 后显式重新核对只可在完全一致的任务身份/证据/attempt 下保留编辑，否则使用新草稿，旧任务不会悄然套入。

`lib/intake/worker-parsing.mjs` 使用现有真实 PDF.js worker 实现的进程内 transport，无浏览器 Worker/canvas 渲染或伪造抽取。受限本地 workerd 验证与真实样本只读报告：`node --test tests/stage2-worker-parsing.mjs`、`node scripts/stage2-worker-verify.mjs`。本地 V8 old-space 128 MiB、累计进程 CPU 30 秒、RSS 256 MiB/10 ms watchdog、60 秒总体期限，与云端请求 CPU 计费限制不同。没有新增依赖/外部 OCR/付费模型/生产对象。

缺可靠净化证明时保持 blocked，入库结果提供需本人认证的原件入口、originalId 和服务端 hash；管理员独立走有 purpose 的正文审计。真实被安全门禁拒绝的 Office 保留本地私有原件与文件 hash/失败码作为审核记录，不自动移除主动内容或写回源文件。可由用户人工核对后提供另存的静态副本，不能承诺扁平笔记已清理。
