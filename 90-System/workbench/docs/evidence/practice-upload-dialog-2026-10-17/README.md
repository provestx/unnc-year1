<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 练习页悬浮上传卡片

用户要求：回忆练习页只保留练习模块和一个上传按钮，点击后打开独立悬浮上传卡片。独立分支 `codex/1.1-practice-upload-dialog` 保留前一练习页 UI 提交 `50b4ceec6fd2bbe7f4dfe6ad56f7e7ee61631abd`，并先合并只读核实的最新 `main`：`31674416f5c604fbd2c53e5ce299575288df7cce`。未覆盖并行执行器和 IntakePanel 修复。

## 实现与边界

- 练习页移除概览、常驻上传表单和课件详情卡；上传只留一个按钮。已有课件用紧凑选择器选择，原练习题、记录、答案、保存和批改功能保留。
- 唯一 IntakePanel 始终位于同一个原生 dialog 节点中，课程页内联显示，练习页由 `showModal()` 进入悬浮层。关闭按钮、Escape 和背景点击只关闭界面，不清理文件、草稿或运行状态；原生 dialog 提供焦点限制及返回焦点。
- 门禁出现时立即关闭浮层、释放背景 inert，保持原来的会话确认和维护恢复入口可用；不自动重开。手机浮层在视口内滚动，关闭按钮至少 44px，输入至少 16px，减少动态效果时无弹窗动画。
- 两个学习页共享同一身份绑定的 Stage2 编辑器；具备本人练习权限且没有课程表单草稿时，两页切换按保留编辑器处理，修复同一上传文件第二次切页被旧破坏性提示阻断的问题。课程自身草稿、其他页面和文档退出保护保留。

展示边界：`app/page.tsx`、`app/stage2-workspace.tsx`、两个 learning 页面样式、新增 `components/practice-upload-card.tsx/.css`。Stage2 只增加 presentation、稳定上传容器和课件选择外观，原课件选择 handler/保护复用。没有修改本分支中的 IntakePanel、执行器、权限、预算、凭据、维护配置或生产数据，也没有增加依赖。

## 本地验证

使用本机构建后的 Workbench、Chrome 155、Node 24.21.0 和隔离 Worker/D1/R2。native_alice/native_bob 是合成普通账号；课程兼容回归另含本地合成旧账号，没有用实际 admin。课件种子通过本地模型协议替身准备，不发送真实 AI 请求。浏览器测试禁止意外上传 POST；未知批改和模型禁用仅使用受控响应。

- 最终构建、TypeScript、改动 TSX/测试 ESLint、Prettier 和 `git diff --check` 通过。
- 原状态、导航、回忆模式和练习生命周期单元检查 43 项通过。
- 最终练习与浮层完整检查 14 项通过，见 [报告](after-dialog-v5-report.json)：覆盖桌面、320/390px、真实本地保存、同节点焦点/选区/草稿、三种关闭方式、跨学习页 FileList 保留、未保存课程草稿拒绝导航、门禁释放及未知批改/禁用状态。
- 课程与导航回归 11 项通过，见 [报告](course-regression-report.json)。该套运行于 v4 构建；之后只增强浮层内手机输入字号选择器优先级，重建并执行最终 v5 练习/浮层检查。两套报告保留各自真实构建哈希。

本地迭代曾暴露旧夹具仍等待后台生成，以及夹具未使用服务端 queued operationId 的问题；夹具已按最新协议分别推进前台解析和本地模型阶段，不盲重试。浏览器还发现共享编辑器切页被旧保护拦截，修复后增加课程草稿拒绝导航回归。更早失败记录留在本机 `outputs/practice-upload-dialog/` 与 `outputs/practice-upload-course-regression/`，不算通过。

报告 HEAD 为运行前基线、status 如实记录未提交修改；产品及测试源码哈希与最终 `source-hashes.json` 对应。截图等待有限入场动画完成，并确认卡片不透明，不把淡入中段当最终设计。

本轮按用户要求跳过 GitHub CI，不声称完整 CI、物理设备或生产验收通过。分支交父/发布线程串行合并发布；不等待 Claude，不争抢部署。实际线上验收用用户已允许的 provest / provestx。

## 截图

- [练习页桌面](after-dialog-v5-1280-answer.png) · [练习页手机](after-dialog-v5-390-answer.png)
- [上传浮层桌面](after-dialog-v5-1280-upload-dialog.png) · [上传浮层手机](after-dialog-v5-390-upload-dialog.png) · [320px 浮层](after-dialog-v5-320-upload-dialog.png)
- [此前常驻上传的练习页](../practice-ui-2026-10-17/after-final-390-answer.png)
