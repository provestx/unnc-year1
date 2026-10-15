<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage6 功能与数据流审计交接

固定候选 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，应用/原构建源 `8fbc417a2677023458b413c7c09378c437a155d5`；按 `0f5c662545e45b969a6b8dc49576714299077af0` 的集成交接开工。独立分支 `codex/stage6-flow-audit`，局部修复源码 **`9c96be7685d58f1450328bfd1284aeeaa2535e9b`**。本路上传→解析→分类编辑确认→本人课件/待办→私人作答/历史/恢复。跨模块、入口、契约、SQL 与最终组合验收交主协调器 `01a12fd6-bfb0-76a7-bb96-4a396b7860dc`；本路只修改 `lib/intake/client.ts` 和新增局部回归测试。

**确认七类 P2 功能缺陷；一类已给局部补丁，六类仍需协调器集成和验收。** 私人会话合法累计内容超过客户端响应上界，以及明确 409 被持续当作未知提交，是关键继续操作阻塞。所有结论来自合成数据/隔离资源；生产装配尚未接通，不称线上漏洞或生产验收。没有重复原解析、权限、预算、UI、HTTP整组或发布检查。

## 已修复 F-CONFIRM-422（P2）：被拒绝的分类编辑无法更正

候选源码：`lib/intake/client.ts:650–668` 创建 pending 后，只在成功时清空；409 才能显式 discard。`app/intake/IntakePanel.tsx:176–183` 因 pending 禁用编辑，`:765–784` 仅提供409的重新核对动作。服务端 `lib/intake/validation.ts:192` 明确拒绝空白标题；`cloud/intake/service.ts:782` 在正式版本及任务事务之前调用此校验。

触发：上传合成资料并获得合法草稿，把资料标题改成三个空格，再确认。实际 HTTP handler 在 SQLite 与本地 D1 均返回 `422 INVALID_INPUT / retryable:false`，材料版本和确认 operation 为0；客户端却保留原 pending，仍不能修改标题。候选定向回归 **0/2、child exit1**，失败点准确是 pending 未清空。见 [原失败](evidence/stage6-flow-audit/confirmation-before.log)。这是实际拒绝后的恢复缺口，不是模糊网络失败。

局部补丁只对经过严格客户端错误 envelope 校验的 `INVALID_INPUT && status===422 && !retryable` 清空本次 pending/receiptId，保留原上传、私有编辑与任务选择。用户更正后使用新 operationId，实际入库一次。没有对断线、无效响应、503或409统一解除保护，没有改服务端输入规则或契约。

已有 `stage2-intake-client.mjs` 覆盖同 operation 断线重试、无效回执、409显式重核和迟到轮询；未覆盖服务端确定性422后修正。同源码的新 [局部回归](../tests/stage6-flow-confirmation-rejection.mjs) 验证真实 handler/数据库拒绝、保留编辑和上传、修正后新 operation、唯一正式材料与原件。

## 未修复的六类 P2 与具体下一步

| ID                     | 源码与触发                                                                                                                  | 本次实际证据                                                                                                                                      | 建议集成                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| F-INTAKE-1             | `cloud/intake/service.ts:1047,1088`；`repository.ts:185,190`。取消1份，再有5份活动上传，恢复旧份                            | SQLite与真本地D1均 active **5→6**；恢复没有create里的事务内活动数检查                                                                             | 对 inactive→active 的恢复加入同事务数量断言；覆盖两恢复/恢复与上传争最后名额。不能只读count后写                      |
| F-INTAKE-2             | `cloud/intake/service.ts:659,671,1088,1095`。同operation/payload两个请求同时读旧revision再CAS                               | draft/cancel/resume各有一个成功、一个409；持久回执已完成，合成模型调用仍1次                                                                       | CAS输者读同owner/route/op/hash的匹配回执，严格验证后返回；未匹配继续拒绝。不得额外调用模型                           |
| L-FLOW-01              | `lib/learning/client.ts:417,434–455`；`service.ts:248`。另一标签页先保存，当前页旧revision作答                              | HTTP handler+真实client+SQLite：3次相同409，原operation数据库为0，pending持续占用，新操作被拒                                                     | 保留输入，显式读取当前revision并核对确定性未提交，再允许新op；保留未知提交的原op保护                                 |
| L-FLOW-02              | `cloud/learning/service.ts:269–278`；`lib/learning/client.ts:233–249,444`。44次各8000中文字符，仍在100次上限内              | 第44次确已保存；完整session **1,063,187 B > 1,048,576 B**，单次请求24,242 B；同op重试不重复写但永远INVALID_RESPONSE                               | 统一存储/响应容量契约，分页或可证明总容量门禁，并提供既有超限会话恢复；不能将已提交答案删掉或称未保存                |
| FLOW-MATERIAL-409      | `lib/materials/lifecycle-client.ts:242–251`；`cloud/materials/lifecycle.ts:561–569`。另一标签页先撤回，当前页旧revision提交 | 真本地D1+公共Request/Response路由+真实client：3次相同409、原op未提交、没有回读、其他材料也被pending阻止                                           | 仅在mutation明确拒绝时释放pending并允许刷新；成功回执后的readback失败继续保留原操作                                  |
| FLOW-CALENDAR-TIMEZONE | `cloud/access/task-confirmation.ts:206`；`app/tasks-view.tsx:213,673,687`。确认带UTC截止的待办，月界跨北京时间日期          | 真本地D1上传→确认→本人data均200；`2026-10-31T18:00:00Z`被日历放在10月31日，11月无此任务；Asia/Shanghai应11月1日02时。真实React SSR复现，未browser | 统一offset timestamp到网站北京时间显示/分组及编辑转换；存储保留真实instant；覆盖跨日/月/年和不同offset，不能只改标签 |

逐项的触发、旧覆盖、原始调度及补丁/回归建议见 [intake报告](evidence/stage6-flow-audit/intake-findings.md)、[私人学习报告](evidence/stage6-flow-audit/private-learning-findings.md)、[材料机器报告](evidence/stage6-flow-audit/material-result.json)、[日程机器报告](evidence/stage6-flow-audit/calendar-result.json)。并发 intake 复现用只读 barrier 固定合法的双读旧revision调度，仍使用真实服务/仓储/CAS/SQL；不是HTTP/浏览器验收。材料与学习公共路由通过实际 Request/Response handler执行，未启动浏览器或部署网络服务。

## 新验收与版本复用的准确边界

干净独立检出 **9c96be7685d58f1450328bfd1284aeeaa2535e9b**、同候选锁安装依赖，前后HEAD/clean与源码hash保持：

| 新检查                                        | 实际结果与证据                                                                                                                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新422恢复：SQLite与真本地D1                   | **2/2**，childstatus0/signal=null，0 fail/skip/cancel；[结果](evidence/stage6-flow-audit/confirmation-fixed.json)                                                                                          |
| 既有断线、无效回执、409显式重核三项定向回归   | **3/3**，childstatus0/signal=null，0 fail/skip/cancel；只执行name-pattern三项，[结果](evidence/stage6-flow-audit/recovery-fixed.json)                                                                      |
| 非增量TypeScript、两个变更文件ESLint/Prettier | 三个独立childstatus0/signal=null，前后clean；[类型](evidence/stage6-flow-audit/types-fixed.json)、[lint](evidence/stage6-flow-audit/lint-fixed.json)、[格式](evidence/stage6-flow-audit/format-fixed.json) |

未新增整站构建、浏览器或生产验收。8fbc原构建只属于旧应用源，不能改称9c96的新构建。首次复用main依赖缺 `@noble/hashes` 候选版本，fixture bundle失败；[setup失败](evidence/stage6-flow-audit/confirmation-setup-failed.log)原样保留，不当业务缺陷。随后在隔离工作树按候选 `package-lock.json` 运行 `npm ci --cache /tmp/unnc-flow-npm-cache --no-audit --no-fund`，792包、14秒成功；锁未变化。不是复用旧依赖的成功声明。

未修复项只作诊断：intake SQLite/D1各 **0 pass/4 expected fail、exit1**；learning **2/2缺陷存在断言、exit0**；material与calendar各 **1/1缺陷存在断言、exit0**。这些通过说明缺陷仍存在，**不能计为修复验收通过**。子路原执行树dirty，相关功能源码逐文件匹配4670；脚本搬迁/格式变化与原执行hash的限制均留在子报告中。诊断脚本放evidence目录，不混入正式回归测试。

复用Stage6 HTTP5固定7c9、cc4维护浏览器1，以及Stage2解析/确认、Stage3/4私人学习/生命周期证据，只引用其原SHA和原配置。9c96只有本路客户端补丁；本路没有重跑旧整组或累加重叠计数。机器清单含固定源码、直接child状态、产物hash和相关文件差分：[flow-audit.json](evidence/stage6-flow-audit.json)。原stdout/stderr分别保存，没有虚构交错顺序。

Node24.19/npm11.9，Miniflare4.20260515.0/workerd1.20260515.1/Wrangler4.92.0、Wrangler-scope esbuild0.27.3，兼容日期2026-05-15；SQLite内存且FK启用，本地D1无持久化、loopback、outbound禁止。所有账号/文本/文件/对象为合成；真实模型、OCR、生产、凭据、付费资源、Mac均未操作。

## 未验观察与接管范围

两个静态疑点保持“未验证”：同字节并发confirm的verified-clean/initial revision是否始终采用赢家版本；同页评分等待中取消按钮是否可用。已有版本数量/服务取消证据不证明这两个接缝，不能列为第七/第八个已证缺陷。

本路形成可审阅局部补丁及draft PR；不合并main或部署。其余六类由协调器统一修复并做各自定向回归，特别是长会话契约与明确拒绝/提交后回读失败的区分。课件/本人待办已复用既有原子确认链；网站日程已做上述UTC跨月的D1+React SSR诊断，任务不自动写Notion或Google日历，本路未接通外部日程服务。根AGENTS与本路交接已读；仓库无`.agents/skills`，环境`.agents`为空；工具不支持对话重命名，已说明。

归档时显式绕过仓库对docs的格式/lint忽略规则做静态检查，诊断脚本仅格式化、没有重跑业务用例；原运行/迁移hash保留，各脚本当前hash以总机器清单为准。原执行的proof runner字节另存 `proof-runner-executed.mjs.txt`。

完整 `git diff --cached --check` 在三份原始TAP失败日志发现行尾空白；原字节保留，未把日志改写成新的运行结果。排除原始 `.log` 后的交付文件空白检查通过，不能称完整检查无警告。
