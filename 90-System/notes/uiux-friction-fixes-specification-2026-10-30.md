<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 学习工作台核心 UI/UX 体验断点修复与底层联动规约

日期：2026-10-30
分支：`feature/uiux-friction-fixes-20261030`
基线：`origin/main` (656665f6) + `origin/feature/undated-tasks-dock-20261030` (98495087)

---

## 1. 修复背景与人文关怀定位

本项目服务于宁波诺丁汉大学（UNNC）大一学生的高强度学术自律与课程学习。学习界面的细微摩擦（操作断点、盲目折叠、无反馈置灰、视觉闪烁）都会打断学生的深度心流并增加焦虑。本次修复聚焦 6 个关键痛点，并严格保持与底层状态机、鉴权守卫、原子保存和权限边界的联动一致性：

1. **任务流死循环与闭环断裂**：打通任务详情页（`TaskDetailView`）、首页待办（`AccountToday`）及学习日历（`TodayCalendar`）的直接完成/重新打开闭环。
2. **首页今日待办折叠过严**：将默认展示门槛从 2 项提升到 5 项，消除学生漏看今日重要待办的认知盲区。
3. **作答页返回拦截突兀**：从直接置灰变为温和确认拦截与未同步标记，消除“页面假死”焦虑。
4. **会话校验全屏闪白**：对已鉴权会话改为静默后台心跳校验，消除定期全屏 DOM 隐形导致的视觉闪烁与光标丢失。
5. **课件 PDF 阅读器键盘支持**：增加常规键盘翻页（`←`/`→`/`Space`/`PageUp`/`PageDown`），大幅降低阅读长篇讲义时的鼠标操作疲劳。
6. **批改报告错题闭环强化**：解除单题精细追问与全套新一轮练习的互斥，使学生既能单题补练，也能重测整套题。

---

## 2. 底层逻辑联动与守卫设计

### 2.1 任务完成闭环（Task Completion Loop）
- **底层 API 契约**：调用 `/api/local/tasks/save`，提交 `{ kind: "update", pageId, baseVersion, patch: { completed: !completed }, opId }`，附带 `x-csrf-token` / `X-Workbench-CSRF`。
- **状态同步链条**：
  - `TaskDetailView` 成功更新后触发 `read.refresh()` 与 `onChanged()`，带动 `page.tsx` 执行 `refreshTasks()`。
  - `AccountToday` 提供即时视觉圆圈按钮与 6 秒 Undo Toast（防误触），撤销时再次发起反向状态保存。
  - `TodayCalendar` 在任务列表中直接提供完成圆圈，更新后触发 `onTasksChanged()` 刷新主数据与日历视图。
- **权限与防作弊联动**：`preview` 模式下禁用写入；严格核对 `expectedOwner`；不为无版本草稿虚假确认。

### 2.2 今日待办容量与展开规则（Today Task Thresholds）
- **分组自适应规则**：
  - `今日` 组：上限设为 5 项（`limit = 5`），满足绝大部分学生日均 3~5 项待办的全景展示。
  - `逾期` / `之后` 组：上限设为 3 项。
  - 只有在分组项目总数超过对应限制时，才收拢至 `<details className="today-task-disclosure">`。

### 2.3 作答草稿防护（Recall Unsaved Draft Guard）
- **交互演进**：
  - 移除原先 `disabled={locked || Boolean(draftContent)}` 的死锁置灰。
  - `locked` 状态（保存中）仍保留禁用。
  - 当存在未确认草稿（`draftContent` 为真）时，按钮显示琥珀色 `*` 提示；点击时弹出温和确认框告知未确认草稿可能丢失，由用户主动决策。

### 2.4 静默会话心跳（Silent Session Heartbeat）
- **触发公式**：
  ```ts
  const shouldConceal = !silent && !confirmedSession.current;
  if (shouldConceal) {
    concealSession();
    setSessionValidationPending(true);
  }
  ```
- **安全与平滑平衡**：
  - 首次进入页面（`confirmedSession.current === false`）：保留全屏加载屏与 DOM 隐私遮蔽。
  - 既有会话已确认（`confirmedSession.current === true`）：失去/获得焦点、标签切换或 `pageshow` 时，不隐形 DOM，走平滑静默网络校验。
  - 一旦 `/auth/me` 返回 401/403 或账号身份漂移：立即触发 `login()` 强制隐形并重定向，安全守卫零降级。

### 2.5 课件阅读键盘监听（PDF Reader Keystroke Routing）
- **事件捕获规则**：
  - 仅在非表单元素（排除 `INPUT`, `TEXTAREA`, `SELECT` 等）激活时捕获按键。
  - `ArrowLeft` / `PageUp` 翻至上一页（边界 `page > 1`）。
  - `ArrowRight` / `PageDown` / `Space` 翻至下一页（边界 `page < doc.numPages`）。
  - 工具栏附加快捷键说明文案，引导心智。

### 2.6 批改报告练习路径解耦（Grading Report Action Decoupling）
- **双轨并存**：
  - 轨一（定向巩固）：`followup && onFollowup` 提供 `从第 X 题开始补练`（主操作）。
  - 轨二（全量重练）：`canStartNextRound` 提供 `开始新一轮练习`（支持并列提供）。
  - 轨三（资料回看）：`onMaterial` 提供 `回看本轮资料`。
  - 彻底终结原有三元表达式对全量练习的遮蔽。

---

## 3. 验证矩阵与证据

| 检查项 | 命令 / 范围 | 预期结果 | 实测结论 |
| :--- | :--- | :--- | :--- |
| **代码格式** | `npx prettier --check` | 100% compliant | **PASS** |
| **TypeScript 类型** | `npx tsc --noEmit` | 0 errors | **PASS** |
| **全量打包构建** | `npm run build` | SSR + RSC + Client 打包成功 | **PASS (2.06s)** |
| **交互联动单元测试** | `node --test tests/uiux-friction-fixes.mjs` | 5/5 通过 | **PASS (67ms)** |
| **整站综合回归测试** | `node --test tests/*.mjs` | 63/63 通过 | **PASS (11.3s)** |
