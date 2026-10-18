<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 2026-10-18 练习续答、逐题追问与耗时观测

独立分支 `codex/learning-continuity-observability-20261018`，以第一批 PR117 为叠加基线；实现始于 `466c2c4e94f8231da14eb1e1e9b88fb6f96a0fa0`，交付前正常快进纳入独立 CI 修复 `d9243a56252066b9e9af428bf9069c8b6a2f6213`。该依赖只改 selector／测试／CI 复盘，不改本批产品源码。五项后续范围已获明确实现授权；此分支用于实现、验证、推送与草稿审查，未获本批生产发布授权。本地模型、资料与账号为合成数据或替身，没有付费 AI、生产写入、资料导入、数据库迁移或权限／预算／部署配置变更。

## 实现与安全边界

1. 恢复列表使用一次本人历史查询，按不同资料版本复用元数据校验，最多六路并发，不逐 session 读详情，不读 R2 原件。名称来自账号内已验证资料元数据，不用文件名推断课程。已答题数只统计最新有效作答；自动保存后沿用同资料版本的已核验名称，并从确认会话更新计数和反馈状态，不追加列表请求；反馈状态以当前最新作答均有反馈为准。来源失效不暴露旧资料标题；读取技术失败明确报错。展示字段不进入来源指纹、模型授权或幂等 hash。新客户端通过显式摘要请求头兼容旧服务响应。
2. 全题页保留所有题目、自动保存和全题有效且确认保存后才可批改的门槛。题号导航、跳至首个未答题按当前输入判断完成，按钮至少 44px，换行且支持键盘焦点；不会因导航发起保存或批改。作答时继续隐藏反馈。
3. 等待阶段只使用本轮操作编号和已验证持久 job。请求未确认、等待开始、等待 AI 结果、结果已验证但待保存、完成及 UNKNOWN 各自显示；旧批改的 complete 不能确认新请求。只看到 in-flight POST 时不声称模型已发送。没有轮询或新后台异步批改，不承诺离开页面后继续；未确认输入仍提示先保存，UNKNOWN 不自动重发。
4. 全题反馈和历史逐题反馈可选择准确的 parent session/answer。先只读原题、原答与反馈，再由用户明确开始，复用现有 open(drill,basis) 的身份、来源、资格、版本与费用门禁。成功后将追问 session ID 写入 URL；刷新从持久 guided.basis 恢复上下文。活动草稿／待核对操作保留原上下文，不被另一个反馈覆盖。失效或不完整链接仅保留安全的无效标记，不退回普通候选列表而误开别题；深链接自身不触发 POST。
5. 请求内存计时以固定名称记录耗时、次数和失败数，并提供 `Server-Timing` 和随机服务端追踪编号。没有读取或记录作答、问题、来源正文、SQL、绑定值、用户名、资源／操作编号、Cookie、token、动态错误或 stack。clock、header 或日志失败不会改变原业务返回、结算或幂等重放。

## 耗时含义与限制

固定阶段为 `total/auth/source/db_read/db_write/model/model_auth/model_prepare/model_budget/provider_headers/provider_body/settlement/capture/ledger/save/readback/quota`，只输出实际执行的阶段。每个阶段为 inclusive await 等待；父子、并行阶段重叠，不可相加。次数不是 SQL 数、写入行数或真实模型发送数。数据库阶段仅覆盖学习 repository 的 11 个读点和统一 batch，未汇总身份、资料、预算及账本的其它数据库访问。save 包含仓库 commit 和内部确认读取，readback 为路由 session 回读。

provider_headers 含发送适配器及响应头前等待，provider_body 为响应体读取，均不等于模型内部计算或纯网络时延。total 为服务端观测，不含浏览器到 Worker 的链路或客户端渲染；浏览器总时长减 total 只能称未归因开销。Workers 的 performance.now 只随 I/O 推进，零值不能解释为没有 CPU 耗时；D1 SQL 内部 duration 也不同于数据库往返。本实现没有收集 D1 SQL meta。参见 [Workers performance](https://developers.cloudflare.com/workers/runtime-apis/performance/) 和 [D1 return object](https://developers.cloudflare.com/d1/worker-api/return-object/)。

## 定向验证

验证环境：Node v24.19.0、Playwright 1.64.0、Chromium 151.0.7922.173；锁文件 SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6`。命令在 `90-System/workbench` 执行。本地构建仅检查源码，不作生产发布产物复用。最终工作区源码／测试指纹、各组运行边界及原始日志见 [证据索引](learning-continuity-2026-10-18/inputs.json)。

- 耗时、原生执行器、学习服务／仓库与原子费用账本：106/106，exit 0。`node --test --test-timeout=15000 --test-concurrency=1 tests/learning-server-timing.mjs tests/model-execution-learning-deadline.mjs tests/model-execution-native-failures.mjs tests/stage3-learning-service.mjs tests/stage3-learning-repository.mjs tests/stage8-learning-model-ledger.mjs`。
- 恢复摘要专用及客户端最终验证：28/28；真实 SQLite 计数 1/1，三份相同来源历史为一次列表查询和一次元数据链校验、零原件／详情读取。`tests/learning-history-summaries.mjs`、`tests/stage3-learning-client.mjs`；`node --test --test-name-pattern='recovery summaries' tests/learning-list-performance.mjs`。
- 真实 React 恢复摘要：`node tests/browser/learning-history-summary.mjs`，390／1280px，点击前无详情 GET、零变更请求、继续与反馈焦点、不可用记录与横向布局，exit 0。
- 导航：`node tests/browser/mastery-question-navigation.mjs`，320／390／1280px，Enter／Tab、题号聚焦、首个未答、空白输入、刷新和零额外请求，exit 0。
- 持久阶段及原恢复函数：18/18，含最终自动保存保留摘要／更新计数且不新增 history 请求的回归；`node --test tests/learning-progress.mjs tests/learning-background-refresh.mjs`。真实 React 320px 阶段组件 1/1；`node tests/browser/learning-progress.mjs`，旧 complete 与新请求、queued／running／validated／UNKNOWN、未保存提示及零网络。
- 精确追问：helper／路由／现有 URL state 15/15；`node --test tests/learning-followup-context.mjs tests/workbench-state.mjs`。真实 React 新场景 9/9；`node tests/browser/learning-specific-followup.mjs`，两处入口、明确开始与刷新、失效／跨账号／只读引用、无效标记、409／响应丢失／UNKNOWN、活动草稿保护、普通 next 的 psid 恢复。
- 集成服务／客户端／路由／元数据计数／URL 状态：99/99，exit 0。`node --test --test-timeout=15000 --test-concurrency=1 tests/learning-history-summaries.mjs tests/stage3-learning-client.mjs tests/learning-progress.mjs tests/learning-background-refresh.mjs tests/learning-followup-context.mjs tests/workbench-state.mjs tests/stage2-router.mjs tests/learning-list-performance.mjs`。该组合在最终自动保存补丁前；受影响的恢复与阶段文件随后独立 18/18 通过。
- 既有本地真实 D1 usability：4/4，exit 0；`node tests/browser/frontend-learning-usability.mjs`，含取消替换保护、保存与未保存输入、失败刷新、同轮多点及丢失批改响应原操作恢复、390px 布局。
- 既有真实 D1 学习闭环：整文件最终诊断 3/4，通过 quota denial、Alice/Bob 隔离、已提交答案响应丢失不重复保存；剩余归档路径仅因旧精确文字缺模式前缀超时。更新定位后 `node --test --test-name-pattern='uploaded exact source' tests/browser/stage3-learning.mjs` 单项 1/1，完整覆盖批改、刷新、原件、归档恢复及零重复模型发送。未将前一次失败组合称为全文件通过。
- 既有 `node tests/browser/learning-navigation-panels.mjs` 最终完整脚本 exit 0，320／390／1280px、只读历史、409 GET-only、UNKNOWN、隐藏草稿均通过。
- 最终全局类型、格式及本地 Worker build exit 0；全仓 lint 0 error、31 条既有 warning，最后自动保存与测试编辑另经 scoped ESLint／Prettier exit 0。构建命令 `STUDY_ROOT=/tmp/unnc-audit-study CLOUDFLARE_DEPLOY=1 CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false npm run build`，使用空合成资料根。
- 既有全题作答脚本 `node tests/browser/mastery-completion.mjs` 在最终自动保存补丁后重新通过，包含保存确认失败、丢响应、刷新续答、当前反馈与手机布局；恢复摘要浏览器亦最后重跑成功。

## 本地失败与修正

这些是本地诊断，不是 CI 失败。旧浏览器脚本的历史按钮缺少新增动作前缀，已按实际继续／反馈／记录语义更新定位；新摘要脚本另行明确验证动作区别。旧学习 usability helper 使用 PR109 前的上传标题和前台确认链，先后停在标题和确认按钮；旧 stage3 脚本还保留旧隐私说明与缺模式前缀的归档／恢复文案，均只更新准确定位；学习测试改为 React 挂载前通过真实本地鉴权 intake/confirm API 准备资料，再正常选择并校验来源，上传界面另有独立交互覆盖。

计时测试最初缺 CSRF、原生打包器遗漏已有 node builtin、成功模拟共用取消测试极短超时，分别修正 fixture；原有取消／超时门槛保留。早期并行 deadline fixture 未退出，停止后按原边界串行重跑 106 项成功。阶段浏览器 fixture 最初没有 HTML Content-Type，已明确设置。逐题追问测试发现来源拒绝提示被 pending 通用提示遮挡，现优先显示准确来源失败；UNKNOWN 断言跟随持久阶段文案。已有原失败及最终日志随证据归档，不将失败组合运行算为通过。逐题追问第一次 6/8 的原日志在中间重跑时被覆盖；只有对话中的失败摘要及后续独立最终 9/9 原日志，索引明确标注此缺口。

## 第一批 CI 单独处理

PR117 原 regression [run 39092572838](https://github.com/provestx/unnc-year1/actions/runs/39092572838) 的候选及实际 checkout 均为 `466c2c4`：依赖、格式、类型已过，related selector 超过原 100 套上限，任何相关产品测试都未执行。依赖修复 `d9243a5` 为现有 routine-fire 明确 seam 选择直接唤醒／runner／配置三套，保留未映射路径 fallback、100 套限制及失败传播，另修获批课程默认行为对应的旧 SSR 断言。selector／SSR 最终 23/23、配置 D1 独立 1/1。

本地原 44 套组合触及原 300000ms 上限，结果 334 pass、1 旧文案 fail、16 cancelled，不能算通过；旧文案随后独立修正验证。没有增加套数或时间上限。新 CI [regression 39093160005](https://github.com/provestx/unnc-year1/actions/runs/39093160005) 已自然结束：652 项、651 pass／1 fail／0 cancel／0 skip，233134ms，spawnError=null；实际 checkout 从日志核实为 `d9243a56252066b9e9af428bf9069c8b6a2f6213`，不是超时。唯一失败为 `runtime-configuration-1-1.mjs` 的旧准备方式打开五题却只答一题，整轮批改被 PR116 的全题门槛在预占前拒绝 422；修复 `e2de703be0393a9b980ed7905f59d4c2f1cc6a5c` 仅修正测试准备和对应计数，保留服务端检查，已正常 merge 到第二批（没有 cherry-pick 重写依赖）。原 CI 日志 SHA256 为 `8e41508cae5df141829ee7664c2a3076363b52f610404da093aa51b62589cd35`。[format 39093160003](https://github.com/provestx/unnc-year1/actions/runs/39093160003) 已成功，实际 checkout 为 merge `d0eb842364d49fc05c9abe6c6315e34329795b8d`，不是候选 head。相关工作流的完整 Node／浏览器／发布 provenance job 按 feature 条件 skipped，不算完整回归通过；不据本地测试宣称云 CI 通过。完整事实见 [CI 经验记录](../ci-lessons.md)。本批未手动启动完整云回归。

PR118 同步后在其实际产品工作区独立复验配置端到端 1/1（61.2s，零 cancel／skip），含两个账号全五题、部分作答拒批与零预占、同操作重放、100th／101st 及金额上限；恢复／阶段操作 18/18，测试文件 lint／格式 exit 0。没有因仅 fixture／复盘的依赖改动重新执行完整 build／回归；产品源码与 5794fbaf 相同。原 44 源码指纹／30 日志索引保持为本批初次实现快照；同步补充的来源指纹、真实 CI 原始日志与本地最终日志见 [CI 同步索引](learning-continuity-2026-10-18/ci-sync.json)。新 PR117 自动 CI [39093725828](https://github.com/provestx/unnc-year1/actions/runs/39093725828) 已自然成功：actual checkout=e2de703，44套652/652、fail/cancel/skip0、exit0，无超时；格式 [39093725873](https://github.com/provestx/unnc-year1/actions/runs/39093725873) 成功，actual checkout 为 merge e5b99c5。完整回归／浏览器／provenance jobs skipped，不作为完整回归成功。第二批在保留双方历史的同步合并后为 be43a27。

PR118 在 be43a27 的新云 [run39093840046](https://github.com/provestx/unnc-year1/actions/runs/39093840046) 已自然成功：实际checkout=head，42套564/564、fail/cancel/skip0，exit0、无超时，fullNode=false；raw SHA256 `25f6db311d1d9b2ff0b4bae18a71b939afda58b5c19c6560688f014bb07c8067`。格式 [39093840064](https://github.com/provestx/unnc-year1/actions/runs/39093840064) 成功，actual checkout 为 merge `98a6256b1a36f3973cca3a24b960044f48c25146`。旧5794 head的运行最终cancelled，但取消前已记录同一fixture失败和grade422，详见CI经验记录，不按取消掩盖失败。此后只补记CI事实的文档，不改变已验证产品代码；完整仓库Node／浏览器回归、生产smoke及发布仍未执行。

## 未执行与剩余限制

未做完整仓库 Node／浏览器回归、生产 smoke、真实模型或线上性能测量。恢复摘要仍需按不同资料版本进行来源校验，不宣称常量成本；失败重试仍按原协议，未合并保存与批改收费协议。等待阶段来自最近已确认状态，未新增后台进度推送。日期时区、课程筛选和上传持久唤醒来自第一批，此分支不重复改写。历史单样本和本地测试不能支持线上秒数承诺。
