---
name: verify-followup-grade-session
description: >-
  Formally check the UNNC Study follow-up + grading session
  (作答、提交、批改、待确认、409、查看上次批改状态、重试、刷新、切标签、并发、额度)
  with TLA+ / TLC. Use when changing learning grade/follow-up session
  state, LearningMutationQueue, confirmPendingGrade, conflictSessionId,
  requestGrade/executeGrade, or quota reserve/settle for private_learning_grade.
---

# 验证精细追问 + 批改会话

改学习批改/追问状态机时用本技能。不要用来验证补题（生成回忆题、重新生成题目）。

工具是 TLA+ 和 TLC，因为要查的是事件顺序（并发提交、丢失回执、只读核对、409），不是单函数输入。

## 何时必须跑

改动碰到下面任一文件或函数，先跑检查，再改验证或报告代码打破了哪条不变量：

- `90-System/workbench/lib/learning/client.ts` — `LearningMutationQueue`, `confirmPendingGrade`, `retry`, `perform`, 409 `conflictSessionId`
- `90-System/workbench/lib/learning/domain.ts` — `GradeJob`, `LearningError`
- `90-System/workbench/cloud/learning/service.ts` — `open`, `saveAnswer`, `requestGrade`, `executeGrade`, `cancelGrade`, `readSession`, `owned`
- `90-System/workbench/cloud/learning/model.ts` — `grade`, `budget.reserve` / `authorizeSend` / `settle`
- `90-System/workbench/cloud/learning/budget-bridge.ts`
- `90-System/workbench/cloud/learning/repository.ts` — `activeFollowupSession`, `hasActiveFollowup`
- `90-System/workbench/cloud/stage2-router.ts` — `/learning/grade`, `/learning/session`, `/learning/open`, `errorResponse`
- `90-System/workbench/app/learning/NativeFollowupPanel.tsx` — `commit`, `reconcile`, `loadSession`, `confirmOriginalGrade`
- `90-System/workbench/app/learning/PrivateLearningPanel.tsx` — `mutate` / `retry` / 「查看上次批改状态」
- `90-System/workbench/app/learning/RecallAnswerPage.tsx` — `onRefresh`

对照表：`90-System/workbench/docs/formal/followup-grade-session/COVERAGE.md`。

同步点：`git log -1 -- 90-System/workbench/docs/formal/followup-grade-session`。不要把 Git SHA 写进仓库文件。覆盖的代码若在该提交之后改过，先按 `/maintain-formal-verification-skill` 更新模型，再把同步点前移。

## 不变量（人话）

1. **同一次作答最多扣一次额度。** 打破后学生会被多计一次批改。
2. **只读操作不扣额度。** GET session、刷新、「查看上次批改状态」的追问路径、`remaining()` 不得 `reserve`。
3. **会话不会永久卡在非终态。** `job=unknown` 可由「结束等待并保留作答」（`cancelGrade`）离开，变成 failed + GRADE_UNCERTAIN + not_sent，不退额。同一批 `answerIds` 仍不能 `requestGrade`。生产 `createLearningModel` 没有 `recover`。claim 之后 worker 丢失时仍可 `cancelGrade`，但不能恢复原结果。
4. **409 一定能导向当前用户自己的会话。** 打开追问撞上未完成记录时，信封必须带本人的 `conflictSessionId`。
5. **不会把别人的会话暴露给当前用户。** `owned` / `activeFollowupSession` 都按 `owner_id` 过滤。

当前代码在模型里：**1–5 应全部通过。** 不要为了让 TLC 变绿而改不变量含义。新的失败先对照代码：步骤在代码里走得通就是缺陷，走不通才是模型错了。本界不覆盖改写后再计费的第二轮（`commits=1`）。

## 怎么跑

不要为这次检查加 GitHub Actions。只在本机或云环境跑。

用 pstack `/statechart` 读结果（命令以该技能为准，不要把具体 CLI 抄进别的脚本）：

- 规格：`90-System/workbench/docs/formal/followup-grade-session/FollowupGradeSession.tla`
- 默认配置（含预期会失败的 3、4）：`FollowupGradeSession.cfg`
- 其余安全不变量：`FollowupGradeSessionSafety.cfg`
- 视图：`view.mjs`

把 `--out` 指到仓库外的临时目录。把 `chart.mmd` 和报告里的最短路径当作给读者的图。

检查能失败才有意义。确认 `FollowupGradeSessionBroken.cfg` 仍打破 `AtMostOneCharge`（突变：核对状态时凭空加一次扣费）。不要把 Broken 模块当成现行代码。

## 改模型时

一步对应代码里不可分割的一步。名字用本仓库的 route / `GradeJob.state` / 队列字段。补题路径不要加进来。发现代码打破不变量时记入清单，未经要求不要改业务代码。
