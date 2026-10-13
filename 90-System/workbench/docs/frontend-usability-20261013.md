<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 前端可用性修复与交接

从固定候选 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45` 建立独立工作树及分支 `codex/study-1-frontend-usability`。运行代码提交为 `a5c0df936afa21bb8d63ed6e5f2d059c2bb7b7f2`；后续证据提交只增加本报告、浏览器诊断脚本与证据，不改变运行代码。目标 PR 分支为 `codex/stage2-contracts`，不向 main 合并或部署。

已读根 `AGENTS.md`、Stage2/Stage3/Stage5 交接与对应浏览器验证。仓库没有 `.agents/skills`，环境 `/workspace/.agents` 为空；没有可用的对话重命名工具。现有验证已覆盖响应丢失及若干隔离场景，本次只检查未覆盖的实际前端操作。没有重复完整 HTTP、预算或身份套件。

## 实际修复

| 操作 | 浏览器修复前 | 已实现行为 |
|---|---|---|
| 保存上传后继续上传 | 无入口，需刷新 | 匹配回执或安全终态后出现“上传另一份资料”，焦点返回文件选择器；宿主已有入库结果保留 |
| 上传取消／恢复响应丢失 | 无法可靠继续，且本地旧状态可能仍为终态 | 保留 UUID 与请求体，重试原操作；核对前禁止重新上传和改写。仅状态显示 committed 不替代匹配回执 |
| 手机展开旧编辑副本 | 360px 视口，文档宽度 4561px | 局部 pre 换行，文档宽度 360px |
| 课件资格读取失败 | 提示重试但没有按钮 | 提供键盘可用重试，错误诚实保留；无需重载整个页面 |
| 初始题重复点击 | 同一轮立即点击发出两次读取 | 同步请求锁、处理中提示、禁用按钮；旧预览请求取消且不能显示迟到结果 |
| 重开历史／切题／新开练习／归档 | 可直接清空未保存答案 | 替换前确认；取消保留答案，同一份取消内容不反复弹窗，改变内容才重新询问；读取失败保留旧编辑器 |
| 批改已保存答案 | 把另写的新草稿清空 | 批改、取消及原操作重试保留新草稿；成功保存本题才清空对应输入 |
| 手机长答案 | 390px 视口，文档宽度 5009px | 换行后宽度 390px；控件继承字体，相关操作支持换行和键盘 |
| 练习历史刷新失败再成功 | 旧错误仍显示 | 成功重试清除旧错误，现有记录和输入保留 |

私人练习的未保存输入、写入及待核对操作已通过工作区聚合到现有离开保护入口。共享契约、SQL、路由、账号权限、预算和根依赖未改变。

## 执行与证据

所有浏览器样本及账号均为合成，系统 Chromium `151.0.7922.173`、Node `v24.19.0`。上传／材料组件是实际 React + loopback HTTP 合成端口；私人学习是实际 React + 公共处理器 + 隔离本地 D1，评分为合成执行器。组件夹具不是整站、真实身份或真实模型验收。各原始记录包含执行 HEAD、工作树状态、源码 hash 和截图，不把未提交运行写成 clean SHA。

- 上传新增 8/8 在 `a5c0df9` 实际重跑，child exit 0；见 [前后 JSON](evidence/frontend-usability/intake-after.json)、[新增日志](evidence/frontend-usability/intake-after.txt)。仅因首次夹具验证后再格式化导致测试源码 hash 变化而补这次执行；原未提交 8/8 来源完整保留在 [intake-working](evidence/frontend-usability/intake-working/intake-after.json)。已有上传 UI 5/5 属未提交工作树的相同组件来源，见 [已有日志](evidence/frontend-usability/intake-existing-ui.txt)。
- 材料预览最终局部浏览器 8/8 通过，含两个新增场景与原迟到响应检查；见 [结果](evidence/frontend-usability/material-preview-results.json)。来源为未提交工作树，最终提交与记录的组件／测试 hash 一致。
- 私人学习初次复现 3/3 失败，确证历史替换、批改清稿及错误不清除；[初次日志](evidence/frontend-usability/before-learning.tap)。历史首次截图在响应前取样，另补[等待响应后的复现](evidence/frontend-usability/before-settled-learning.tap)，不把前一张截图当清稿完成证明。
- 最终运行代码的学习 4 项定向运行是 3 pass / 1 fail：[原始日志](evidence/frontend-usability/final-working-learning.tap)。失败来自测试把保存操作的合法 session 回读计入后续历史读取计数，修正只在第二阶段重置该计数；运行代码未改变。没有重跑整个集合。
- 在代码提交 `a5c0df9` 上只重跑上述失败场景，1/1、child exit 0：[日志](evidence/frontend-usability/committed-learning-replacement.tap)。同一次检查涵盖取消保留、再次点击不重复弹窗、键盘保存、修改草稿后确认替换。其余三项此前实际通过，不能称为在该 SHA 全套重新执行。
- 在 `a5c0df9` 上定向执行已有“已提交作答响应丢失”场景，1/1、child exit 0：[日志](evidence/frontend-usability/committed-learning-existing-retry.tap)。重试的操作及请求体相同，D1 只有一个答案与操作。
- `a5c0df9` 的非增量 TypeScript、修改文件 ESLint、Prettier 检查 exit 0：[类型](evidence/frontend-usability/final-types.log)、[lint](evidence/frontend-usability/final-lint.log)、[format](evidence/frontend-usability/final-format.log)。构建的实际最终状态记录在 [运行结果](evidence/frontend-usability/run-results.json)。

代表截图：[手机旧编辑副本修复前](evidence/frontend-usability/intake-before-retained-edit.png)／[修复后](evidence/frontend-usability/intake-after-retained-edit.png)，[长答案及新草稿修复前](evidence/frontend-usability/before-learning-graded-with-new-draft.png)／[修复后](evidence/frontend-usability/final-working-learning-graded-with-new-draft.png)，[取消返回后草稿保留](evidence/frontend-usability/committed-learning-cancelled-history.png)。

执行例外：首轮默认 `npm run build` 未显式设置 `STUDY_ROOT`，源码 `build/quotes-plugin.mjs` 会读取仓库 `金句.md`，因此该次构建不能称为纯合成输入。没有输出该正文，也没有模型请求。已改用空目录 `/tmp/unnc-frontend-empty-study`，显式 `STUDY_ROOT` 与 `CLOUDFLARE_DEPLOY=1` 重建；所有浏览器文件均由合成夹具提供。第一次直接 npm ci 因默认缓存目录不可写失败，改为 `/tmp/unnc-frontend-npm-cache` 后按原锁安装成功；没有修改包清单或锁。

## 失焦要求：公共入口待协调修复

本路没有修改根 `app/page.tsx`、身份 hook 或公共入口。最新追加的“失焦返回不重复首次加载”要求涉及协调任务独占的身份校验，不能记为本路已实现。真实浏览器诊断、初始加载观察及局限见 [失焦记录](evidence/frontend-usability/before-focus-report.json) 与 `tests/browser/frontend-focus-usability.mjs`。这份脚本断言新要求，现候选仍违反时会非零退出；原始报告记录违反项，不等于功能通过。

接受的诊断执行 HEAD 为 `a5c0df9`，child exit 1，完整 [原始日志](evidence/frontend-usability/before-focus-command.log) 保留。8 个记录中有 5 个明确违反项（4 次 focus／visibility 返回显示全屏加载、滚动 320→0；独立账号上传区被卸载且文件选择丢失）、2 个正常观察（诚实 503 恢复、首次加载中失焦后完成）、1 个未验证项。后者是真实 `bringToFront` 未启动返回探针（`eventStarted=false`），不能计为产品失败或通过；不能把模拟事件称为已测过真实 OS 切应用。前面未完成的构建类型／路由／清理设置尝试只保留在 [设置历史](evidence/frontend-usability/focus-setup-attempts.json)，不当功能证据。该诊断使用复制的此前隔离 cloud 构建，记录了准确 chunk hash；没有把后续最终构建冒称为其执行来源。

准确接缝建议：

1. `app/page.tsx:723–725` 在每次 focus/visibility 重验时设置 `data-workbench-revalidating` 和 `sessionValidationPending`；`:75` 的 CSS 隐藏所有页面子元素，`:960` 显示全屏首次加载。保留每次重验的写入拦截，但把视觉隐藏独立为 `data-workbench-session-hidden`，只用于初次尚未确认、确实未知／无效身份或已经结束的会话。就绪后的正常 recheck 使用背景状态，不以全屏 welcome/loader 替换内容。
2. `app/page.tsx:310–316` 把 `!sessionValidationPending` 传入 `useStage2Access`；`hooks/use-stage2-access.ts:72` 禁用时返回 null，`:1632–1646` 随之卸载 Stage2Workspace。需要保留最后一次可信、同 owner 的 principal 和工作区挂载，独立传 `writesBlocked`。不能用 `d.account` 自报信息设置首次确认 latch；第一次成功 `/auth/me` 才确立可信就绪状态。
3. 分别表达 `initial/ready/checking/suspended/ended`，或提供 `showInitialLoader/writesBlocked/hidePrivateData`。401、真实身份变化、广播退出等仍要立即使旧主体失效；503 必须显示诚实的重试状态，在安全遮挡下保留草稿。不能全局关掉刷新或安全校验。
4. 现 `WorkspaceProps.onProtectionChange` 和根 `onIntakeProtection` 只接布尔值。根 `registerProtection` 因而使用固定内容槽，取消一次外层离开后修改输入不能更新提醒版本。建议给这两个**内部前端回调**增加可选 `contents: Array<{id,content}>`，把 intake 与 learning 的草稿／待核对操作分别归槽。它不是服务端 DTO；本路局部课件切换已有按实际草稿内容更新的提醒，根入口的版本修复仍待协调。

主协调任务 `01a12fd6-bfb0-76a7-bb96-4a396b7860dc` 负责最新联合回归。最终整站的手机返回／取消、focus/visibility、多次真实切标签页、初次加载中失焦、安全校验失败恢复及跨模块资格变化仍需在其集成源码验证。没有生产部署、main 合并、付费资源创建、真实模型/OCR/文件外发或真实账号改动。
