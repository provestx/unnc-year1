<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 已结算输出拒绝的分类修复

基线为已发布main `fd282599f5be1cf92757c739e9762867a17c9e3e`。本次修复针对真实D1已证实的`reported`状态在执行器与学习服务之间丢失；模型输出失败的具体字段仍待日志，不改严格schema或计时器，不回填旧UNKNOWN。

执行记录和完整native+monetary账本finish均返回确认后，才签发进程内部WeakMap凭证。凭证绑定真实错误对象、executor、PreparedModelRequest对象、requestHash、attemptId、actorHash及realm，精确消费一次。任一确认丢失不签发；错误自报`billing`、复制对象、换请求或执行器均不能获信。

本地相关回归56/56通过（不相加重复计算独立复核）：

- `learning-reported-failure.mjs`：6项，SQLite和本地Worker/D1各3种模式。实际configured生产装配、ReviewedLearningModelLedger、D1DailyUsage、PrivateLearningService；仅外部模型替身。已结算输出拒绝→failed/returned、保留原答案、grade为null；execution写确认或native账本回读确认丢失→unknown/possibly_sent。相同操作后续执行不再次调用模型或结算；旧两笔UNKNOWN及¥2预占逐行保持。
- `phase15-production-model-ports.mjs`：原装配32项通过。
- `stage8-model-domain-bridges.mjs`：18项通过，含新抗伪造/身份绑定/一次消费与内部普通错误分类；原不合格输出继续拒绝。
- 56项真实日志：`/tmp/unnc-learning-reported-failure-native.log`。

TypeScript `--noEmit --incremental false`、三个产品和两个测试的ESLint/Prettier、最终框架构建、diff检查均通过。对应日志为`/tmp/unnc-reported-failure-{typescript,lint,format,build}.log`。

随后仅登记实际PR108的发布来源（`scripts/release-ci-status.mjs`），不改产品文件；扩展原精确tree/branch/PR核验用例，完整`release-promotion.mjs`16/16通过，保留main移动、来源移动及tree失配拒绝，日志`/tmp/unnc-reported-failure-promotion.log`。GitHub发布会对最终main重新构建并记录未运行CI/smoke的真实范围。

独立只读审查未发现阻断，另跑新configured/service的SQLite3项与原ledger SQLite5项通过。额外原ledger原生D1全套在启动74秒无进展后取消，不计通过；上述56项中实际configured/D1三模式已分别通过，取消结果不替代也不抹去其范围。

本批按现有用户指令不运行GitHub回归CI或Claude。未执行新付费调用、生产写入、旧UNKNOWN重发或退款。此分类修复尚未发布，不代表真实AI全链路验收通过。
