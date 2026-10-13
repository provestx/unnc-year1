<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage6 intake 功能审计：固定源码诊断

审计候选 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，应用候选 `8fbc417a2677023458b413c7c09378c437a155d5`。本路仅审查 intake service/repository/adapters 和解析→草稿→确认→取消/恢复；没有修改业务代码、契约、SQL、入口或生产配置。两类 P2 功能缺口在真实本地 SQLite 与 Miniflare D1 重现。生产装配尚未接通，本报告不称线上漏洞。

## F-INTAKE-1（P2）：恢复绕过活动 intake 数量上界

具体源码：`cloud/intake/service.ts:299`、`:1047`、`:1088`；`cloud/intake/repository.ts:118`、`:185`、`:190`。

上传先只读检查 active<5，create 同批次在插入后断言 active<=5，已防并发上传突破上界。取消/失败条目不计 active；resume 只检查状态、revision、保留期和原件存在，然后通过 change 将其设为 validating。change 的事务没有活动数量检查。

触发：同一合成用户先上传、解析并取消 1 个条目，再上传 5 个活动条目，恢复前一 cancelled 条目。观察：before.active=5，after.active=6，resume 返回 validating；bytes 始终为 198。可以重复恢复多个 cancelled/failed 条目，活动解析/草稿数超出定义的 5 个上界。没有证据表明已经重复正式材料、覆盖任务或扩大人民币预算。

已有覆盖：`tests/stage2-intake-lifecycle.mjs:250` 验证并发**新上传**数量上界；`:310` 验证取消/恢复重新解析；两者没有组合“已满活动数量后恢复”。既有结果按原源码/旧证据保留，本轮没有重跑它们。差分诊断仅添加该组合。

建议：由公共集成负责人在 inactive→active 的恢复事务内加入活动数量断言（不能只新增事务前 count）。超限应原子回滚到原 cancelled/failed，并按现有上传策略返回有界输入拒绝；同操作已提交的回执重放先于配额拒绝。补回归：已满后的单次恢复、两次恢复竞争仅剩一个名额，以及恢复与上传竞争。无需改 schema 或预算。

## F-INTAKE-2（P2）：同 operation 并发重放误报 revision 冲突

具体源码：`cloud/intake/service.ts:626`、`:635`、`:659`、`:671`、`:1044`、`:1088`、`:1095`；`cloud/intake/repository.ts:229`、`:234`。

触发：两个请求的可信账号、route、operationId、requestHash、expectedRevision 和 payload 完全相同；它们在首次 operation 查询尚未发现回执，并均读到同一旧 intake revision 后进入 CAS。真实 D1 可以产生这种调度。赢者原子创建/完成 operation；输者的 change 读到已变 revision 返回 false，draft 或 control 直接抛 409 REVISION_CONFLICT，没有重读同 operation 的匹配回执。

三条定向观测：draft/cancel/resume 各有一个 fulfilled，另一个 rejected REVISION_CONFLICT；draft 模型合成调用仍是 1 次，且持久 operation 为 complete；cancel/resume 持久状态分别为 cancelled/validating。数据库正确保持单次写入，本缺口是错误响应：有效重复请求被判为用户冲突，要求多余错误恢复。没有确认资料/任务重复、数据丢失或额外模型调用。

调度限制：复现脚本只在 repository.load 的前两次读取后设 barrier，固定“双读旧 revision”的合法并发顺序；仍使用真实 IntakeService、repository、SQL batch、CAS 和事务断言。未加 barrier 的第一次 SQLite 试跑，前三项在自然调度下通过，不能据此断言每次并发必然失败。barrier 诊断证明存在失败窗口，不能称 HTTP/浏览器验收。

已有覆盖：`tests/stage2-intake-lifecycle.mjs:286` 在第一请求已 claim 后重放，同新 operation 冲突；`:354` 取消后顺序重放旧 cancel 回执；`:376` 与 `tests/stage2-intake-miniflare.mjs:236` 验证确认端点的并发同 operation（confirm 已在 prepare/batch 后重读回执）。这些没有同时开始的 draft/cancel/resume 双读窗口。本轮没有重跑旧整组。

建议：仅在初次 claim/change 的 CAS 输者路径重读同账号、route、operationId、requestHash。匹配 complete 时返回严格验证的原回执；draft 的匹配 pending 可返回已验证的当前状态；不存在匹配回执时继续原 revision 冲突，不调用第二次模型。保持 changed-payload 的 IDEMPOTENCY_CONFLICT 和迟到解析/模型的取消 fence；不要用无条件“忽略 409”修复。

## 实际执行与证据界限

| 诊断                                            | 命令（原执行路径）                                                   | 结果                                                          | 原始日志                                     |
| ----------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------- |
| SQLite fixed-source diagnostic expected fail    | `node --test tests/stage6-flow-intake-audit.mjs`                     | 0 pass / 4 fail / 0 skip / 0 cancel，工具退出码 1，214.151ms  | `intake-sqlite-diagnostic-expected-fail.log` |
| 真本地 D1 fixed-source diagnostic expected fail | `STAGE6_FLOW_D1=true node --test tests/stage6-flow-intake-audit.mjs` | 0 pass / 4 fail / 0 skip / 0 cancel，工具退出码 1，9738.422ms | `intake-d1-diagnostic-expected-fail.log`     |

诊断断言表达应满足的行为，当前预期失败用于证明上述缺口，不是正式回归通过。Node v24.19.0 / npm 11.9.0 / Miniflare 4.20260515.0 / workerd 1.20260515.1 / Wrangler 4.92.0 / 实际 Wrangler-scope esbuild 0.27.3。本地 D1 compatibilityDate=2026-05-15，d1Persist=false，监听 127.0.0.1，outboundService 一律抛错；parser/provider/存储均为合成 fixture，没有真实模型、凭据、Cloudflare 资源或付费调用。SQL 使用既有 `tests/stage2-intake-storage-helper.mjs` 的合成隔离 schema，因此不声称完整生产迁移或 HTTP 验收。

执行树因本路新脚本与其他路修改而 dirty；不能写 clean candidate acceptance。执行前后相关业务文件与 4670 的 git diff 为零。两核心文件最后改动来自 `38a7868433585e0ac32c339c31211b17fa1172ae`，这次是新增故障组合诊断；没有把历史 HTTP/SQLite/D1 的 pass 数累加到本轮。

原 D1 执行脚本归档 `repro-intake-run-source.mjs.txt`，sha256=`b113a3aa40ac90987e7c6d36ec2744279f720e7f16f090b66d9bd41456250657`。随后将脚本从 tests 移到 evidence，调整两个相对路径并格式化，现为 `repro-intake.mjs`；ESLint、Prettier、node --check 通过，未再次执行诊断，不把移位后的脚本 hash 当作原运行 fingerprint。SQLite barrier 运行时脚本尚无 D1 分支，未即时保存独立脚本 hash，属于明确的来源限制；对应业务源码 hash 已核对。若需复现当前保留的诊断，在应用目录运行 `node --test docs/evidence/stage6-flow-audit/repro-intake.mjs` 或加 `STAGE6_FLOW_D1=true`；仍预期失败，不列入 npm test 正式回归。

| 文件                                       | SHA-256                                                            |
| ------------------------------------------ | ------------------------------------------------------------------ |
| cloud/intake/service.ts                    | `632a46b27b2b2458ee0056f18e7560d1ae705300713c210f1aacca287a757606` |
| cloud/intake/repository.ts                 | `b8183c3f7a25e6a12df7880ba3db16c6caac2efae2fa9489b3692eada0926ca7` |
| lib/intake/validation.ts                   | `48ae11679ba368feca3dffd484ee30da185941c79558a531f10150ad91956729` |
| lib/stage2-contracts.ts                    | `714025a80f6993e4decfa4348a810526c6937663b976b59ed83801efc8e60452` |
| tests/stage2-intake-storage-helper.mjs     | `85330195a7ff807301fa2bf8651f0248b9604b65dc8f73fa843a6d5dcbbbf3e3` |
| package-lock.json                          | `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86` |
| repro-intake.mjs（移位后、本报告原记录时） | `55253e3fce0425daa7815fe9cdd507a9401fee960903c4208213a1f6c2fa3176` |
| intake-sqlite-diagnostic-expected-fail.log | `27a0eadfbba97ce018d94fbc21b8ae47c56f0914f9e5688dcb0a17baad0f680f` |
| intake-d1-diagnostic-expected-fail.log     | `6b845f06689b9b6e5faf3912c3265e42f8379b3d952a3d955702502539cb1ce7` |

未定缺陷、转协调器核对：同字节并发 confirm 皆先读到 findVersion 空，各自随机 version revision；repository 在冲突后采用赢者 material_versions，但仍可能插入后方不同 revision 的 initial questions。已有并发覆盖版本/贡献/原件数量，不含 verified-clean/initial 赢者一致性。本路未追加该材料接缝测试，不能列为已证实问题。

待公共负责人处理两类建议与最终回归，root 统一提交证据。本子代理没有对话重命名工具，按 AGENTS 的工具不支持例外跳过并已通知协调器。

Root最终归档时显式绕过docs忽略规则再做纯格式检查，当前诊断脚本SHA-256为 `53a82631b7da3ce016d61cf623a3908c639903e79733f874fec848ab940bfd79`；未重跑业务用例。历史执行/移位hash保留，上级机器清单记录最终归档字节。
