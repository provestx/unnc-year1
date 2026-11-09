# TLC 与状态图结果

工具：TLA+ TLC 2.19（tla2tools 1.7.4）+ pstack `/statechart`。未跑 GitHub CI，未调模型 API，未碰线上数据。

同步点：以本目录最近一次提交为准，不把 Git SHA 写进本文件。

## 检查规模

| 配置 | 生成状态 | 互异状态 | 搜索深度 | 结果 |
| --- | ---: | ---: | ---: | --- |
| `FollowupGradeSession.cfg`（含不变量 3、4） | 2182 | 468 | 17 | 全部不变量通过 |
| `FollowupGradeSessionSafety.cfg` | 2182 | 468 | 17 | 安全不变量通过 |
| `FollowupGradeSessionBroken.cfg` | （反例） | — | — | `AtMostOneCharge` 失败（突变体，证明检查能红） |

指纹碰撞乐观估计约 `4.3E-14`。

本界不覆盖「结束等待后改写作答、再计第二次费」：`commits=1` 且同一 `answerIds` 在 `failed`+`GRADE_UNCERTAIN` 后禁止 `ClientSubmitGrade`。产品允许改写后再扣一次，由服务端测试覆盖。

## 不变量

| 不变量 | TLC | 人话 |
| --- | --- | --- |
| `AtMostOneCharge` | 通过（现行模型） | 同一次作答最多扣一次额度 |
| `ReadsDoNotCharge` | 通过 | 只读 GET / 刷新 / 「查看上次批改状态」不扣额度 |
| `NoChargeBeforeSend` | 通过 | `requestGrade` 入队不扣；`authorizeSend` 才扣 |
| `QueuedImpliesCommitted` | 通过 | queued 及以上意味着 grade 操作已提交 |
| `ConflictIsOwnOrMissing` | 通过 | 若带了 `conflictSessionId`，只可能是本人会话 |
| `NoForeignDisclosure` | 通过 | 他人读本人会话不会得到正文 |
| `ConflictAlwaysDirected` | 通过 | 每个追问 409 都能导向本人会话 |
| `NotStuckNonterminal` | 通过 | `unknown` 可由「结束等待」离开，不是吸收态 |

## 读者向状态图（主路径，含代码）

```mermaid
stateDiagram-v2
  [*] --> 空闲
  空闲 --> 正在打开: 开始追问\nNativeFollowupPanel.commit open\nLearningMutationQueue.perform
  正在打开 --> 作答中: 打开成功\nLearningService.open\nPOST /learning/open
  正在打开 --> 冲突有会话: 409 且带 conflictSessionId\nopen 单次 activeFollowupSession\nerrorResponse
  冲突有会话 --> 作答中: 打开待确认记录 GET\nloadSession(conflictSessionId)\nreadSession
  作答中 --> 作答中: 保存作答\nsaveDraft / saveAnswer\nPOST /learning/answer
  作答中 --> 正在提交批改: 提交并检查\ncommit grade / requestGrade\nPOST /learning/grade
  正在提交批改 --> 待确认已排队: 入队 queued not_sent\nrequestGrade 不 reserve
  正在提交批改 --> 待确认无回执: 回执丢失或中止\n同一 operationId 留在队列
  待确认无回执 --> 待确认已排队: 核对只 GET\nconfirmPendingGrade / mutate 无 route
  待确认已排队 --> 发送中: executeGrade claim
  发送中 --> 发送中已扣额: model.grade authorizeSend
  发送中 --> 未发送失败: settle not_sent
  发送中 --> 结果未知: LearningModelFailure unknown
  发送中已扣额 --> 已校验: grade.validated
  已校验 --> 完成: completeValidatedGrade
  待确认已排队 --> 完成: 查看上次批改状态 GET\nreadSession
  发送中 --> 已取消: cancelGrade queued/running
  结果未知 --> 未发送失败: 结束等待\ncancelGrade unknown\n不退额
```

## `/statechart` 全图

互异状态 468 ≤ 500，全图 46 个图状态、125 条箭，见本次云环境 `/tmp/followup-grade-exits/statechart`（不入库）。仓库内 `statechart-report.md` 只记规则清单。

无打破规则的路径。`ConflictAlwaysDirected` 与 `NotStuckNonterminal` 已通过。

## 原反例如何关闭

### 1. `ConflictAlwaysDirected`

`LearningService.open` 只查一次 owner 作用域的 `activeFollowupSession`。409 始终带该 UUID。fence 失败 catch 再查同一函数。损坏的 `session_id` 抛 UNAVAILABLE，不返回空 id。

### 2. `NotStuckNonterminal`

`cancelGrade` 接受 `unknown`：写成 `failed` + `GRADE_UNCERTAIN` + `delivery=not_sent`，不 abort、不 settle 退额。`sameAnswersAsUncertainJob` 按已计费行的 `questionId` + `text` 判定同一作答（save 会换新 `answerId`）。学生看到「结束等待并保留作答」。

### 3. 原题「查看上次批改状态」

`PrivateLearningPanel.mutate()` 无 route 且当前是 grade、无冲突时走 `confirmPendingGrade` / GET，不再 `queue.retry()` POST。

### 4. worker 在 claim 后丢失 — 本轮不做

`executeGrade(..., recoveryOnly)` 仍需要 `model.recover`。学生仍可 `cancelGrade`。不能把已返回的结果捞回来。
