<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 独立批改报告（2026-10-19）

基线：main `b1fe724991e26e4b133b144542d5557f4daba7e5`。全部开发和验证在所选云端完成。未调用真实 AI、未删除账号数据、未合并或发布。

## 行为与数据

- 原“查看批改报告”入口直接进入 `/practice/reports/<session UUID>`。支持刷新、浏览器前进后退和简单返回按钮；直接打开时返回练习记录。没有新增全局导航项、侧栏或页内题号导航栏。
- 按题号顺序展示原题、本人回答、针对回答的点评、遗漏要点、完整要点。原题和提交答案来自已保存快照；后续未批改草稿不覆盖点评对应的原答，更早批改可展开回看。
- 报告仅 GET 现有本人 session。后台批改使用串行、有界的 GET 状态读取，完成后显示报告入口，保持当前编辑器。核对到答案或操作发生变化则停下并提示；不自动重新批改。
- 新批改可在同一次结果中保存可选 `report: { missingPoints, allPoints }`。每组最多 12 条、每条最多 300 字符；`missingPoints: []` 表示明确未发现遗漏，`null` 表示资料不足。旧报告缺字段时标明缺失，旧 `keyPoints` 仅标作部分要点，不能冒充完整要点。引导补练维持原小问 keyPoints 合同，忽略 report 字段。
- 未来独立批改的输出上限由 2048 调至 8192 token，以容纳完整反馈；仍受原费用预占、日/月预算和幂等保护约束。查看报告不调用模型、不再次计费。没有提高预算金额。
- 成功 session 读取上限保持有限并扩至 32 MiB，涵盖新增报告字段及既有 sourceText 快照。最大字段压力样例 24,974,920 字节，完整通过客户端及仓储校验；这不是 Worker/D1 平台内存或行大小认证。错误和普通元数据响应仍为 1 MiB。

## 与统一设备缓存任务协调

复用 `useRetainedState`，不修改 `hooks/use-retained-state.tsx`。键 `learning:reports:v1` 保存最多 5 份只读 DTO，按 sessionId 取值，每份保留 ownerId、revision。DTO 不含凭证、来源课件正文或模型调用上下文；显示前校验结构、账号和回答/点评绑定。已有报告先显示缓存，再后台 GET 核对；权限撤销或不存在时清掉该报告。

**合并前仍需另一任务的统一缓存接入**：将 `learning:reports:v1` 纳入账号及报告格式版本隔离、TTL、字节上限、登出清理、修改/删除失效。当前 main 的通用 provider 只有内存保留，不能声称本 PR 单独已实现设备持久缓存。其现有 `workbench-private-write` 失效机制继续复用。

共享文件主要为：`app/page.tsx`、`app/stage2-workspace.tsx`、`app/learning/PrivateLearningPanel.tsx`、`app/learning/MasteryAnswerPage.tsx`、`app/learning/SavedPracticeDialog.tsx`、`hooks/use-workbench-location.ts`、`lib/workbench-state.mjs`。新增 report route 参数 `rroute`、`backFromReport` 返回接口；Stage2Workspace 的 `reportOpen` 只暂停隐藏练习的读取，保留编辑器及操作队列，避免刷新报告时重复读取同一 session。另一任务的资料页、历史任务移除及 NativeFollowupPanel 源文件未改。

## 验证证据

- 修改文件 Prettier、TypeScript 和 ESLint 检查通过。
- 报告/路由/显示文本/源引用合同/最大响应/客户端边界：77 项通过；补充 DTO 校验与后台刷新相关检查后定向重测 30 项通过。
- 模型/客户端/生产适配器边界：145 项合成检查通过；不是真实 AI 调用。
- `tests/browser/grading-report.mjs`：真实 Chromium、真实 React 组件/路由 hook/读取客户端，合成 loopback HTTP 数据。320/390/1280 像素、五类内容、旧报告缺项、未作答、失败、处理中、状态未知、明确无遗漏、缓存重开、刷新、返回、权限撤销/跨账号拒绝、HTML 转义均通过。21 次报告 GET，0 次写请求，每次导航只有一次报告读取，重开缓存不显示骨架。
- `tests/browser/mastery-completion.mjs`：自动保存、失败恢复、批改完成后自动出现报告入口且不跳页、点击进入独立报告、手机布局通过。
- `tests/browser/mastery-question-navigation.mjs`：已有作答页 20 题操作及 320/390/1280 像素布局通过。报告页没有题号导航栏。
- `tests/browser/learning-specific-followup.mjs`：10 项通过，包含从新报告选择精确原答发起精细追问及草稿保留。

截图为实际组件在合成数据下的浏览器截图；没有生产账号登录验收或完整部署站点截图：

[390 像素](evidence/grading-report-20261019/report-390.png) · [320 像素](evidence/grading-report-20261019/report-320.png) · [1280 像素](evidence/grading-report-20261019/report-1280.png)

用户原始截图 Library ID `libfile_3c1212668b34819181136f8531fd406b` 的 read 未返回图像，准备下载后的 URL 返回 403，未能查看。

## provestx 清理请求：只读核查

目标是网站账号 `provestx`，不能与规则中 owner `provest` 混同。本云端没有现成网站账号会话，未提供 Cloudflare API token；实际账号身份和记录/报告数量均未核实，不从源码推定条数。

现有“删除该练习”调用 `archive`，保留 30 天可恢复；原题快照、原答与反馈仍在整轮 payload 中，掌握度未清除，独立精细追问不随之删除。批改处理中/发送状态不确定时禁止归档，不能用删除重发或退额。

`private_learning_operations.evidence` 另有不可变历史快照；正式迁移 0009 设有禁止删除该表记录的触发器，mastery/operations 也通过外键关联 session。当前产品没有永久清空整套批改证据的接口。永久清理需要先核实账号、逐项数量、关联掌握度与追问影响、恢复与证据保留要求，由父任务交用户执行前确认；本任务不绕过触发器、不删资料、未批改草稿或独立精细追问，也没有执行任何删除。

发布仍交父任务协调，未尝试已被拒绝的 Actions 发布路径。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
