<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 课程页复用悬浮上传卡片

基线为核实并拉取的 `main`：`24ee22e4bc334621da81209e3bd8789c14db02b5`。
独立分支为 `codex/1.1-course-upload-dialog`。本轮按用户要求让课程页上传入口采用悬浮卡片，交主发布线程串行合并发布，不并行部署。

课程页顶部的“上传资料”按钮现在直接打开已存在的上传卡片，不再跳转上传锚点或常驻显示上传表单。复用练习页卡片及其样式；没有新增依赖，也没有修改 IntakePanel、执行器、课程归属逻辑、权限、预算或生产数据。打开和关闭不改变网址、课程选择、筛选、文件和练习草稿。

展示源码仅改 `app/page.tsx`、`app/stage2-workspace.tsx`、`components/practice-upload-card.tsx`。课程页和练习页共用同一个原生 dialog 及 IntakePanel；关闭按钮、Escape、背景点击只收起界面，保留节点。打开请求绑定实际认证编辑器范围及页面，失配时在新页面提交前失效，快速返回不会复活旧弹窗；隐私门禁关闭并清除请求，不会自动重开。课程顶部按钮高度 44px，具有 dialog 的 aria-controls/expanded。

真实 Workbench 总是明确传入 courses/practice 悬浮展示；没有指定 presentation 的独立业务预览继续使用既有 inline 展示，避免扩大到其他业务测试。

## 本地验证

- 构建、`tsc --noEmit`、改动 TSX/测试 ESLint、Prettier、语法和 `git diff --check` 通过。
- `node --test tests/workbench-state.mjs tests/audit-navigation.mjs`：14 项通过。
- 完整 native 课程/练习/悬浮卡片回归：16 项通过，20 张截图，见 [报告](visual-report.json)。覆盖课程入口唯一且无内联上传、三种关闭方式和焦点恢复、同文件节点/FileList/课程选择/草稿、开关不改 URL、浏览器返回与前进不复活弹窗、320/390px、门禁、减少动态效果和原练习保存/未知批改/模型禁用状态。
- `native-course-navigation-ui.mjs`：2 项通过，见 [日志](native-course-navigation.log)。验证合成 user/platform_owner 的课程创建、目录和上传课程选项更新，以及任务与练习导航；此套对账号/数据接口使用受控本地响应，不替代真实鉴权集成验收。

本地使用 Chrome 155、Node 24.21.0、隔离 Worker/D1/R2 和合成 native 账号。课件种子只走本地模型协议替身，未知和禁用批改只用受控响应。浏览器外部请求、非受控批改、意外上传 POST 和页面错误均为零。没有真实 AI、真实管理员或生产账号操作；不声称物理设备或生产验收通过。

旧测试的内联表单、锚点和宽泛课程创建器/草稿下拉选择器已按当前 UI 收窄和更新。`workbench-visual-flow.mjs`、`stage7-draft-leave.mjs`、`stage6-workspace-recovery.mjs`、`stage6-focus-scope.mjs`、`frontend-focus-usability.mjs` 做了最小打开/关闭适配并通过静态检查，本轮没有执行这五个较广的浏览器套件。没有运行无关完整 CI，也不将本地检查称为 CI 全绿。

主报告 HEAD 是运行前基线，status 如实记录未提交修改；对应产品和测试源码哈希匹配最终文件。相邻 `source-hashes.json` 另记录所有改动源码、测试与构建样式哈希。最终截图等待原生页面过渡和弹窗有限动画完成后捕获。先前截图时序、测试选择器失败尝试保留在本机 outputs 与 /tmp 日志，不计为通过。

## 串行集成核对

- 集成基线 `68758205ed445ce65dc1f8ac2bc9cc7b3d35ba3b`，交付 `fd6a9645ab5bf3bf9552c00f38c46a0d16ecf7ce`，无冲突。三个产品文件的工作区、暂存区与交付逐字节一致。
- 新整合工作区空资料 build、tsc、14 单元、三个产品 TSX 的 ESLint/Prettier 通过；上述 16 项与 2 项浏览器证据来自原交付基线，未将它们称为整合 HEAD 重跑。五套较广浏览器套件仍未执行。
- 独立实码复核无 P1/P2。模型与预算后台文件没有 UI 改动。当前 low 的新 JPEG 实际验收已在 PR69 通过，UI 在其后独立发布，不额外调用 AI。
- PR70 固定分支/head/main/tree 来源保护，发布仍保留完整备份、lease、retain 和维护原状态；GitHub CI 按用户授权跳过，不能称为 CI 全绿。生产 UI 回读另记 PR。

## 截图

- [课程页桌面](after-course-dialog-final-1280-courses.png) · [手机](after-course-dialog-final-390-courses.png)
- [上传卡片桌面](after-course-dialog-final-1280-course-upload-dialog.png) · [手机](after-course-dialog-final-390-course-upload-dialog.png) · [320px](after-course-dialog-final-320-course-upload-dialog.png)
