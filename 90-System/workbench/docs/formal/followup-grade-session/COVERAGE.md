# 精细追问 + 批改会话：模型与代码对照

补题（生成回忆题、重新生成题目）不在本模型内。交叉点见文末。

同步点：以本目录最近一次 git 提交为准，不要把 SHA 写进仓库文件。

## 状态 → 代码

| 模型状态 | 代码 |
| --- | --- |
| `session=none` | 尚无 `private_learning_sessions` 行 |
| `guided=answering` / `needs_correction` / `passed` | `lib/learning/domain.ts` `guidedSchema.state`；写入于 `LearningService.open`、`completeValidatedGrade` |
| `job=queued` | `LearningService.requestGrade` 写入 `GradeJob.state` |
| `job=running` `delivery=possibly_sent` | `LearningService.executeGrade` claim |
| `job=validated` | `executeGrade` 在模型返回后 `grade.validated` |
| `job=complete` | `completeValidatedGrade` |
| `job=failed` `delivery=not_sent` | `rejectQueuedGrade` 或 `grade.failure` + `LearningModelFailure("not_sent")` |
| `job=unknown` | `grade.failure` 当 outcome 不是 not_sent/reported；`model.ts` settle unknown |
| `job=cancelled` | `cancelGrade` |
| `queue=grade_unacked` | `LearningMutationQueue.pending` 且尚无 `receipt` |
| `queue=grade_acked` | 已有 receipt，只读 readback |
| `ui=conflict` | `NativeFollowupPanel` 409 后 `setConflictSessionId` |
| `crashed` | worker 在 claim 之后丢失；`createLearningModel` 无 `recover` |

## 转移 → 代码

| 模型动作 | 文件与函数 |
| --- | --- |
| `ClientOpenFollowup` | `NativeFollowupPanel.commit("open")`；`LearningMutationQueue.perform` |
| `ServerAcceptOpen` | `LearningService.open`；`stage2-router` `POST /api/local/v2/learning/open` |
| `ServerConflictOpen` | `LearningService.open` `hasActiveFollowup`；`repository.activeFollowupSession`；`errorResponse` |
| `ServerConflictOpenMissingId` | 同上两拍之间 TOCTOU |
| `ClientLoadConflictSession` | `NativeFollowupPanel.loadSession(conflictSessionId)` GET |
| `ClientSaveAnswer` | `NativeFollowupPanel.saveDraft`；`PrivateLearningPanel.mutate("answer")`；`LearningService.saveAnswer` |
| `ClientSubmitGrade` | `NativeFollowupPanel.commit("grade")`；`PrivateLearningPanel.mutate("grade")`；`LearningService.requestGrade` |
| `OtherTabSubmitGrade` | 另一标签页独立 `LearningMutationQueue`；`requestGrade` 对 queued/running/validated 抛 `REVISION_CONFLICT` |
| `ServerAcceptGrade` | `requestGrade` commit `queued`+`not_sent`；**不**调用 `budget.reserve` |
| `ServerGradeReceiptLost` | `client.ts` 丢失回执仍保留同一 `operationId` |
| `ServerGradeAbortBeforeCommit` | #378：中止后 `PENDING_OPERATION`，不新开操作 |
| `ClientFollowupCheckStatus` | `NativeFollowupPanel.reconcile` → `confirmPendingGrade` → GET `session` |
| `ClientRecallCheckStatus` | `PrivateLearningPanel.mutate()` → `queue.retry()`，无 receipt 时再 POST `/learning/grade` |
| `ServerGetSession` | `LearningService.readSession` + `owned`；`remaining` 只读额度 |
| `ServerGetIdleSession` | 无 job、无 pending 时的 `loadSession` / `refresh` GET |
| `ClientRefresh` | `NativeFollowupPanel.refresh`；`PrivateLearningPanel.restoreHistory` / `onRefresh` |
| `ClientHideTab` / `ClientShowTab` | `visibilityState`；追问 mutation 客户端不随 history effect 重建 |
| `ServerClaim` | `executeGrade` `grade.claim` |
| `ServerReserve` / `ServerCharge` | `model.ts` `budget.reserve` / `authorizeSend`；`budget-bridge.ts` |
| `ServerRefundUnsent` | `model.ts` 发送前失败 `settle(not_sent)` |
| `ServerValidate` / `ServerComplete` | `grade.validated` / `completeValidatedGrade` |
| `ServerUnknown` | `LearningModelFailure("unknown")` |
| `ServerCrashAfterClaim` | claim 后进程丢失；`executeGrade(..., recoveryOnly)` 需要 `model.recover` |
| `ClientCancel` | `LearningService.cancelGrade` |
| `OtherAccountRead` | `owned`：`ownerId` 不符 → `NOT_FOUND` |
| `Done` | 终态 stutter，避免 TLC 把完成当成死锁 |

## 不在模型内

- 补题：`QuestionRegeneration.tsx`、`lib/materials/question-client.ts`、`reconcileQuestionGeneration`
- OCR、资料上传、理解讲解（`understanding`）除共享 `LearningMutationQueue` 外
- 全站日/月金额上限的具体数字，只保留「一次作答至多扣一次」
- 后台 wakeup 的调度延迟（抽象成 `ServerClaim` 最终发生或 `crashed`）

## 与补题工作线的交叉点（未改这些文件）

若补题分支同时改下列文件，需要协调，本 PR 只新增验证文件：

- `90-System/workbench/lib/learning/client.ts`（队列与 409 信封）
- `90-System/workbench/lib/learning/domain.ts`（`conflictSessionId`）
- `90-System/workbench/cloud/learning/service.ts`（`open` / `requestGrade`）
- `90-System/workbench/app/learning/NativeFollowupPanel.tsx`

补题自己的模块本模型未覆盖，也未修改。
