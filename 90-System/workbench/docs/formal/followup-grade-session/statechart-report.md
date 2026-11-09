# FollowupGradeSession

TLC reached 770 states, more than the chart budget of 500, so the chart draws only the bug paths: 12 states and 11 arrows.
The step 打开新追问会话 changes 会话 and 界面 at the same time.
The step 登记批改（未扣额度） changes 会话 and 界面 at the same time.

## ConflictAlwaysDirected breaks
The shortest path has 4 steps:
0. 会话 无会话, 界面 空闲, 额度 未扣额度
1. 开始追问: 会话 无会话, 界面 正在请求, 额度 未扣额度
2. 打开新追问会话: 会话 追问作答中, 界面 正在作答, 额度 未扣额度
3. 开始追问: 会话 追问作答中, 界面 正在请求, 额度 未扣额度
4. 409 但没有会话 id: 会话 追问作答中, 界面 冲突（无会话 id）, 额度 未扣额度

## NotStuckNonterminal breaks
The shortest path has 7 steps:
0. 会话 无会话, 界面 空闲, 额度 未扣额度
1. 开始追问: 会话 无会话, 界面 正在请求, 额度 未扣额度
2. 打开新追问会话: 会话 追问作答中, 界面 正在作答, 额度 未扣额度
3. 保存作答: 会话 已作答, 界面 正在作答, 额度 未扣额度
4. 提交并检查: 会话 已作答, 界面 正在请求, 额度 未扣额度
5. 登记批改（未扣额度）: 会话 已排队, 界面 待确认批改, 额度 未扣额度
6. 开始发送模型: 会话 发送中, 界面 待确认批改, 额度 未扣额度
7. 发送结果未知: 会话 结果未知, 界面 待确认批改, 额度 未扣额度

## Rules that hold
TypeOK, AtMostOneCharge, ReadsDoNotCharge, ConflictIsOwnOrMissing, NoForeignDisclosure, NoChargeBeforeSend, QueuedImpliesCommitted
