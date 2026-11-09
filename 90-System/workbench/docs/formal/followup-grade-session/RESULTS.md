# TLC 与状态图结果

工具：TLA+ TLC 2.19（tla2tools 1.7.4）+ pstack `/statechart`。未跑 GitHub CI，未调模型 API，未碰线上数据。

基线代码：`main` 上 #381 合并后的工作副本（线上当时为 `d3b50b9a`）。同步点见本目录最近提交，不把 SHA 写进文件。

## 检查规模

| 配置 | 生成状态 | 互异状态 | 搜索深度 | 结果 |
| --- | ---: | ---: | ---: | --- |
| `FollowupGradeSession.cfg`（含不变量 3、4） | （先撞反例再继续） | 770 | 17 | `ConflictAlwaysDirected`、`NotStuckNonterminal` 失败 |
| `FollowupGradeSessionSafety.cfg` | 3580 | 770 | 17 | 其余安全不变量通过 |
| `FollowupGradeSessionBroken.cfg` | （反例） | — | — | `AtMostOneCharge` 失败（突变体，证明检查能红） |

指纹碰撞乐观估计约 `1.2E-13`。

## 不变量

| 不变量 | TLC | 人话 |
| --- | --- | --- |
| `AtMostOneCharge` | 通过（现行模型） | 同一次作答最多扣一次额度 |
| `ReadsDoNotCharge` | 通过 | 只读 GET / 刷新 / 追问「查看上次批改状态」不扣额度 |
| `NoChargeBeforeSend` | 通过 | `requestGrade` 入队不扣；`authorizeSend` 才扣 |
| `QueuedImpliesCommitted` | 通过 | queued 及以上意味着 grade 操作已提交 |
| `ConflictIsOwnOrMissing` | 通过 | 若带了 `conflictSessionId`，只可能是本人会话 |
| `NoForeignDisclosure` | 通过 | 他人读本人会话不会得到正文 |
| `ConflictAlwaysDirected` | **失败** | 每个追问 409 都能导向本人会话 |
| `NotStuckNonterminal` | **失败** | 不会永久停在非终态 `unknown` |

## 读者向状态图（主路径，含代码）

```mermaid
stateDiagram-v2
  [*] --> 空闲
  空闲 --> 正在打开: 开始追问\nNativeFollowupPanel.commit open\nLearningMutationQueue.perform
  正在打开 --> 作答中: 打开成功\nLearningService.open\nPOST /learning/open
  正在打开 --> 冲突有会话: 409 且带 conflictSessionId\nopen + activeFollowupSession\nerrorResponse
  正在打开 --> 冲突无会话: 409 但缺 id\nhasActiveFollowup 与 activeFollowupSession 两拍
  冲突有会话 --> 作答中: 打开待确认记录 GET\nloadSession(conflictSessionId)\nreadSession
  作答中 --> 作答中: 保存作答\nsaveDraft / saveAnswer\nPOST /learning/answer
  作答中 --> 正在提交批改: 提交并检查\ncommit grade / requestGrade\nPOST /learning/grade
  正在提交批改 --> 待确认已排队: 入队 queued not_sent\nrequestGrade 不 reserve
  正在提交批改 --> 待确认无回执: 回执丢失或中止\n同一 operationId 留在队列
  待确认无回执 --> 待确认已排队: 追问核对只 GET\nconfirmPendingGrade
  待确认无回执 --> 待确认已排队: 原题核对可能再 POST\nPrivateLearningPanel.mutate retry
  待确认已排队 --> 发送中: executeGrade claim
  发送中 --> 发送中已扣额: model.grade authorizeSend
  发送中 --> 未发送失败: settle not_sent
  发送中 --> 结果未知: LearningModelFailure unknown
  发送中已扣额 --> 已校验: grade.validated
  已校验 --> 完成: completeValidatedGrade
  待确认已排队 --> 完成: 查看上次批改状态 GET\nreadSession
  发送中 --> 已取消: cancelGrade
  结果未知 --> 结果未知: GET 只能看，不能 cancel/新开批改
```

## `/statechart` 反例路径图（TLC 预算 500，只画打破规则的路径）

互异状态 770 > 500，故只输出 bug path：12 个状态、11 条箭。

```mermaid
stateDiagram-v2
  direction LR
  state "会话" as r0 {
    s0: 无会话
    s1: 追问作答中
    s2: 已作答
    s3: 已排队
    s4: 发送中
    s5: 结果未知
    [*] --> s0
    s0 --> s1: 打开新追问会话
    s1 --> s2: 保存作答
    s2 --> s3: 登记批改（未扣额度）
    s3 --> s4: 开始发送模型
    s4 --> s5: 发送结果未知
  }
  state "界面" as r1 {
    s6: 空闲
    s7: 正在请求
    s8: 正在作答
    s9: 冲突（无会话 id）
    s10: 待确认批改
    [*] --> s6
    s6 --> s7: 开始追问
    s7 --> s8: 打开新追问会话
    s8 --> s7: 开始追问 / 提交并检查
    s7 --> s9: 409 但没有会话 id
    s7 --> s10: 登记批改（未扣额度）
  }
  state "额度" as r2 {
    s11: 未扣额度
    [*] --> s11
  }
```

完整 TLC 输出文件见本次云环境 `/tmp/followup-grade-out2`（不入库）。

## 反例

### 1. `ConflictAlwaysDirected` — 已由模型证实

步骤：空闲 → 开始追问 → 打开成功 → 再次开始追问 → `ServerConflictOpenMissingId`。

代码：`LearningService.open` 先 `hasActiveFollowup` 再 `activeFollowupSession`（`cloud/learning/service.ts`）。中间会话被结束则 409 的 `reason=active-followup` 但没有 UUID。`NativeFollowupPanel` 无 `conflictSessionId` 时文案是「请从最近追问记录继续」，没有「打开待确认的追问记录」按钮。

学生能看到：第二次打开追问失败，不知道点哪条记录；不会扣额度（模型里 `charged=0`）。

### 2. `NotStuckNonterminal` — 已由模型证实

步骤：打开 → 作答 → 提交 → 入队 → claim → `ServerUnknown`。

代码：`cloud/learning/model.ts` `LearningModelFailure("unknown")`；`requestGrade` 对 `job.state==="unknown"` 抛 `GRADE_UNCERTAIN`；`cancelGrade` 只接受 queued/running；`createLearningModel` 无 `recover`。

学生能看到：进度停在「批改结果待确认」；「查看上次批改状态」只能 GET；不能合法再交同一轮，也不能取消这一 job。若此时已 `authorizeSend`，额度已扣且无结果（本最短反例在扣费前，`charged=0`；扣费后的 unknown 仍可达，属同一代码路径）。

### 3. 原题「查看上次批改状态」再 POST — 推测（模型未证伪多扣）

`PrivateLearningPanel.mutate()` 无参时走 `queue.retry()`，无 receipt 会再 POST `/learning/grade`。追问面板走 GET。同 `operationId` 时 `requestGrade.existing` 幂等，不增加 `charged`。未见「新 UUID + 第二次 settle」的现行代码路径被 TLC 找到。

### 4. worker 在 claim 后丢失 — 推测（可 cancel，故未写入失败不变量）

`executeGrade(..., recoveryOnly)` 需要 `model.recover`，生产 `createLearningModel` 没有。学生仍可 `cancelGrade`。不能把已返回的结果捞回来。
