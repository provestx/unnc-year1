<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 回忆练习页与课程页设计同步

基线：只读核实并拉取的 `main`，`0c55ff1609097991106e0c5b911421ccc8f5dfe2`。
独立分支：`codex/1.1-practice-ui`。用户要求练习页与课程页同步设计，今晚豁免 GitHub CI；本分支推送后交发布线程串行集成，不单独抢发布。

## 改动

- 复用课程页的账号提示、步骤引导、卡片宽度、圆角、颜色、间距和原生文件选择样式；练习页增加“我的练习”定位入口与浏览课程资料入口。
- 选择题目、练习历史、当前题面、最近保存作答、答案编辑器与批改状态分出清晰层级，保持原有顺序和所有功能。手机 320/390px 控件可换行，主控件至少 44px，答案输入至少 16px。
- 原生账号与旧练习入口均使用同一视觉语言。练习页沿用已发布的页面过渡机制，减少动态效果与隐私门行为不变；不按页面 key 重新挂载编辑器。

展示源码边界：`app/page.tsx`、`app/course-workspace.css`、新增 `app/practice-workspace.css`、`components/workbench-page-transition.tsx`，以及 `app/learning/PrivateLearningPanel.tsx` 的 id/class。PrivateLearningPanel 不改事件、请求、状态条件或预算值；上传执行器、IntakePanel、Stage2 业务、鉴权与生产数据未改。

## 本地验证

Node 24.21.0、本机 Chrome 155，使用构建后的应用及隔离 loopback Worker/D1/R2。截图中的 native_alice/native_bob 是本地合成普通账号。现有兼容测试另含合成旧账号；没有用实际 admin 账号。未发生产或真实 AI 请求，不替代物理手机或生产账号验收。

- 构建完成：`STUDY_ROOT=/tmp/unnc-ui-empty-study CLOUDFLARE_DEPLOY=1 npm run build`；保留现有大 bundle 提示。
- `tsc --noEmit`、改动文件 ESLint、Prettier、`git diff --check` 通过。
- `node --test tests/workbench-state.mjs tests/audit-navigation.mjs tests/recall-modes.mjs tests/practice-lifecycle.mjs`：43 项通过。
- `tests/browser/practice-visual-flow.mjs`：最终 8 组通过，见 [最终报告](after-final-report.json)。覆盖桌面、390/320px、同节点焦点/反向选区/草稿、真实本地保存、减少动态效果、隐私/维护门、未知批改与模型禁用状态。
- `tests/browser/frontend-focus-usability.mjs`：8 项通过，见 [报告](focus-report.json)。
- `tests/browser/workbench-visual-flow.mjs`：11 项通过，见 [报告](course-regression-report.json)。共享样式未破坏课程页与导航、上传草稿、路由和减少动态效果。此套完整截图仍在本机 `outputs/practice-course-regression/`。

未知批改、模型禁用仅用受控响应测试 UI：各发一次受控请求，无自动重发，已保存与当前作答保留。`pageErrors`、外部请求、非受控批改请求均为空。

焦点与课程回归运行于首次改后构建；随后仅把练习步骤区链接按钮纳入 44px 最小高度，重建并完整执行最终练习 8 组（含 44px 断言）。两套早先报告保留各自真实构建哈希，不称为同一构建。

第一次练习回归使用“刷新练习列表”检查连续焦点，该原有操作会 busy 锁住 textarea，使浏览器失焦；同节点、草稿、选区仍保留。测试随后改用顶栏真实只读“刷新我的资料”验证持续可用编辑器，完整重跑通过。失败尝试留在本机 `outputs/practice-ui/after-attempt1-*`，不算通过。

报告的 HEAD 是运行前基线，status 如实记录未提交修改。最终 8 组运行后只给测试 provenance 清单补列 `app/practice-workspace.css`，没有改测试行为或产品代码；原报告保持原样。相邻 `source-hashes.json` 记录最终源码、测试与构建样式哈希。最终源码与报告原有产品文件哈希一致。GitHub CI 未运行，未宣称全量 CI 或生产验收通过。

## 截图

- [改前桌面](before-1280-answer.png) · [改前手机](before-390-answer.png)
- [改后桌面](after-final-1280-answer.png) · [改后手机](after-final-390-answer.png) · [320px](after-final-320-answer.png)
- [手机保存作答](after-final-390-saved.png) · [未知批改状态](after-final-390-unknown.png)
- [桌面空状态](after-final-1280-empty.png) · [手机空状态](after-final-390-empty.png)

发布线程请按现有串行流程合并本分支；不要等待 Claude，不触发 GitHub CI。实际线上验收仅使用用户已允许的 provest / provestx 账号。
