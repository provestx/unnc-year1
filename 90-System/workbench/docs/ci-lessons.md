<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

## 2026-12-29 发布后短时间内三处入口返回的版本不一致

- PR [#528](https://github.com/provestx/unnc-year1/pull/528) 的 [Publish site 52501288190](https://github.com/provestx/unnc-year1/actions/runs/52501288190) 发布候选和实际 checkout 均为 `9123f9621761cac70e520b3ca2414cd14005cd20`。构建、保留资产上传和版本选择调用完成，随后 `verify-study-origins.mjs` 在主站返回 `VersionMismatch`，该运行结论为失败。
- 10:32 UTC 首次匿名复查时，主站与 an.unncstudy.online 返回新版本，unncstudy.online 仍返回旧版 `6db73f81`。已确认核对时入口之间存在版本差异。日志未记录首次失败时主站具体哪一个响应头或版本字段不匹配，不能据此确定缓存层或节点。
- 未重复发布或切换流量。10:33 UTC 再运行 `node scripts/verify-study-origins.mjs` 并把上述提交传给 `verifySiteOrigins`，三个首页与公开版本接口均为 HTTP 200，版本正文和响应头均一致，公开维护状态均为关闭。遇到同类情况，先核对实际 checkout 和这六个匿名响应，再决定是否需要进一步处理。

### 同类回读问题 · PR [#556](https://github.com/provestx/unnc-year1/pull/556)

- [Publish site 53257254033](https://github.com/provestx/unnc-year1/actions/runs/53257254033) 的候选与实际 checkout 均为 `e13824994e16c19b5acb49249721a823c351dba4`。首次执行完成上传、切换与公开入口核对，随后在 `deploy-quick.mjs` 回读活动版本时因标识与候选不一致而停止。日志没有记录当时返回的标识，暂不能确认差异原因。
- 先核对主域原有 302、跳转目标、两个旧入口和全部版本接口，确认公开提交一致。再只读核实 Cloudflare 100% 活动版本和待确认记录均指向 `aa90ad20-f9e5-4d8d-8c65-e80ba203cf1f`，记录的提交也一致。只有三者匹配时，才可沿用同一提交的确认分支。
- 同一运行第二次执行返回原版本标识及首页 200，未重复上传或切换流量。复核活动版本与记录一致，选择状态已收口。历史大文件验收状态保持不变。

## 2026-11-06：上传字节额度调整后的旧测试断言

- PR #354 的 [42258045981](https://github.com/provestx/unnc-year1/actions/runs/42258045981)，候选及实际 checkout `5016cc67767e9b67a865ea3770cf199ef5455a26`：格式、类型、lint 和构建通过；相关 Node 批次 195/196，浏览器阶段未执行。`stage2-intake-lifecycle` 仍要求同日上传字节达到旧上限后拒绝上传，而用户此前已授权暂时取消该总字节上限；主线原测试存在同一旧断言。
- 更新测试以验证旧大文件预约仍计入字节统计、后续上传可用且相同操作幂等；本地上传生命周期、大文件发布及每日用量共 46 项通过，覆盖单文件限制、活动队列上限和每日批改题额。此项只更新测试，不改变生产额度逻辑；新候选的检查结果另行记录，未执行部分不计为通过。

## 2026-11-06：浏览器断言未跟上界面调整

- PR #354 的 [42267811451](https://github.com/provestx/unnc-year1/actions/runs/42267811451)，候选 `4cf2fc4bcaa24cb30e3e3b979c269f3cf4518c54`：类型、构建、所选 Node 测试及多项浏览器检查通过，历史摘要浏览器测试将旧绿色写死，实际主题主色已为蓝色。后续浏览器项目未执行，不能视作通过。
- 按现行主题与报告返回文案更新断言，等待刷新完成后再操作报告按钮；本地历史摘要浏览器测试通过。多账户测试改用仅限临时隔离预览的模拟邮箱与实际认证处理器，覆盖验证码注册、旧会话及跨账号隔离，20 项通过；历史页补足有效旧会话校验，14 项通过。登录挑战 10 项和注册异常恢复 4 项在本地通过，未运行的 CI 尾部不计通过。

## 2026-11-06：练习服务测试与现行操作合同不一致

- PR #354 的 [42258925028](https://github.com/provestx/unnc-year1/actions/runs/42258925028)，候选及实际 checkout `d614228c91265c8da3c0d1f2c61c6a421fe59248`：构建、类型、lint 和前两批 Node 测试（54/54、196/196）通过；第三批 `stage3-learning-service` 为 43/50，浏览器阶段未执行。相同七处失败在未修改主线 `1668a7ff1128d6b5e6ea335e26be8d07081eac5c` 本地复现。
- 失败测试仍假定已提交开课回执在来源变化后不能重放、批改发送时可以编辑、部分作答不能发起批改；当前合同分别为仅回放原回执、进行中拒绝编辑、仅提交非空已保存答案。更新测试验证这些行为，同时保留来源变更后新写入拒绝、取消后不确定发送不可重发、结果与费用结算的断言。本地邻近测试 116/116 通过；补充回执无正文与不新增会话断言后，该文件 51/51 再次通过。不改变生产逻辑，未运行的 CI 尾部不计通过。

## 2026-11-05：扫描切换等待 owner 入口

- [42091869545](https://github.com/provestx/unnc-year1/actions/runs/42091869545)，实际 checkout `3724338577d09e17f839595e077596f62cb0be7a`：构建、备份和 0% 暂存后进入 `scan-cutover-await-owner`；原维护界面没有提交入口，等待结束后任务失败并成功释放租约。公开读回仍为关闭版本 `227e2285-b8f4-44b3-8a39-8c391120c3c8`，围栏状态须在续接时重新核实。
- 候选增加 owner 会话内受控入口，验证完整交接信息、指定版本和返回值；未知结果不重发。续接须确认旧运行失败、旧 100%/0% 版本仍精确匹配、0024 已回读、围栏尚未安装，并持新租约记录旧检查点；同时只读迁移验证会严格识别已安装的四个固定围栏定义，不能把它们视为未知 schema。

## 2026-11-05：0024 迁移检查点停留在执行中

- [42079802529](https://github.com/provestx/unnc-year1/actions/runs/42079802529)，实际 checkout `11650781e47542a64fc46cfb919f873793cd1345`：迁移前备份与产物回读通过；0024 步骤失败且仅输出结果未确认，租约释放成功。生产只读观察为 `migration-0024-starting`、0024 日志和目标表均不存在，不能据此断定事务从未发送。
- Mac 只读观察发现空 `d1_migrations`；浏览器按复现算法排除该表后哈希匹配 0023 回执，尚未直接用仓库函数复核，不能证明其创建来源。候选仅在该表定义精确匹配、为空且余下完整 schema 匹配历史回执时兼容，并在事务中再次检查该表为空；固定清除对象保留。受控续接要求旧迁移任务失败且租约释放、原检查点及关闭版本匹配、0024 日志和目标表均不存在，并保留旧检查点。隔离测试覆盖表非空、定义篡改、事务前变化及续接竞态，真实生产与续接仍需验证。

## 2026-11-05：范围版发布备份导出失败

- [42078012655](https://github.com/provestx/unnc-year1/actions/runs/42078012655)：实际 checkout `5f1dcd3881718724192b387f5765f177cb44086e`；构建和租约获取成功，`Capture D1 recovery backup` 的 Wrangler D1 export 在约 80 秒后以退出码 1 失败。私有输出被原有脚本隐藏，具体服务原因未知。备份产物、范围版候选部署和迁移步骤均未执行；租约释放步骤成功。
- 增加固定白名单错误分类，只输出类别与指定 HTTP 状态，不输出 SQL、令牌或原始命令输出；分类不能替代服务端原因，也不放宽备份或发布守卫。须按新一次实际结果判断，未知或权限拒绝不得盲目重试。

## 2026-11-05：理解功能 PR 的相关检查遇到自动上传测试替身漂移

- [42064584114](https://github.com/provestx/unnc-year1/actions/runs/42064584114)，候选与实际 checkout `8b102dc70f8036c32496c9697bafc259353e9b17`，基线 `311106ac4a83fe72ba9df2679232b285e22cfa01`：格式、安装、类型、lint 和构建通过。宽覆盖 Node 批次中的 `automatic-upload-runner` 为 198/200，SQLite 与 D1 各一项失败；后续 351 个 Node 文件及浏览器步骤未运行，不计为通过。
- 已确认失败于测试替身的 `db` getter，而非租约 SQL：主线的 `runAutomaticUploads` 现在先把数据库对象传给围栏就绪检查；该合成 fixture 已启用并行开关，围栏检查短路，旧 getter 却在参数求值时抛错。将替身改为允许读取对象、但任何 `prepare` 都立即抛错，继续验证不读取数据库、不获取租约；不修改调度、围栏或生产权限行为。本地两项 SQLite/D1 定向验证通过；后续候选检查另行核对。
- [42065871024](https://github.com/provestx/unnc-year1/actions/runs/42065871024)，候选与实际 checkout `e6856e702fcde125a6c912492fcb009da8f49115`，同一基线：上述 200 项 Node 批次全部通过，后续批次 85/88，`background-question-generation` 等待两次题目请求启动超时，`budget-window-performance` 两项读取次数断言分别为 5/4、20/19。累计完成 20 个 Node 文件，341 个文件和浏览器步骤未完成；不能计为通过。本地对三项最小定向运行复现同样失败；上述失败文件和相应预算实现均不在本 PR 相对主线差异内，根因尚待核查，不据此认定产品回归或偶发问题。
- 两项预算性能失败已定位为派发围栏新增一次 `DISPATCH_FENCE_CONFLICT` SQL 核验；测试现明确要求该核验且保留零无用金额汇总、原子校验与重放断言，本地两项通过。这与生产适配器停用站内金额上限是不同机制，未恢复金额限制或修改生产逻辑。后台题目测试原要求一次唤醒启动两个补题并占用共享租约，而主线 `runPendingQuestionBatches` 一次选择一个任务且不向补题传入该租约；仅在合成包打开并行开关也未使原断言通过。测试已调整为当前调度合同，覆盖同一补题重复唤醒、过期后的只读恢复和不重发、扫描与补题各自进展及撤回来源的公平性；本地合成 D1 场景通过。旧补题调用不会放开扫描第二槽的 SQLite/D1 场景也通过；这些定向结果不补算本次 CI 未运行部分。

## 2026-11-04：精细追问候选相关检查失败

- [41859506742](https://github.com/provestx/unnc-year1/actions/runs/41859506742)，候选 `c1e12728`：构建及格式通过，相关 Node 批次 59/61；浏览器批次尚未执行。精细追问提交去掉刷新后，候选题和历史读取也被跳过，`learning-background-refresh` 断言失败；恢复必要后台刷新，不将其当作多余的会话读取。
- [41860049220](https://github.com/provestx/unnc-year1/actions/runs/41860049220)，候选 `e5b12dba`：相关 Node 首批 60/61，前述追问刷新断言已通过；`stage6-preview-startup` 的合成 owner 登录返回 401，本地线上基线 `ae95e5c7` 复现同一失败，根因待查。浏览器批次未执行；不得把其归结于本次前端变更或计作通过。本地切换课程位置恢复用例在候选及线上基线 `ae95e5c7` 均等待相同提示超时，尚未查明根因。未运行的测试不计通过。

## 2026-10-26：正式浏览器验证在页面提交前读取旧练习槽

- [40390348442](https://github.com/provestx/unnc-year1/actions/runs/40390348442)，attempt1，实际main/checkout `6fa6714bbaf5c25ec33625bd1b7c33fd0147fd0c`，validate job121809411592：安装/真实Chromium156 renderer、构建及244个Node文件3417/3417通过，Node无skip/cancel。浏览器按实际命令16文件通过，第17个practice-prompt-once为8/10，后30文件未跑；两处分别读取到旧mastery槽而非drill，以及焦点重查后回忆子链接在click期间detached。诊断artifact12686214438保留真实选择/命令/结果，Node/browser源码及受测构建前后一致；publish整体skip，无生产租约、备份、维护或部署。
- 已核对具体时序：useWorkbenchLocation先同步更新history/current，useWorkbenchPageTransition随后通过startViewTransition回调提交React；旧测试helper在click返回后立刻读值或再次点击，未等待实际页面提交。不能将此窗口称为原答丢失或生产产品修复。最小修正仅在现有测试导航工具中等待实际history.workbenchLocation对应的workbench-page/data-page及practice当前mode的aria-current；取消导航等待旧页面且不补点子链接。四个直接复制该helper的练习文件共同复用该实现，原双槽/确认次数/原答/权限/费用断言全部保留，不改产品、动画、重试或原时间预算。
- 单文件修正首轮完整practice-prompt-once为10/10，pageErrors/externalRequests均0；使用来源3f26e09的未变产品构建、相同锁文件和Chromium156，不能改记为本轮main完整CI成功。共享实现四个直接消费者的最终结果及后续正式main候选分别核对；本轮30个未跑尾部不计通过，失败run不盲目重试，正式发布资格仍须新候选同run成功验证与原构建产物。
- 共享提交310cf3c四文件完整40/40；6925bee修正历史入口取消后，prompt10/10、read-timeout7/7通过，refresh10/11在作答前的clock.pauseAt报Cannot fast-forward to the past，archives因停止策略未跑。原install后使用另一进程的当前Date作为pauseAt目标，目标可能早于已走时的浏览器clock；这不是业务原答断言失败，也没有证据归因为生产回归。仅将这三个直接消费者的同类时钟初始化先固定Date、在同一时刻pause、再恢复可递进Date，保留所有原runFor/防抖期限，不加前跳余量、睡眠或重试。真实Chromium小探针要求850ms时900ms定时器仍未触发、Date精确前进850ms、补50ms后只触发一次；后续完整文件结果单独记录。


## 2026-10-26：正式验证在浏览器系统包下载阶段超时

- [40387067501](https://github.com/provestx/unnc-year1/actions/runs/40387067501)，attempt1，实际main/checkout `019a4e51ddd63a2a02f14eb9e13edfd8dae63aae`，validate job121798052276：依赖、文档/运行时预检、TypeScript/lint/format通过；19:30至19:35的Chromium安装触及原5分钟上限，SIGTERM/ETIMEDOUT。Azure Ubuntu镜像仍在下载fonts及升级已有库，只有9个新字体/Xfont包、8个已有包升级；未进入构建或Node/browser回归，未产生合格原产物，publish整体skip、无生产租约/备份/维护/部署。诊断artifact12681317933不是可发布build。
- 最小修正保留5分钟安装、Node30分钟、browser每文件180秒及job总预算：下载锁定完整Chromium（不下载未使用headless shell），以真实launch/newPage/renderer/close验证当前runner运行库，缺库/错误立即失败；成功后才写新Chromium记录，失败先清除旧记录。全部244Node/47browser正式检查继续执行，不用安装探针代替功能验证，也不放宽main/job/artifact资格。
- 本地真实锁定Chromium156 renderer通过，缺失binary负例失败且无旧成功记录；相关资格/验证12项通过，包含runtime失败不能build/seal。独立复核未发现资格绕过，并修正tar作为executable的负例断言。runner字体与本地截图不视为像素等价，仍以正式完整浏览器检查验证布局。

## 2026-10-26：现行浏览器合同收尾与原验证证据复用

- 原39文件尾部诊断的20个失败文件均完成现行合同修正及各自完整文件验证，无仓库skip/only/force或时间预算放宽。最后workspace候选5bbc215完整4/4（20.3秒、0skip/cancel）、lifecycle候选a49dadb完整5/5（74.2秒、0skip/cancel）；focus 23eb678完整5/5、draft 23eb678完整3/3、review d80c895完整2/2、joint 9db3c8e完整2/2。其他已记录文件按相同受测内容/锁文件/Chromium156复用命名原证据，不将跨SHA定向结果相加冒称单轮全站通过。
- 共享根因是合成host缺个人表示协商/一致scope，runtime与module前台处理选项不一致，以及旧内联保存/队列/资料卡/缓存合同。两直接受影响Node文件actual concurrency2为31/31；产品app/cloud/lib、正式发布workflow、package与锁文件相对原3f26e09未改，生产路径原3416/3416及既有定向审查证据保留。当前静态检查的完整format/TypeScript成功，修改JS另行no-undef检查成功。
- 当前生命周期可用性实际403码为SOURCE_UNAVAILABLE（private-source先拒绝），不是后置null fallback的UPLOAD_REQUIRED；严格error envelope且无题目正文。客户端取消不当作403证明，必要时通过同owner/同material的独立只读GET证明拒绝。原一次120秒观察挂起在单项诊断未复现，原因仍未知，不称已定位资源或race根因；未加重试。
- 恢复期间未知/未完整核对回收站会安全禁用整批恢复，测试保留拒绝和knownrow，再撤销该测试故障注入并要求真实完整200读回才启用。缓存只允许精确本人grant的已知元数据/分页偏好，可选任务shell出现时与实际同账号服务器响应剔除敏感字段后的内容严格匹配；不强制最佳努力缓存存在。原件回退须真实200/private-no-store/精确PDF字节，原UNKNOWN删除保护仍保留。浏览器内置PDF资源继续阻断，未把原件HTTP传输称为内置viewer渲染验收。
- 最终发布资格仍仅由精确当前main的publish-site同run当前attempt成功validate_build、唯一artifact和manifest签发。PR诊断/合并tree相等/本地定向均不替代该资格；复用相同源码有效证据收口PR时，取消的重复诊断明确记cancelled而非success，正式244 Node/47 browser选择和发布前全部门槛保留。不使用退役unvalidated入口、不重跑生产0013。

## 2026-10-26：第二轮集成的真实终态与共享浏览器夹具根因

- [40364049936](https://github.com/provestx/unnc-year1/actions/runs/40364049936)，实际checkout `3f26e09ca347a00f7e36185f577f6fb2b987558a`，feature job121716814135：244个Node文件、13批3416/3416，0skip/cancel；浏览器前8文件成功，第9个native-course-navigation四项失败，后38文件未执行。Chromium安装17:28:37至17:39:18成功，浏览器17:39:18至17:44:12失败；不归因为容量或安装失败。
- 原39文件有界尾部诊断按根因收敛，不按失败删选择。独立preview缺主app既有`personal-v1`协商，API200返回旧兼容字段后被当前strict DTO拒绝；仅在测试host镜像同一路径的表示协商，响应、身份scope和产品不变。question-regeneration同步现行history card/继续答题与个人descriptor GET，保留UNKNOWN只读、同操作重试、错owner/material/intent拒绝和旧原件撤销边界。
- 当前页面定位/合同同步：task-details读取现有today任务button和课程名称，同时API断言原MATH标识、权限/来源/原正文、401清空、Bob隔离；recall-completion依现行静态状态marker验证无动画及aria-live/atomic，保留整套自动保存/报告/重放/迟到读取/只读轮询。practice-read-timeout在真实不同轮替换上核对再次确认，保留safe mounted navigation草稿和相同内容提示抑制；归档仍保留原件、隔离、费用及UNKNOWN边界。
- 已完成兼容修正保存于4a825bf和b6acbeb；本地完整结果分别native4/4、navigation12/12、practice-delete9/9、question-regeneration13/13、intake16/16、task-details15/15、read-timeout7/7、tasks-and-archives12/12，以及recall-completion整文件通过。每项原日志与后续组合CI分开，不把多轮定向相加称为全套通过。需洁净源码的用例在b6acbeb独立干净worktree执行，不删除clean-source门禁；产品build按来源3f明示复用，动态harness按冻结源码构建，不冒称b6重新打包。
- b6现行选择器以PR186为目标基线仍选244Node/47browser，reason=`shared-or-critical-infrastructure:90-System/workbench/scripts/browser-regression.mjs`。保留其宽覆盖，不为旧失败自创豁免；必要现行文件收尾后再执行最终候选完整检查。期间选定执行环境短暂不可用，一次只读Git返回No usable execution environment，恢复后已实际读取b6 HEAD及clean status，不把不可用尝试记作测试结果。

## 2026-10-26：集成候选浏览器尾部有界诊断与现行导航合同

- 候选/实际源码 `3f26e09ca347a00f7e36185f577f6fb2b987558a`，重新构建同源码后，用锁定 Chromium156、顺序并发1和每文件180秒预算，仅诊断此前未执行的39个浏览器文件；39均执行，19通过/20失败，其中material-lifecycle达到预算。失败后继续仅为查清未跑尾部，不能记作CI通过。对应正式CI为[40364049936](https://github.com/provestx/unnc-year1/actions/runs/40364049936)，终态单独核对。
- 本批仅修三个已核对现行行为的测试合同，产品代码不变：native-course-navigation合成带scope的GET回复补当前principal的owner/grant，删除安全metadata绑定实际materialVersionId，去掉strict个人资料DTO中旧共享字段，保持unknown impact拒绝、精确删除/恢复和原件保留；资料卡实际仅额外读取一次生命周期安全信息，精确断言不重新读取列表、原件或写入，7个现有动作逐项核对。弹窗断言移到先处理弹窗之后，防止断言抛出留下未关闭对话框并遮住原始错误。
- navigation明确选择主要导航的全局练习历史，避免误点课程内同名动作；practice-delete同步现有返回按钮、定位明确回忆练习子链接和完整保留警告。原草稿/原答、筛选分页、Back/Forward、相同操作重试、迟到回调、撤销和恢复断言保留；不skip、不force、不改产品路由或保护逻辑。
- 本地同3f产品构建最终完整结果：native-course-navigation 4/4（23.7秒、0skip/cancel）；navigation 12/12（pageErrors0）；practice-delete 9/9（pageErrors0/syncRequests0）。较早并行本地运行曾在关闭浏览器时失败；navigation一轮还出现background route.fetch非JSON异常遮住原异常，临时逐阶段探针与随后未带探针的实际文件均12/12，不能把一次未复现异常认定为产品、端口或资源根因。诊断副本不提交。
- 其余17个失败文件尚未修复/通过；已看到旧手动保存面板、旧导航目标、scope/DTO与草稿编辑等待等不同合同，未逐项确定原因，不把源码未改当作已证实基线失败。保留失败与180秒终止，不扩大产品功能来迁就历史断言，合并和生产发布仍等待必要现行检查通过。

## 2026-10-26：集成全量Node通过，账号测试等待旧今日页banner

- 集成候选/实际checkout b784546的CI40356229465：安装、类型、lint、构建成功；244个Node文件3416/3416、0skip/cancel。浏览器前7文件成功，第8个multiuser-accounts等待“当前账号：”20秒超时，后39个未运行，未合并/发布。
- 源码核对显示原079基线今日页同样不显示该banner，不归因为新增产品逻辑。只以现存.account-topbar .account-name精确alice_demo文本及title确认UI身份；原ownCourse服务端身份/owner/capabilities与全文件隔离、权限、会话撤销、注册、私密阅读断言不动。本地Chromium156完整20/20、pageErrors0。
- B784精确源码另已新构建并跑完workbench21/21（375/1280px，pageErrors/externalRequests/syncRequests均0），证明旧PDF真实tap及原未运行尾部闭合；不把此本地构建替代main发布的同run原产物。当前兼容只改测试与本记录，产品代码不变；旧CI及后续新候选结果分开记录。

## 2026-10-26：集成精简文案后同步监控流程的现行证据合同

- UI候选dc52221的本地review-monitor-flow在第261行等待退役“检测覆盖”超时；该harness还缺现行evidence/evidenceLimited/sourceExcluded字段。只同步合成DTO和用户实际可见行为：旧graded与新awaiting-grade原答并存、当前题目/记录数、准确报告answerId、资料跳转、缺漏/待确认筛选；不恢复已删除文案，不skip。
- 保留320/390/1280无横向溢出、个性化复测选项展示零请求、丢响应后相同payload重试且只安排新answerId、独立复测精确source/mode、零grade/model调用。修后完整三宽度通过，未改产品数据或权限。
- 为后续必要集成验证保留原偶发D1证据，复用独立诊断7f055c6的两测试观察器（原5d9/候选079定向CI40350478012各40/40、catalog/锁文件/patch摘要一致）。仅显式TEST_D1_DIAGNOSTICS=1或GitHub Actions的Node test child启用；记录安全原始错误/拒绝/阶段后原样throw，不记录SQL值/令牌、不重试、不降低原exact20与并发。临时诊断workflow不带入本PR。
- 旧全套红灯及未运行尾部不改记通过；最终整合候选与后续main发布仍需实际门槛结果，不以定向证据绕过发布资格或重放0013。

## 2026-10-26：课程历史正式通过后，导航 helper 状态竞态与未复现认证 503

- PR185候选/checkout `fbd72cfb340551cf3152de68208f9b2e888ddc9e` 的 [40340330785](https://github.com/provestx/unnc-year1/actions/runs/40340330785) Node3405/3405；目录10/10、管理8/8、课程历史14项PASS；监控14/15，仅1280px首页导航到“掌握情况”真实click遇outside viewport，后42浏览器未执行。产品UI/依赖未变，无force/skip。
- 原1280有界3次均通过，没有无限加压；正常链接唯一且x53/y311。受控test-only子菜单延迟确认旧helper逻辑缺陷：submenu尚未挂载时isVisible=false，但desktop仍expanded；旧helper误点trigger将侧栏折叠，目标x=-163/offcanvas。受控演示不是原CI直接复现，原CI未记录当时sidebar state。最小同步只按侧栏实际expanded/collapsed或mobile open/closed决定展开，目标限定同sidebar，继续真实click等待挂载；产品、权限断言及超时预算不变。修后锁定Chrome156完整15/15，0skip/0cancel，53.98s，格式/lint通过。
- PR186候选/checkout `2261ab9a333544b7486b485409b1399e486cc583` 的 [40340341071](https://github.com/provestx/unnc-year1/actions/runs/40340341071) 第8批失败：已尝试160个Node文件1918pass/1fail，余84个Node及全部46浏览器未跑。runtime-configuration-1-1内answerOne helper的/learning/open认证读取返回UNAVAILABLE503，仅auth2/failures.auth1，无source/save/model阶段。该test、fixture和cloud/lib对前一通过45a551e无差异；本地完整7/7，0skip/0cancel，51.3s，未复现。Miniflare已cf:false且拒绝外发；认证层归一化了原始cause，不能猜成cf、RPC、资源、日期、费用或本次新增回归，不据此改产品或加入盲目重试。
- 两轮format/安装/类型/lint/实际构建成功但宽验证仍失败，不签发发布资格；原记录与后续新候选证据分开，不把旧运行改记为新SHA通过。

## 2026-10-26：目录修正验证通过后，课程历史独立元数据请求暴露等待遗漏

- PR185候选/实际checkout `1401faa6753f8ccaa78f55b9ea65f3679298ebe6` 的 [40332940580](https://github.com/provestx/unnc-year1/actions/runs/40332940580) 与PR186候选/实际checkout `45a551ebb94be9990d516c57ee5409a1b289779b` 的 [40332958168](https://github.com/provestx/unnc-year1/actions/runs/40332958168) 均已失败终态。安装、TypeScript、lint、构建和独立format成功；完整Node分别3405/3405、3416/3416，0skip/0cancel。前次费用观测UNAVAILABLE503本轮未复现，原底层原因仍未定；不能称为已修复数据库问题。
- 目录fixture在两轮正式浏览器CI均10/10，管理控件均8/8。PR185课程历史前5项通过，第6项断言期待“1轮练习”却读取到卡片“读取中…”；课程列表/记录与课程meta独立加载，原records等待只保证列表已完成。只在原回收站计数断言前等待同卡片实际计数出现，保留原计数、原答、owner、只读403和迟到响应断言。本地锁定Chrome156完整文件14/14，pageErrors0。
- PR186课程历史完整14项PASS后，在course-monitor-ui出现1pass/14fail；移动抽屉detached及掌握情况内“内层导数及其乘法步骤”等可见等待超时，后42个浏览器文件未执行。该合成harness及其产品UI/依赖对5d9未改，需区分fixture合同与产品原因，不能归因为PDF。只核对此实际失败文件，不扩成全部历史UI清理。
- course-monitor-ui临时诊断抓到精确PrivateReadScopeError：合成v2 GET回复缺X-Workbench-Read-Owner/Grant，客户端实际请求带X-Workbench-Read-Scope:1并验证读取身份；monitor payload本身通过现行strict schema。只在harness回复带scope的GET时补当前synthetic principal的owner和编码grant，不改产品身份校验。补头后11/15，剩4项是旧全页aria-current唯一性与1024强制单列断言；唯一性限定主要导航并明确掌握情况，布局按原基线已有auto-fit/min360 CSS在1024/1440断言双列及每卡至少360，320/390/768仍单列，原无溢出与证据/隔离断言保留。最终完整文件15/15，0skip/0cancel；格式/lint通过，未改产品。
- PDF关闭缺陷已获用户明确安排与后续UI一起修，本流程PR不混入产品UI。失败验证仍不取得生产资格；无main合并、部署或0013重演。

## 2026-10-26：最终候选宽覆盖终态与目录 fixture 悬空引用

- PR185候选及实际checkout `c418cd492ebacfeb33f1cd5e685d28672d01b630` 的 [40322276495](https://github.com/provestx/unnc-year1/actions/runs/40322276495) 已失败终态：安装/类型/lint/实际构建成功；242个Node文件3405/3405通过，0skip/0cancel。浏览器按文件执行，首文件admin-body-directory为0/10，余45文件未执行，不能记作PDF失败或完整浏览器已运行。独立format成功。
- 精确原因是目录fixture已定义nextOriginal，初始化resources却仍引用不存在的clean。原始5d9文件存在同样悬空引用，非本次产品回归；只同步为nextOriginal，保留所有用户/权限变化、迟到响应拒绝、正文0读取、分页绑定、CSRF及审计断言。锁定Chrome156配原34构建CSS完整该文件10/10，未改产品CSS或跳过测试。
- PR186候选及实际checkout `7bc6ce0356458374bfa873acaf0468246510234f` 的 [40322273088](https://github.com/provestx/unnc-year1/actions/runs/40322273088) 也已失败终态：安装/类型/lint/构建成功；已尝试前220个Node文件3058pass/1fail，0skip/0cancel，余24个Node文件及全部46浏览器未执行。唯一失败为stage7-learning-usage-observation第二项grade收到UNAVAILABLE503；日志在最初DB读写/保存阶段失败，尚未进入source/model，同文件在PR185通过，本地整文件2/2及额外3次独立单项均通过；185与186的该测试、stage2/3 fixture及learning/access实现相同，失败时间不在午夜。不能据此认定费用结算或资源根因，费用/UNKNOWN/单次发送/重放断言不放宽。
- 两个失败候选均不具备发布资格，未合并或部署；375px PDF真实tap边界保持原失败记录，产品修复授权尚待确认。

## 2026-10-26：有限迁移旧测试合同并补全本地 SQL 只读适配器

- PR185候选/checkout `c7f5280aaa4c47c5abd82e6c6892d18a892dad96` 的 [40314843077](https://github.com/provestx/unnc-year1/actions/runs/40314843077) 前8批通过，第9批346项344pass/2fail，阻塞在旧claimed-clean场景；PR186候选/checkout `7102c511cad2c3f57bcd8bea489d956494f52cd1` 的 [40314843406](https://github.com/provestx/unnc-year1/actions/runs/40314843406) 前9批通过，第10批380项365pass/15fail，涉及claimed-clean、旧共享来源与共享撤回场景，后续Node及浏览器未执行。格式均成功。旧5d9已复现这些合同差异，不归因为新发布身份守卫。
- 此次只维护明确的当前合同：不再期待退役clean生成hook；验证原件不能被orphan claim抢走、真实取消竞态仍整批回滚；个人版本独立撤回/恢复、原件HTTP读权限、历史操作重放与contributor历史不披露仍覆盖。stage3用实际private pages/完成回执撤销覆盖原四种同批回滚，保留0持久化/0模型发送；stage6保留维护epoch/UNKNOWN/幂等；stage7保留45份8000字答案及丢回执重放。未改业务或权限边界。
- strict D1零外发失败确认是Miniflare默认Request.cf元数据刷新触发TLS守卫：测试显式cf:false，严格输出拒绝/重试/缓存/加载继续执行，externalAttempts、externalCompleted和workerEgress均0。SQL comparison CLI实际错误是本地只读prepare漏bind接口（非推测环境缺依赖）；补参数绑定，固定恢复目标、私密文件、FK和全量保全校验不变，带引号表名/NULL/BLOB/重复行测试通过。
- 本地各最终范围独立完成：材料offline/lifecycle两文件43/43，stage3 10/10、stage6维护5/5、stage7容量2/2、flow确认2/2、strict输出1/1、SQL CLI1/1。首次组合失败及修后结果分别保留，不把不同运行相加冒称全站通过。四项自身82及既有备份37有效证据不无变化重跑。
- 对原本地单次protected PORT_FAILURE有界重现仍未复现：目标本地10次通过；仅临时诊断分支6f5b0f3的[40317710209](https://github.com/provestx/unnc-year1/actions/runs/40317710209)备份两文件37/37，artifact12646884179。诊断只观察cause/相位、仍拒绝PORT_FAILURE；不进入两PR。备份库/锁文件/目标测试对5d9相同，未发现本次可重复回归，但旧catch丢弃cause，不能据未复现认定端口资源根因。普通code实际备份走Time Travel与D1 export，不直接调用该protected coordinator；必要宽覆盖门禁仍保留。
- workbench测试helper有限修复后真实完整运行17项通过，第18项关闭PDF真实tap失败，尾3项未运行。锁定Chrome156.0.8078.4的新375px native context、无clock且动画结束仍复现；唯一44px按钮在492px layout/偏移visualViewport下被错误命中，已排除151版本差异、未结束动画、背景重名按钮和冻结时钟。具体产品布局/坐标根因仍未定，不force、不改tap断言、不在此流程任务改产品UI。后续候选CI需如实记录此边界。
- 新候选仍必须读取实际CI终态，验证失败使validate_build失败且publish整体skip，不取得lease、不执行生产备份/维护/部署；续接不放宽原验证与当前main资格。本轮不重放生产0013、不使用付费AI，不提前进入后续产品UI任务。


## 2026-10-26：发布差异宽覆盖暴露已存在的个人资料测试合同漂移

- [PR185 run40309791141/job121527808123](https://github.com/provestx/unnc-year1/actions/runs/40309791141/job/121527808123)，候选与 checkout 为 `f6c03db78361a28f3befd60b3b67b2e7bcded09a`。安装、类型、lint、构建成功；首20个Node文件207项196pass/11fail，后续Node与浏览器未执行。独立格式成功，不代表产品回归通过。
- 原始 `5d9cd02` 隔离 worktree 复现同11项失败。仅维护确定的小fixture合同：0013独立精确runner清单、实际认证时钟、个人版本与格式协商、availability字段、retained读确认boolean及列表metadata形状，原权限/原子回滚/配额/UNKNOWN/原稿断言保留。修后同首20文件207/207，相关展示测试当前/旧产品各42/42，queue当前/旧产品各9/9；个人资料与joint runtime等相关文件也定向通过。没有改产品权限或按失败裁选择器。
- 本地诊断枚举244个Node文件并分批保留实际结果；失败后继续仅用于定位尾部，不称完整回归成功。尚有28个失败记录未在本批解决：Stage2 offline/Stage4旧共享业务5项、Stage3旧共享来源10项；Stage6/7四文件11项（在旧基线复现四类代表性错误，未逐项重跑11项）；SQL comparison CLI1项在当前/旧基线同失败，具体环境根因未定；protected backup proof1项批次PORT_FAILURE，当前/旧基线单例各通过，原批次失败原因仍未知，不能抹除。需要重写历史共享业务场景的试改已撤回，未混入发布改造。
- 浏览器原始5d9测试/fixture复用同产品源码的34e6cdb prepared build复现公开首页不含登录form；仅显式/auth/login并同步现行v2缓存键。workbench随后16项通过，第17项旧移动导航helper在drawer成功关闭后继续点已卸载链接而超时，后4项未运行。另8个同类fresh-login初始化仅静态检查，未记为浏览器全文件通过。实际PDF1/1与焦点8/8证据另列，不冒称全46浏览器覆盖。
- 本批仅合并已确认兼容修复一次提交；上述宽覆盖残余作为draft阻塞保留，不改产品来迎合旧场景、不缩时限、不跳测试、不重跑旧候选冒充新候选证据。生产部署、0013重放和真实付费AI均未执行。


## 2026-10-26：PR head 构建与 GitHub 默认事件 SHA

- [PR185 run40308962210/job121525025909](https://github.com/provestx/unnc-year1/actions/runs/40308962210/job/121525025909) 候选与 checkout 日志均为 `429be534db05c13f66f0d33b6c71ca45185a8793`；安装、类型、选择与 lint 已通过，构建被 `GITHUB_SHA 与实际 checkout HEAD 不一致` 守卫拒绝，Node/browser 尚未运行，不计回归通过。
- 原实现只在 step env 映射 `GITHUB_SHA=head`；GitHub 的默认 GITHUB_* 事件变量不能依靠该映射替换。PR event SHA 是 merge，当前 workflow 明确 checkout head。修复在 shell 启动构建子进程时传入已由 selection 核验的 `RELATED_HEAD_SHA`，保留 builder 对真实 checkout 的一致性检查，不修改发布准入或原事件记录。
- 最小检查：两个 PR workflow 保持统一 head，构建子进程显式收到同一 head，selection 仍记录 base/head。旧失败不 rerun，新候选单独验证；本地精确候选 worktree 构建与对应测试作为补充证据。


## 2026-10-26：发布验证入口的 runner context 放在 job env 导致零 job 拒绝

- 候选 `429be534db05c13f66f0d33b6c71ca45185a8793` 推送后，[publish run40308870964](https://github.com/provestx/unnc-year1/actions/runs/40308870964) 与 [diagnostic run40308869650](https://github.com/provestx/unnc-year1/actions/runs/40308869650) 均因 workflow 文件问题在 job 创建前失败；没有实际 checkout、测试通过或生产动作。普通 PR format/feature checks 是另外两个运行，不混为发布成功。
- 已确认根因：共享验证的 `STUDY_ROOT` 在 `jobs.<id>.env` 引用 `runner.temp`，该位置不允许 runner context；本地 actionlint 及 GitHub context availability 文档均确认。将它移到执行验证的 step env，继续使用同一独立临时目录，没有改变资格、覆盖或维护策略。
- 最小验证：完整 workflow 语法校验、共享入口 wiring 测试增加 job env 禁用 runner/step env 解析断言，错误 SHA、当前 attempt、产物与 provenance 拒绝测试维持。旧失败 run 不 rerun、不计通过，新候选 CI 单独读回。


## 2026-10-22：PR162 正式 main 验证的 PDF 夹具仍等待旧后台处理

- Run [39732748507](https://github.com/provestx/unnc-year1/actions/runs/39732748507)，job `119671312058`；候选及实际 checkout 均为 `9f4ea97dc1b2ba0af19dde674f527d7cf255ceb6`。发布文档预检、运行时预检215/215、定向Node192/192、类型、lint、格式及构建通过。`production-smoke-pdf.mjs` 的唯一用例失败，`frontend-focus-usability.mjs` 未启动；未生成可发布产物，未触发部署，不计为验证通过。
- 确认的契约差异：测试调用旧 `prepareSmokeSource`，上传不含自动处理同意且之后只GET状态；当前生产装配启用 `requestDrivenIntake`，手动上传保持 staged，必须由已认证账号POST `/intake/draft` 解析，再以服务端返回的模型操作ID请求生成。隔离Worker日志确认上传200、随后30次状态200，无前台draft请求；与既有 `release-smoke-maintenance` 及 `stage8-production-assembly` 断言一致。
- 最小修复仅在该浏览器测试中补齐真实前台两次draft请求，校验初始receipt为空及解析后的queued状态，使用返回的operationId与revision。保留原PDF哈希/字节/页数、本人来源、初始题、重放同一题集、一次模型调用和普通账号维护拒绝断言；生产helper、代码、工作流、时限及发布守卫不改。
- 本地Linux/Node24.19.0按锁文件重新安装813包，从该main产品源码重新构建，应用测试修正后PDF完整用例1/1、完整Chromium焦点检查8/8、测试文件Prettier及diff检查通过。首次修正还发现上传幂等重放可能返回原staged响应，因此先读当前状态再提交前台操作；最终原重放断言及数据库一次模型调用断言均通过。未执行全站回归、真实账号、付费AI或生产写入。旧失败run不重跑，原main其他通过项不记作新候选实测；正式发布仍需新main精确验证成功并复用其原构建，未使用unvalidated例外。
- 修复PR165首轮候选/实际checkout `cb4bb67c0d397b8415725329e7b93e2e82637407` 的[相关检查39734035260](https://github.com/provestx/unnc-year1/actions/runs/39734035260)，job `119675451206`，39项35通过/4失败；格式与类型通过。三项历史footer测试从当前产品读取页面，与固定历史blob守卫冲突；另一项将浏览器集合长度写死44，而当前明确集合为46。只修正测试：从实际历史候选 `e6b91edc4b624686df9a42a38342468e4f829731` 读取受审文件（两blob与原守卫完全一致），并逐项比较完整明确browser列表。未更改选择器实现、blob守卫或fallback；本地两文件39/39通过，包含额外产品修改、依赖及隐藏重命名的拒绝负例。新候选CI另行读回，不重跑旧失败。


## 2026-10-21：退役与历史界面整合的完整回归暴露基线失败

- 规则PR159合并main后的[run39570571414 / promotion job119123401490](https://github.com/provestx/unnc-year1/actions/runs/39570571414/job/119123401490)：候选及实际checkout `4bde7633f094a3618e9be27d6a1c34fc19ca53b6`，来源门禁报 `Main must be the merge of the final integration pull request`。该push是规则PR159合并，未满足固定integration发布来源；Node/browser/regression/feature_checks全部跳过。这是来源核验拒绝，不是产品断言失败或产品回归通过。未rerun旧run，未改promotion来源门禁/白名单；PR160实际测试证据见下，与该main门禁分开。
- [PR160 完整回归 run 39571225091 / browser job119125615201](https://github.com/provestx/unnc-year1/actions/runs/39571225091/job/119125615201)：候选 `088162daa5291ba871679096ba485536b5308ddb`，实际 checkout 为 PR merge `d14ba13e85092a5e9d4bf6dedc4b9de87cad4981`；两者 tree 均为 `11a290cefd592be15456d3ccbfb1b575822b4a07`。安装、版本文档预检、Worker 构建和保留包装准备通过；浏览器第一文件 `workbench.mjs:543` 的“取消导航后仍在 practice”断言失败，其余43文件未启动，不能称44项通过。格式 run39571225307 成功。
- 最后产品候选 `eca81746276d856421c4053fc51d08f0301f2326` 的[run39573381972](https://github.com/provestx/unnc-year1/actions/runs/39573381972)已终态failure：browser job119133337633同一`:543`失败，后43文件未运行；node job119133337183在09:30:19 UTC取消，job日志覆盖09:00:04至09:30:20，与既有30分钟job上限吻合，不能称完整Node通过。该job的文档预检5/5及release runtime preflight215/215通过，随后完整Node输出选择集合后无最终计数；TypeScript/lint/format步骤跳过。实际checkout `547cd6ca46d317932c0c922475878df489b1f85d`与ECA tree均为`6a5cb46b9750d91fcb1fabde34caabdfce51d4fe`。独立格式run39573381991成功。
- CI用时复盘：088162d推送触发39571225091，Node日志15分16秒/browser2分01秒；98c3da9的CI记录及一处退役文案断言推送触发39573073850，Node2分44秒/browser1分59秒，两job最终cancelled；ECA仅CI记录推送又触发39573381972，Node30分16秒/browser1分31秒。上述六个job日志跨度合计约54分钟，不是账单计费值，未含格式等其他job。前两轮Node已被后续SHA取代而取消；最后一轮在读取终态前已自行结束，没有冒称人工及时取消。后两次小提交不应触发产品全套，已知gate挂起后继续耗尽预算也未及时止损。用户再次要求节省后，不再推送仅文档收尾提交、不重跑；当前三轮没有仍运行job，未取消最新有效验证或他人运行。
- 已在独立、未修改的 main `4bde7633f094a3618e9be27d6a1c34fc19ca53b6`（云端临时 worktree，独立构建、同一锁文件依赖）复现 `workbench.mjs:543` 同一失败。现行 `app/page.tsx` 对 courses/practice/processing/report 之间保留编辑器的导航不阻拦，该逻辑在 main 和整合树相同；不为旧断言改变产品导航。`multiuser-accounts.mjs` 首项仍等 `.account-today`，同样在两树超时；当前 main 组件使用 `.today-workspace`，真实页面已登录、无 pageerror。两项留为基线测试契约漂移，不删除断言或计为通过。
- 完整本地 Node 在 `088162daa5291ba871679096ba485536b5308ddb` 的产品组合运行226文件、3225项：3212 pass / 13 fail / 0 cancelled / 0 skipped，914827ms。1个挂起文件运行217948ms后人工终止；其余12个失败均已在独立、未修改 main `4bde7633f094a3618e9be27d6a1c34fc19ca53b6` 逐项复现。83项子集及基线复现不与完整轮相加。`98c3da9`、`eca8174` 仅追加CI记录/退役文案测试预期，运行时代码及锁文件相同。
- **更正 Bob 路由归因**：此前把 `stage2-joint-runtime.mjs:167` 循环断言的200归到了 clean-page，这是归因错误。精确 `eca8174` 产品源码和main的逐路由探针一致：Bob本人普通账号、eligibility=false；clean-page为403/UPLOAD_REQUIRED；initial-questions才是200，正文严格为4字节`null`，没有题目或页面内容。`cloud/materials/service.ts:497-506`始终检查clean-page资格；`cloud/stage2-modules.ts:558-573`的旧fixture默认materialLifecycle=false，返回缺失snapshot的null。生产装配`cloud/production-assembly.ts:161,206,461`启用true；同一真实本地D1 fixture补齐既有0009/0010 schema并启用该标志后，两个路由都403/UPLOAD_REQUIRED。该适配层/生产装配相对main无差异，现有证据支持fixture与旧状态码契约差异，不支持认定本组合引入授权泄漏；没有生产读写或放宽守卫。

| 完整轮失败组 | 项数 | 聚焦归因与证据 | 定位时的最小修正（后续本地结果见下） |
| --- | ---: | --- | --- |
| access-read-cancellation挂起文件 | 1 | `identity.ts:148-152`自714ac979起将display profile并入authority查询；无gate探针实际revalidate 4次读取、transactionChecks 5次、0写入。旧测试仍在`:134/151`等待第5/6次gate，前4个取消检查已确认，挂起后的断言不能计通过。main20秒复验同样4 pass/1 cancelled；完整轮该文件人工终止。 | 按实际SQL阶段注入gate，保留逐阶段取消/无后续IO断言与有界等待；不能通过缩短产品超时掩盖挂起。 |
| phase15 native打包 | 1 | `tests/phase15-production-deepseek-native.mjs:62`使用esbuild browser bundle，未将传递依赖`node:async_hooks`标为external，Worker未启动即失败。仅在临时副本添加该external，真实本地workerd同一发送/302/307不跟随断言1/1通过。 | 修复测试打包配置，保留nodejs_compat及重定向断言。 |
| phase15 learning错误码 | 1 | `model-execution.ts:932-934,1001-1022`对已结算不安全输出即时保留UNSAFE_OUTPUT；`:608-616`重放unknown仍UNAVAILABLE且不重发。旧测试统一期待UNAVAILABLE。临时副本只将learning envelope/inner-json的首个拒绝预期区分为UNSAFE_OUTPUT，保留重放UNAVAILABLE、仅一次发送、金额2016、usage/ledger/日志无私密内容的全部断言，定向1/1通过（含3种响应）。 | 适配首回/重放的准确错误码，不改产品错误过滤或不确定发送语义。 |
| release-smoke background | 1 | `tests/release-smoke-maintenance.mjs:466`要求waitUntil数组非空；configured production已启用requestDrivenIntake，`stage2-runtime.ts:338-346`走持久alarm唤醒，明确不走旧waitUntil分支。 | 受限smoke通过当前认证前台draft请求推进；另保留scheduler拒绝和普通账号503，不为旧waitUntil预期恢复后台执行或打开维护。 |
| Bob initial-questions状态码 | 1 | 逐路由及生产标志对照见上；403拒绝页/200-null无正文与200返回题目必须区分。 | 让旧shared fixture明确选择其合同；需要证明生产拒绝时启用生命周期标志，保留Bob无资格、无正文断言。 |
| stage6 intake容量 | 6 | `tests/stage6-intake-atomic.mjs:131`服务时钟固定2026-10-13，而`repo.usage`断言省略now、在`repository.ts:1321`用当前时间，合法过期投影得0/1。临时副本仅给这些usage断言同一固定时钟，原6项容量/并发/回执断言6/6通过；探针固定时钟active=20、默认时钟active=0，真实resume仍INVALID_INPUT/413。 | 统一fixture查询时钟，保留二十项容量及原子拒绝断言；不改容量守卫或生产日期。 |
| stage8 assembly旧调度 | 2 | `tests/stage8-production-assembly.mjs:990-996`期待旧scheduled-outbox将staged推进awaiting_confirmation；configured生产`production-assembly.ts:421,428`明确requestDrivenIntake=true，`stage2-runtime.ts:409,421`旧process/reconcile为no-op。main的SQLite/D1均复现staged。 | 明确手动上传没有自动执行同意：旧调度及分钟调度均不推进，由本人前台parse保留原解析/幂等断言；不恢复历史扫描，也不混入P1队列修复。 |

- 定位阶段的聚焦探针全部在`/tmp/unnc-integration-evidence/`与临时脚本运行，当时产品源码、仓库测试和安全守卫未改；诊断副本通过不改写原始13失败或最终CI结论。可复核日志：`bob-route-candidate.log`/`bob-route-baseline.log`/`bob-lifecycle-diagnostic.log`、`access-gate-diagnostic.log`、`capacity-clock-diagnostic.log`/`capacity-six-diagnostic.log`、`native-bundle-diagnostic.log`、`model-code-diagnostic.log`。未无变化重跑基线全套。
- 原先维护恢复失败独立处理：`production-runtime.mjs` 仍期待旧签名 admin 绕过维护200；`0347ed3` 已要求原生 owner/admin grants，既有 `ordinary-site-maintenance.mjs` 明确拒绝旧角色。整合树先复现11/12，再只改该测试为503并校验维护 header、Retry-After、UNAVAILABLE及业务路由不可进入；未修改维护实现。相关7文件83/83通过，含原生 owner 恢复、事务回滚、历史状态/客户端、Notion/掌握度退役和选择器；不与完整轮重叠相加。
- 一处退役浏览器断言仍要求“不回滚掌握度或成绩”；按当前文案改为“不回滚成绩”，保留原答/归档/恢复与隔离行为断言。该文件后续又命中 native 模式旧签名 admin 应返回200的旧预期，未通过放宽身份策略修复。
- 首轮本地UI有9个文件通过：历史摘要、回忆完成、题目导航、批改报告、学习面板导航、针对性补练、保存弹窗布局、退役界面、课程历史。320/390/1280响应式及真实本地Worker/D1退役/旧书签路径有对应合成证据；另workbench、multiuser-accounts和tasks-and-archives整文件失败，未计入通过。未运行生产登录、真实模型或用户素材验收。
- 已按本轮明确要求完成一次独立只读高风险审查，受审 `eca8174` / base `4bde763`：未发现本组合新增P1/P2权限、预算、不确定发送或数据保留守卫放宽；核对原答/grade/score/历史表、validated恢复不重发、Notion退役与上传/批改alarm保留、history-status及recall组合。发现P3：`scripts/pull-reviews.mjs:67`更正示例含recall/streak/next，而`lib/review-corrections.mjs:1-9`仅允许verdict/coreError/substantive/nextStem/correctionNote，纯函数探针确认示例被拒。建议仅修示例；未擅自修改工具或产品。独立审查不替代CI或生产验收，未增加重复轮次/报告文件。
- 用户追加“减少CI使用时长”已在现有AGENTS检测两条中收敛，仍44行；修改前原文快照为`90-System/Versions/AGENTS/2026-10-21-3.md`。该纯文档差异不修改workflow、安全门禁、发布链、超时或测试断言；本地保存规则与本记录，不为收尾推送文档小提交，PR远端仍ECA。仅做文档自查，复用列明SHA/范围的现有证据，不再触发产品全套，不把保留失败变成通过。
- 第一阶段收到明确的“仅本地、修正已确认旧测试契约/fixture、相关用例验证后停在待推送”授权。以下当时的本地批次基于远端HEAD `eca81746276d856421c4053fc51d08f0301f2326`，只改7个Node测试、3个浏览器测试、现有规则/CI记录及规则原文快照；当时没有本地提交或推送，没有新PR/CI，也没有产品源码、配置、依赖、workflow或安全守卫变化。原完整CI失败保留，不冒称新候选全套通过。
- 取消读取的旧独立profile查询已并入authority，故覆盖4个真实revalidate阶段与第5次transaction生命周期读取，不再等待不存在的第5/6阶段；全部取消后无后续IO/零写入及撤销/失活拒绝仍断言。gate等待与实际操作完成竞争，若操作在预期gate前完成直接失败，不通过缩短产品/CI超时制造通过。
- Bob原循环仍保留两接口403且增加UPLOAD_REQUIRED；仅该用例安装既有0009/0010并开启生产同样的materialLifecycle。旧false fixture下clean-page一直403、另一接口200-null的错误归因更正保留，不把它写成已证实越权。其余Node最小修正对应上表；smoke使用两个认证draft请求，保留重放仅一次模拟发送、正常确认、普通账号503与维护关闭检查；装配用例仍检验真实PDF解析、重复调度不改变保存的上传行、零模型调用和关闭后拒绝。

| 本地精确验证 | 结果与范围 | 日志（均在 `/tmp/unnc-integration-evidence/`） |
| --- | --- | --- |
| `node --test tests/access-read-cancellation.mjs tests/phase15-production-deepseek-native.mjs tests/stage6-intake-atomic.mjs` | 30/30：完整8项取消读取、1项原生workerd发送/302/307、21项SQLite原子/容量/回执；无取消/跳过。 | `local-fixture-core.log` |
| `node --test --test-name-pattern='learning_session: valid response usage\|actual shared readers' tests/phase15-production-deepseek.mjs tests/stage2-joint-runtime.mjs` | 2/2：learning失败用例含3种输出，保留单次发送/结算/隐私/unknown重放；Bob真实D1共享读取完整用例。其他未匹配case未运行。 | `local-fixture-model-bob.log` |
| `node --test --test-name-pattern='smoke upload advances\|unconsented upload waits' tests/release-smoke-maintenance.mjs tests/stage8-production-assembly.mjs` | 3/3：smoke及SQLite/D1装配原失败case；其他未匹配case未运行。 | `local-fixture-foreground.log` |
| `STAGE6_INTAKE_D1=true node --test --test-name-pattern='twenty-pending\|full capacity\|two distinct resumes\|resume and upload\|identical resumes' tests/stage6-intake-atomic.mjs` | 真实本地D1容量/竞争6/6；这是上述6个逻辑case的另一存储环境，不与35项相加冒称41项独立覆盖。 | `local-fixture-capacity-d1.log` |
| `node tests/browser/tasks-and-archives.mjs` | 12/12整文件通过，pageErrors=0；旧签名admin与preview在native均401/无账号或正文，原生本人任务及Bob隔离、归档/恢复、并发回执全保留。 | `local-browser-tasks.log` |
| `node tests/browser/multiuser-accounts.mjs` 与既有 `BROWSER_CHECK_MATCH='旧 admin'` 定向入口 | 先前19个不同case通过，末项旧角色重置入口假设失败；仅修末项后单独1/1通过。没有再重跑19项，也不记为最终文件一次运行全绿。保留新注册/重复/错误口令、冷/热PDF会话到期、跨标签清空、服务端拒绝；当前界面定位为today-workspace/进入课程/今日学习。 | `local-browser-accounts-final.log`；`local-browser-legacy-final.log` |
| `workbench.mjs` 已修改导航与原生移动用例 | 运行到尾部前暴露旧手动保存控件及空localStorage预期；改用实际自动保存、服务端GET核对与刷新恢复，保留未保存时取消刷新。localStorage只允许本人四类已确认只读缓存，禁止作答文本/凭据。前序15个PASS包含preview；原生前两项PASS包含同一preview，不能相加；后两项真实移动Reader单独2/2通过，导航名称对齐切换导航。原文件未改的同步尾部只补跑3项，3/3通过，pageErrors/externalRequests/syncRequests均0；未重新完整跑workbench文件。 | `local-browser-workbench-fixed.log`；`local-browser-native-final.log`；`local-browser-native-reader-final.log`；`local-browser-sync-final.log` |

- 原生workbench用例从当前仓库原文件提取连续native区段到`/tmp/unnc-workbench-native-cases.mjs`，仅将相对import改为绝对路径；最后Reader区段用`/tmp/unnc-workbench-native-reader-cases.mjs`的临时check过滤，仅执行原文两项；同步尾部从同一原文件提取到`/tmp/unnc-workbench-sync-cases.mjs`，仅补跑原文3项。没有新增仓库runner/框架或隐藏默认CI用例。仅复用未变的本地Worker构建与锁依赖，无重新构建、真实账号、生产写入或付费模型。
- 新发现的旧admin密码重置正向预期不符合`cloud/access/password-reset-authority.ts:14-20`的明确legacy拒绝及原生provest owner条件。测试改为桌面/375px入口不存在，实际GET `/auth/accounts`、`/auth/reset-accounts`返回403且无accounts；只读兼容身份验证和preview拒绝保留，未恢复旧角色权限。产品原生provest授权逻辑未改，未用owner通过替代普通账号拒绝。
- 尚需的最小CI建议：将这一个待推送批次集中为最终候选后，仅一次Linux/锁依赖安装及必要Worker构建，执行上列7个Node文件的明确相关集合、6个D1容量case、这3个浏览器文件及范围内lint/format。复用运行时代码/依赖不变的既有类型、构建及其他UI证据，列旧SHA与本次测试差异；不再跑226个Node/44个浏览器文件。提出建议时，integration分支路由仍会自动触发完整jobs且没有范围输入，因此当时未推送；下面记录后来取得明确授权后的最小范围调整。
- 最终范围内ESLint、10个测试文件Prettier、git diff --check通过；AGENTS与原文快照均44行，快照与ECA的AGENTS blob完全一致。未新增完整Node/浏览器回归、类型检查或Worker构建；本地结果不改写ECA的失败CI。
- 第二阶段用户明确批准优化CI执行范围，并将测试修正、节省CI规则、范围调整集中推送一次到同一PR160；仍不合并、不发布。现有workflow新增只读retirement_scope和retirement_checks，沿用contents/actions/pull-requests:read；未改分支保护、promotion来源核验或生产工作流，不加secrets、高权限token、pull_request_target或发布产物。
- 定向资格固定对比ECA产品证据树与实际checkout，验证GITHUB_SHA、干净的已跟踪工作树及祖先关系。只允许这批明确的测试/CI执行/记录差异；使用`git diff --no-renames`同时看到重命名两端。任何未知产品、依赖、共享fixture/配置或其他路径差异进入原完整Node/browser jobs，预算保持各30分钟；固定证据不存在/来源不明直接失败，不伪装成定向成功。手动workflow_dispatch在scope job跳过时仍通过always条件运行原完整jobs。
- 当前定向集合为7个修正Node文件的上述相关用例及6项真实D1容量，加5个短核心文件（native-account-policy-1-1、ordinary-site-maintenance、learning-history-summaries、mastery-retirement、notion-retirement），以及audit-docs/related-regression/regression-selectors三个检查文件；共15个不同Node文件，按6组明确执行，pattern未匹配部分不声称已跑。浏览器只跑workbench/multiuser-accounts/tasks-and-archives三个完整文件，最低实际PASS分别21/20/12；只有targeted job安装依赖、Chromium和构建Worker各一次，独立既有format workflow保留以不改变既有检查路径。
- 执行记录保留实际SHA/依赖/构建哈希、命令、pattern、存储模式、TAP计数、退出码/信号、未执行组与明确fullRegression=false。Node24可能把零匹配文件包装成1 pass，因此另拒绝所选文件名的包装Subtest；真实case不足、失败、取消、skip或spawn错误均失败。browser拒绝外部BROWSER_CHECK_MATCH/WORKBENCH_COURSE_CASE过滤且核对实际PASS；未完成尾部不计通过。
- 推送前本地仅验证新增执行器/选择逻辑：两选择器测试文件35/35通过，包含真实失败/零匹配/信号/空browser负例、未知路径/依赖/共享fixture回退、实际YAML条件5种事件矩阵、真实Git重命名负例。Actionlint1.7.12通过；一轮必要的独立只读CI范围审查发现的rename漏检P2已关闭，余无未关闭P1/P2。未重新运行产品完整Node或44文件browser，不为过程记录另推文档提交。新CI的真实HEAD、run、实际执行/跳过、用时与终态在PR和任务交付读回，本文不预填通过。
- 集中批次已且仅推送一次：HEAD `5aa19af0a08c4b54279157abd492f04707337215`，tree `14a9d24291a7939ee9d826c489140d957f45f1bc`；PR160实际checkout `ebb7fd6eae52f9fb8b2dcbc907f113a887944596`为main4bde与该HEAD的合并预览，tree相同。[回归39583019379](https://github.com/provestx/unnc-year1/actions/runs/39583019379)已终态failure，[格式39583019416](https://github.com/provestx/unnc-year1/actions/runs/39583019416)success。scope判定targeted成功；原完整Node/browser、feature_checks、promotion及full aggregator均skipped，不计为完整回归通过。
- 本次CI实测Node六组分别30/30、2/2、3/3、D1容量6/6、核心26/26、文档/选择器40/40；共107次case执行，其中D1六项与SQLite同逻辑，不能称107个独立case，也不与前轮证据相加。类型、lint、格式、Chromium安装与一次Worker构建通过。workbench21/21、multiuser-accounts20/20整文件通过；tasks-and-archives前7项通过，第8项在`:620`等待“暂时无法确认回收站是否可用…”10000ms超时，余4项未启动。未删断言、未缩时限或原样rerun。
- 用时按各job首末日志：retirement_scope12秒，retirement_checks5分24秒，format45秒；合计约6分21秒的job日志跨度（非账单）。真实Node为v24.22.0；安装Chromium曾有DNS镜像错误但已自动使用后续镜像成功，不是该run失败原因。失败来自最后浏览器用例的明确断言等待；整个run没有遗留运行job，也未取消他人或最新有效验证。
- 该失败fixture只abort第一条capabilities请求，随后立即允许成功读取；`HistoryView.useResource`按readAt/挂载重新读取，因此失败画面可能被新成功读取替换。CI未保存逐请求轨迹，不能断言当次就是第二条请求/某次重挂载。真实本地Worker控制探针先abort再重挂载共观察到3次读取并进入ready，复现“一次性故障不保证持续失败态”的机制；保留故障直到显式点击重试时，在4次读取/重挂载下同一用例完整通过。原升级/网络失败区分、禁用回收站、历史可读、显式重试恢复及未知version2时回收站按钮禁用的断言均保留。最小修正仅将failed=false移到重试按钮之前，并去掉用例标题“一次”限制；产品安全行为不变，修正目前只在本地。证据`local-capability-latch.log`、`capability-original-remount.log`、`capability-fixed-remount.log`；未再跑完整browser/Node。
- 推送后用户另要求删除右下角“我的学习空间 · 1.1”。代码唯一匹配为page-footer的版本span，本地仅删该span、唯一appVersion显示import、两处专属子span样式，共2文件11行；保留主要标题/读取时间/版本校验和发布元数据。页脚3种身份/存储状态React渲染、TypeScript及两文件格式通过；这不是完整页面浏览器验收，未重建Worker。该UI和上述fixture/本记录一起留本地待回报，没有第二次提交/推送/CI，也不冒称包含在5aa或本次CI中。若之后纳入UI新候选，当前严格分类会识别产品源变化，不能靠增加宽泛白名单绕过相应验证。
- 后续用户已批准将上述fixture与页脚删除集中补推一次；预检确认旧分类会将两个产品文件判为full，因此同步最小调整既有选择器：固定成功Node/账号证据HEAD `5aa19af0a08c4b54279157abd492f04707337215` 与run39583019379，仅当页脚两个文件的前后blob完全等于已审查的11行删除、其余差异均限于本次fixture/选择器/记录/workflow时采用follow-up定向集合。任何同路径额外产品编辑、未知依赖/共享fixture、删除或重命名仍回退full；不增加产品目录白名单。新候选执行文档/选择器三个Node文件、workbench和tasks-and-archives两个完整浏览器文件及一次构建/类型/格式/lint；前轮其余Node和账号浏览器按原SHA/run复用，原失败不改成通过，新终态另读回。此条不预填新CI通过或耗时。
- P3 pull-reviews更正示例仍仅建议修正，未混入此次测试批次；P1 validated队列仍未修复。原完整验证失败与局部证据分别保留，保持草稿、未合并及未发布。

## 2026-10-20：PR153 串行相关测试耗尽受限运行预算

- [39367351024/job118447092017](https://github.com/provestx/unnc-year1/actions/runs/39367351024/job/118447092017)，候选及实际 checkout `9bcb5bff6cac4f7bfd1578ba030ef19e0b8c7cef`，base仍为`80c2564acbb16cb6f1b8a1f46053eaeb8971e118`。安装、格式、TypeScript通过。前两个10文件批次分别110/110、114/114，耗时95830ms及198032ms；第三批只剩216035ms，144 pass / 0 assertion fail / 3 cancelled后ETIMEDOUT，最后5文件未启动。仅20文件完整确认，不能把其余15文件计通过。
- 日志确认本次是按文件串行执行的累计时间耗尽，未观察到先于截止的断言失败。保持原35文件、300000ms子进程与510000ms整轮上限及十分钟job不变，将Node隔离文件并发从1调整为2，并恢复20文件批次以减少等待长文件时的空闲并发槽；不修改选择规则、工作流、权限或产品门禁。夹具使用独立临时目录、内存数据库及随机回环端口；选中集合内只有stage6-preview-startup创建其检查的预览目录。
- 最小验证加入真实两个子文件相互等待启动的检查，证明同时运行而非只检查参数；继续验证全部文件恰好一次、失败/截止后的未完成尾部。最终20文件批次的运行器/选择器24/24通过，日志`/tmp/unnc-parallel-runner.log`。精确9bcb产品树加运行器补丁，以两个隔离进程执行同一35文件，413/413、0失败/取消/跳过，311977ms完成，日志`/tmp/unnc-pr153-parallel35.log`；没有真实AI或生产账号操作。最终新SHA仍须完成GitHub相关检查，旧run不rerun，不能复用旧失败作通过。

- [39366505575/job118444467529](https://github.com/provestx/unnc-year1/actions/runs/39366505575/job/118444467529)，候选及实际 checkout `ad0b0bd48be9a5b71f709010e543e9708b24f12f`，base `80c2564acbb16cb6f1b8a1f46053eaeb8971e118`。安装、格式、TypeScript通过；相关35文件的首20文件在300000ms子进程上限被ETIMEDOUT终止，215 pass / 0 assertion fail / 2 cancelled，其余未确认。没有把被中止项或未运行尾部计通过。
- 前轮七项已经在精确旧main重现并逐项修复，原七项本地7/7通过；本轮已观察失败是运行器时间边界，不能说断言仍失败或全套通过。D1/HTTP集成文件批次大小从20降至10，单子进程仍上限300000ms；总体从420000ms调整为510000ms（8分30秒），仍受原十分钟job硬限时。保留同一全部相关选择、100文件拒绝、任一批失败立即停止并报告未完成项，未修改工作流权限、job配置或产品安全门禁。
- 最小验证保持真实多批Node子进程、每文件恰好一次、失败后的尾部未确认、剩余20秒预算传播、整体截止后不启动下一批。最终新SHA必须完成实际选中集合，再按原顺序合并153并验证154自身差异；不重跑旧run、不跳过测试。

## 2026-10-20：PR153 扩展相关范围后发现七项身份与批改恢复失败

- [39365326232/job118440748088](https://github.com/provestx/unnc-year1/actions/runs/39365326232/job/118440748088)，候选与实际 checkout `2b63462e5e7344e9192aeb48a16d6395265796c1`，base `80c2564acbb16cb6f1b8a1f46053eaeb8971e118`。格式与TypeScript通过，相关35文件分两批：首批224/224，次批189项182 pass / 7 fail / 0 cancelled；总计406 pass / 7 fail。运行器正确失败，不能计尾部文件整体通过；不是超时。
- 精确80c独立worktree与最终候选同样7/7失败，逐项状态与堆栈一致。确认是旧夹具/断言：stage3 未启用生产 materialLifecycle 选项时未授权初始题返回 null，clean-page 仍403；为该资格测试安装已有0010并开启真实生命周期守卫，保留两种外人读取403。取消实际中断发送返回503/UNAVAILABLE，继续断言cancelled、无晚到评分、无掌握度写入和一次发送。旧UNKNOWN会话归档应为409/ARCHIVE_BLOCKED并逐字保留历史；维护入口应断言现有中文维护响应及维护/重试头、零写入、原cookie恢复。已验证回执后的重试只GET、不再期待重复POST；archive的明确revision409也应只读恢复，普通grade仍保留未知投递。产品代码、权限、状态机和门禁均未修改。相同7项修复后7/7通过。
- 整合来源 [39365373495/job118440899795](https://github.com/provestx/unnc-year1/actions/runs/39365373495/job/118440899795)，候选/checkout `201aa45c9a1c846bd49d4b3518abd571fffcebfc`：44文件中首20文件234/234；第二20文件276 pass / 3 fail / 4 cancelled，因共用420000ms截止只剩214556ms而ETIMEDOUT，其余未确认。三个断言失败与上述相同；不把超时尾部算通过。按原计划先完成并合并PR153的35文件相关验证，再让PR154基于该真实main验证自身差异和最终整合tree；不修改选择器/时限，不跳过本应选中的文件，不重跑旧失败run。
- 未合并或发布，真实AI与生产数据写入均0。旧基线和修复日志为本地合成隔离环境，不能称生产验收。

## 2026-10-20：PR153 上传测试仍混淆 20 份待处理与 5 个执行名额

- 同一装配问题也出现在已创建的整合候选 `6fba9486140a76c226c6d79cf8684a02b5bf6854`：[39364700912/job118438744577](https://github.com/provestx/unnc-year1/actions/runs/39364700912/job/118438744577)，实际 checkout 同候选；首批259项258 pass / 1 fail / 0 cancelled，TypeScript和格式通过，尾部未完成。该来源未合并或发布，须由修复后的最终整合候选重新验证。
- 修复装配复核：[39364550082/job118438255761](https://github.com/provestx/unnc-year1/actions/runs/39364550082/job/118438255761)，候选/实际 checkout `056ce3868fa3cfeee2f7e51a624f3a264ec93505`，相关首批263项262 pass / 1 fail / 0 cancelled。移到直接消费者 additionalExports 后，D1 用例仍从另一套 h.api 读取函数，抛 acceptedLearningPrincipal is not a function。本地进一步确认：只换 f.api 会因两套 bundle 的 WeakMap 身份不共享而被正确拒绝 FORBIDDEN。让 stage3 合成夹具接受可选现有 api，该用例明确复用 f.api，使受理对象、身份校验和模型端口属于同一真实模块实例；默认夹具行为不变，不改生产 WeakMap、权限或断言。新候选先运行这两个实际 D1 前后台用例，再核对最终完整相关集合；未合并失败来源。
- Run [39363697800/job118435511130](https://github.com/provestx/unnc-year1/actions/runs/39363697800/job/118435511130)，候选及实际 checkout 均 `40a32c5538fd9eaa1edaa4dc3a3121c8fd339ad6`，base `80c2564acbb16cb6f1b8a1f46053eaeb8971e118`。格式、TypeScript 成功；选中90文件，首20文件183 pass / 1 fail / 0 cancelled，child exit1；尾部未执行，不能算通过。
- 已确认：course-image-upload.mjs:136 仍要求第6份上传触发 ACTIVE_INTAKES；当前明确的待处理上限是20，执行上限5。相同旧文件在本地现有main产品代码重现 Missing expected rejection，并非报告后台处理造成上传放宽。修复前原文件失败，改为逐份接收至20、第21份拒绝后完整文件3/3通过；保留归属、文件内容、幂等、原件零意外写入及零模型调用断言。
- 同次选择中该用例由共享 fixtures/stage2-api.mjs 依赖选入。新增 acceptedLearningPrincipal 测试导出只被 phase15-production-model-ports 消费，移到该文件既有 additionalExports，恢复共享夹具；不修改选择器、时限或原产品门禁，不以减少依赖扩散掩盖旧断言。
- 下次最小检查：上传和执行名额分开验证，测试辅助导出放在直接消费者；最终来源重新执行真实相关选择与全部选中尾部。此 run 不 rerun，不合并失败来源，不执行真实AI或生产数据写入。

## 2026-10-20：PR152 去重状态提示后旧操作测试仍期待重复 notice

- Run [39362407745/job118431357596](https://github.com/provestx/unnc-year1/actions/runs/39362407745/job/118431357596)，候选及实际 checkout 均为 `20cd175991c92f778031602a6f5acbc9767ed935`，base `e42b26f505222182989ad383ebe59ae938824e0d`。格式、TypeScript 成功，相关 5 文件 43 项中 42 pass / 1 fail，取消 0，退出 1；独立格式 run39362407729 成功。未将失败候选合并或发布。
- 确认根因：精细追问改用已核验 session 派生的 inputStatus / learningProgress 展示一处状态，submit 因而移除了重复 setNotice。`learning-background-refresh.mjs:588` 仍要求旧 notice 包含“检查结果尚待核对”，实际为空。本地原文件原样重现 11 pass / 1 fail；失败不来自队列读回、后台刷新或站点权限，也不是准备页定位问题。
- 最小修复：仅同步这项操作测试，明确 notice 不重复、原作答保留且没有凭空产生 grade；保留原答案/批改两次必需读回、解锁顺序、迟到历史与候选隔离、独立新草稿保护等全部行为断言。本地完整该文件 12/12、Prettier/diff 检查通过。产品代码不变，浏览器仍覆盖实际排队、UNKNOWN、成功与保存失败的可见状态及不重复批改。
- 下次最小检查：状态改为从已核验 session 派生时，同时检查旧 operation-function 消费者与实际 React 可见状态，不能只运行新界面截图用例。新候选验证与 GitHub 终态按实际新 SHA/run 核对，不复用本次失败作为通过。

## 2026-10-19：PR150 关联集合达到单子进程五分钟限时

- [run39280894948/job118154559764](https://github.com/provestx/unnc-year1/actions/runs/39280894948/job/118154559764)，候选及实际 checkout 均为 `33797f51daadca230d4c799f63143849c054ca84`，base `b1fe724991e26e4b133b144542d5557f4daba7e5`。安装、格式、TypeScript 通过；独立格式 run39280894976 成功。关联 41 文件的单子进程在 300059 ms 被运行器终止：508 pass / 0 assertion fail / 4 cancelled，结果 `spawnError: ETIMEDOUT`。未合并、未发布；被中止和未运行的尾部不能算通过。
- 确认根因：`related-regression.mjs` 将整个已选集合放在一个 300000 ms 子进程里。日志仍在正常保存/回读，随后达到硬限时，正在进行的 `stage7-learning-capacity-http` 及三个尾部文件中断。本地同选择 531 项在 264679 ms 完成；旧本地通过不能替代这次 CI。GitHub 同期官方 Actions 降级和状态延迟不等于测试失败根因；300 秒中止由执行日志及返回值直接确认。
- 修复：保持原 41 文件及选择理由、100 套件拒绝、无全量回归；按最多 20 文件的顺序批次执行，每个子进程仍最多 300000 ms，整轮共用 420000 ms 硬截止。记录每批文件与真实退出值；任一超时/失败或剩余未完成文件都返回失败，不丢弃尾部或放宽产品校验。工作流权限、runner 和十分钟 job 上限不变。
- 最小验证：选择器真实多批子进程覆盖、失败停止且剩余不计通过、整体截止与子进程截止测试；新 HEAD 的实际关联选择和 GitHub CI 回读。后续结果按新 run 与 checkout 记录，不能将本次 508 项或取消项算作最终成功。


## 2026-10-19：PR149 报告路由的关联选择沿账号总装图膨胀

- [run39276669911/job118142630534](https://github.com/provestx/unnc-year1/actions/runs/39276669911/job/118142630534)，候选与实际 checkout 均为 `ef17cd34ca2f518da24a2a65abf0ff9e16edb2d6`，base `b1fe724991e26e4b133b144542d5557f4daba7e5`。安装、格式、TypeScript 通过；关联选择器报 `Related suite budget exceeds 100; use integration validation`，尚未启动 Node 子进程，其他回归 job skipped。不是产品断言失败，也不能称 Node 通过。
- 确认原因：`lib/app-routes.mjs` 经 `cloud/accounts.ts` 进入全局 handler 夹具引用链，单该文件匹配 146 个套件。整合候选的诊断选择总计 160 个；数量上限正常拒绝。采用已有导航/调度 seam 的相同机制，为路由 allowlist 明确选择直接路由、原生账号策略和两项静态资源发布消费者；保留未知依赖的传递遍历、100 套件拒绝及真实子进程结果。
- 修复随统一 PR150 提交，增加 146 个全局夹具的选择器回归；报告路由与客户端、原生账号策略和静态资源边界仍执行，真实构建的 shell HTTP 另在云端定向验证。最终来源与通过数量以 PR150 最终 HEAD 的新 CI 回读为准，不沿用 PR149 的本地通过数。
- 整合本地关联选择实际执行 41 文件 530 项，519 pass / 11 fail：追问提取夹具缺 mutation/cache/draft 新端口（2项）、队列夹具缺 legacyOnly（8项）、生产模型 HTTP 夹具仍断言旧 2048 输出上限（1项）。分别补接口与实际 8192 合同，保留确认回执、UNKNOWN、不重发和预算绑定检查；受影响文件单独重测通过。此处是本地结果，不能冒称新 GitHub CI 通过。
- 下次最小检查：路由共享清单变更先预览 base...head 选择及理由，执行选择器拒绝/退出码测试，再跑实际关联集合；生产构建路由另做已登录/匿名 GET/HEAD 与非法路径检查。


## 2026-10-19：PR140 队列与执行分离遗漏旧生命周期容量断言

- [run39198438000/job117886461522](https://github.com/provestx/unnc-year1/actions/runs/39198438000/job/117886461522)，候选及实际 checkout 均为 `0bc319e21feb2e464c2684301e8f7a93dc22ae66`，base `c1f9a1967cc3b559f2d5acca05edd9218670f7cc`。安装、格式、TypeScript通过；相关 Node 206 项中 205 pass / 1 fail，child exit1，完整 Node、浏览器、promotion未运行。独立 formatting run39198438017通过；PR尚未合并或发布。
- 类型及已确认根因：测试契约遗漏。`tests/stage2-intake-lifecycle.mjs:364` 的旧断言提交6份合成资料仍要求只有5次成功，而新规则允许20条可运行队列、其中最多5个执行。实际6次成功符合新规则；不是生产账号误计、费用或模型失败证据。此前手选6个受影响文件的94项通过遗漏了生命周期文件，不能代替真实关联选择的完整结果。
- 修复：生命周期用例改为21次并发仅接受20次，继续检查拒绝诊断、无溢出原件/记录/操作、满队列确定拒绝及同操作回放；额外原生D1用例覆盖UNKNOWN与人工确认混合留存时仍可入队20条，以及满20条队列时两个执行请求争抢第5槽并回滚输家。产品容量、费用、所有权和UNKNOWN规则不因该失败退回旧值。
- 本地验证：按失败CI的真实选择重跑同13文件，修复工作树208/208通过（退出0），包含新增两项原生D1边界及原生SQLite生命周期29项；固定来源接受与交叉拒绝检查17项亦通过。TypeScript、定向ESLint、Prettier及diff检查通过；产品源码未变，不把此前构建或旧CI冒称新HEAD已验证。PR140与其固定分支映射保持精确，最终head由新CI和PR来源校验确定；云端结果按新run回读。
- 下次最小检查：容量或状态分类变化先查所有直接消费者与旧数值断言，再执行 `related-regression` 的真实 base...head 选择；同时验证队列上限、执行上限、停放状态、溢出清理及满容量幂等回放，不能只提高旧测试期望值。

## 2026-10-18：PR137 缓存读取入口遗漏函数抽取夹具绑定

- [run39157259815/job117762930352](https://github.com/provestx/unnc-year1/actions/runs/39157259815/job/117762930352) 候选与实际 checkout 均为 `a6b0fa7711c71af714be057a622487faf2127760`，base `964b289db78ff7705cff53c7a43e73b04cd508e8`。安装、格式、TypeScript通过；关联8个Node文件54项中38通过、16失败。完整Node、浏览器、promotion均跳过，未发布。
- 确认失败：`processing-queue-reads` 的函数抽取context缺 `beginPageRead`，`learning-background-refresh` 缺 `beginHistoryRead`；后者另缺实际客户端已导出的 `ConfirmedUnsentGrade`，使原本的失败恢复用例报 ReferenceError。实际React浏览器走真实hook已通过，不能以浏览器通过代替漏跑的Node夹具，也不能把这些ReferenceError归因成网络或模型失败。
- 端口补齐后，本地还发现队列失败提示已改为“已读取的状态仍保留”，旧测试仍匹配“保留上次确认”；同步提示断言，实际保留整个旧page对象及继续轮询断言不变。修复补齐夹具端口及真实客户端类绑定，保留旧回调/草稿/轮询/迟到响应断言；缓存代际、写入失效、账号隔离及写后重新缓存继续由实际React/Chromium队列用例验证。下次提交前最小检查：本两文件，再跑本PR真实关联选择，并执行最后编辑后的format:check和TypeScript。修复候选的新CI另按其SHA确认，不复用本run的38项称作新候选通过。


## 2026-10-18：资料页签改为实际列表后遗漏旧占位文案断言

- PR131 [run39141489768/job117716677051](https://github.com/provestx/unnc-year1/actions/runs/39141489768/job/117716677051) 候选与实际 checkout 均为 `1423b9dd78709ecf15ac456c1d7025e832306801`，base 为 `eb54dc43b3ef627af0e1ef2a69bb1f0aab4552a7`。安装、格式、TypeScript通过，相关28个Node文件381项中380通过、1失败；完整Node与浏览器回归未运行，未发布。
- 已确认失败：`native-course-snapshot-display` 仍要求已移除的“下方默认显示当前课程的已上传课件”和跳转锚点。新界面将真实本人资料列表挂入页签，根组件浏览器测试已覆盖列表归属、课程过滤、保留DOM及手机布局；这条SSR断言遗漏更新，不能误归因为网络或来源授权失败。
- 修复：SSR检查资料容器存在且旧占位/跳转入口不存在，保留“不宣称空资料/弱项为零”、本人/旧资料可读及数据不被改写的断言。提交前最小检查为本文件2项及已覆盖真实挂载的原生课程导航浏览器测试。需等待新SHA的关联CI结果，不借用旧380项或本地浏览器通过声称完整回归。

## 2026-10-18：连续推进 main 与来源核验末次回读竞态

- [run39101521645/job117598598026](https://github.com/provestx/unnc-year1/actions/runs/39101521645/job/117598598026) 的事件与实际 checkout 均为 PR120 合并提交 `37a45ebfa908efb735e91ee94dbbfa18c353cf87`；候选 head `9c3e4e7fde8838697592edb9e9f61b5bfc5826d4` 的最终关联CI已472/472通过。此main run只有promotion_provenance执行，失败原文为 `Release branch changed during provenance verification`；Node/browser/full regression均跳过，不能记为产品测试失败，也未触发发布。
- 确认根因：来源核验正在运行时，main又合并PR121推进为 `17074f519c8d27896cd8c73b7ec30e2fce818705`；PR120来源分支保持在原head，脚本末次main/source回读拒绝旧SHA，门禁正常工作。当前PR121 main的来源核验 [run39101532233](https://github.com/provestx/unnc-year1/actions/runs/39101532233) 已成功，不重跑已过时的PR120 main run。
- 后续合并顺序改为：每个候选精确head检查通过→合并→核对main/tree并等待该main的来源核验成功→再推进下一PR。保留末次main/source回读、既有超时和所有来源门禁；不通过放宽检查消除竞态。最终发布只交回最新、已核验main，旧main不作为待发布结论。

## 2026-10-18：PR124 浏览器测试调用链残留格式问题

- [关联检查 run39100789933/job117596454565](https://github.com/provestx/unnc-year1/actions/runs/39100789933/job/117596454565) 的候选与实际 checkout 均为 `b90467dbe0797c9db04986c16210f5ba01299235`；安装成功，Formatting 明确失败于 `tests/browser/course-image-upload.mjs`，后续类型与 Node 步骤未运行，不能记为测试失败或通过。[独立格式 run39100789964/job117596454628](https://github.com/provestx/unnc-year1/actions/runs/39100789964/job/117596454628) 的候选相同，实际 checkout 为 PR merge `1e81433abcefef79ff6f7b0537675db733da3a4d`，同一文件失败。
- 本地用锁定的 Prettier `--check` 复现。确认是新增 `locator(...).setInputFiles(...)` 调用链的残留排版，`--write` 后差异仅该调用链收拢，随后该文件 `--check` 通过；没有产品逻辑、环境权限、解析或费用失败证据。先前执行过局部 `--write`，没有在最后提交前完成全范围 `--check`，不能以写入命令成功代替校验。
- 修复只包含格式及本条记录；下次提交前的最小检查是最后一次编辑后运行仓库 `npm run format:check`，再推送新 HEAD 核对真实 CI。原 run 不重跑、不将旧 HEAD 的本地37项与手机通过算作新 HEAD 云端验证；测试或构建退出码直接保留，不用 `tee` 覆盖失败。


## 2026-10-18：PR117 定向 selector 经全局 handler 扇出超过既有预算

- 真实 [run39092572838/job117572231909](https://github.com/provestx/unnc-year1/actions/runs/39092572838/job/117572231909) 的候选 head 与 actual checkout 均为 `466c2c4e94f8231da14eb1e1e9b88fb6f96a0fa0`，base `f7e2cb71a836cb686bb7686dd5525153cbf9545c`。依赖安装、格式和 TypeScript 成功；related Node 步骤在选择阶段报 `Related suite budget exceeds 100; use integration validation`，exit1，未启动测试 child。日志明确 bash `-e -o pipefail`，没有被 `tee` 掩盖；不能把此 run 说成学术服务测试失败或 Node 通过。独立格式 [run39092572840](https://github.com/provestx/unnc-year1/actions/runs/39092572840) 成功，actual checkout 是 PR merge `d7c50dd24610eea515e7fecfca05762bb64c78f6`，不冒称直接验证 head。
- 确认根因：新增 durable scheduler 变更 `cloud/routine-fire.ts` 未进入既有 bounded domain seam；字面依赖图经全局 handler 和共用集成 fixture 为它选中93个间接消费者，合并本批其余变更后共108套。仅在内存诊断副本取消 throw 以统计选择结果，原100套上限未改、未据此执行或放行。专用 worktree `/workspace/unnc-pr117-ci` 绑定第一批分支，未切换或改写第二批工作树。
- 最小修复：为该单一文件显式选择 `automatic-upload-wakeup`、`automatic-upload-runner`、`runtime-configuration-1-1`，保留既有100套上限、白名单、actual-checkout验证、child失败传播及未提供suite的显式报告。新增真实合成 Git 历史测试，101个全局间接消费者不能挤占定向预算，但三套直接 alarm/runner/runtime覆盖必须保留；原候选在修复后选44套，不改工作流、配置权限或生产。
- 本地修复工作树（checkout仍为原head、含本条补丁）重算选44套并按既有serial runner运行；300059ms触发原300000ms上限，真实结果351 tests、334pass/1fail/16cancelled、0skip，`spawnError=ETIMEDOUT`、`signal=null`、exit1，不能说44套通过。唯一先于超时的断言失败是 `native-course-snapshot-display.mjs:87` 仍要求本人全部课程文案；产品已按批准默认当前课程，只改该测试要求当前课程及明确全部课程入口，不回退产品。后续 runtime-configuration 与尚未运行文件的 `Promise resolution is still pending` 是取消结果；单独复跑配置构造 case 正常1/1、cancel0，未复现独立unref失败，未改产品deadline/timer。未提高100套预算、300000ms超时或并发。
- 最终最小检查：原CI关键环境（含独立 `STUDY_ROOT`、`REGRESSION_EVIDENCE_DIR`）下完整 `related-regression`、`regression-selectors` 与真实 SSR `native-course-snapshot-display` 共23/23、零cancel/skip；包括scheduler的101间接消费者保留3套，以及未映射101消费者仍拒绝100上限两项反向证明。独立真实D1配置构造case1/1、零cancel/skip；scoped lint/format及diff检查通过。依赖复用本机已安装目录，lock SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6` 与第一批相同，不冒称本地再次clean install。下一提交前至少运行上述23项和真实base/head选择；新head的云CI必须另核对，不rerun原run、不借本地局部通过宣称CI绿色。

- 本地证据日志 SHA256：pr117-feature-job117572231909.log `c749241b3d93aefb8749ed3cd2a0e483ac33df74e3969793cee113eee76e1ab9`；pr117-related-fixed-worktree.log `4fc5d1d75663f7cfffafd88fd766ef9d9740b5dadbb300fe8b253f9adcc91b68`；pr117-final-targeted.log `d1349afbb6b221c56c7d0eeb10b2064e4131e0947e324b5d84821abca3fa496e`；pr117-runtime-case.log `3486faa836c2f6de0a9d84e227b1b23cc2ed16cc0f25b9f1fae1c9777cbcf204`。

- 后续真实 [run39093160005/job117573988286](https://github.com/provestx/unnc-year1/actions/runs/39093160005/job/117573988286) 的候选head与actual checkout均为 `d9243a56252066b9e9af428bf9069c8b6a2f6213`；完整定向结果652 tests、651pass/1fail、cancel/skip0、233134ms，最终related runner `spawnError=null`，不是超时。日志中的合成 `ETIMEDOUT`/`SIGTERM` 是runner故障传播测试的预期输出，不能当本次实际终态。原始日志SHA256 `8e41508cae5df141829ee7664c2a3076363b52f610404da093aa51b62589cd35`。
- 唯一真实失败在 `runtime-configuration-1-1.mjs:329` 的端到端case，调用行448/569收到422 `INVALID_INPUT`。来源确有5题，旧fixture只保存第1题后请求整套批改；PR116的全题作答门槛正确拒绝，非模型、身份或费用结算故障。独立原样复现1fail，同一422。继续局部验证发现该case后半Bob及100题边界helper也沿用相同旧假设；仅修fixture：Alice/Bob按最新保存回执revision顺序答完全部5题，再以同一批改operation重放；保留部分作答422、零批改发送及零practice预占反例，断言全部答案/来源/5题费用计数。单题100th/101st与金额上限子场景明确选择并答完单题，历史题数按已批5题计算为94，保持原100题与金额拒绝含义，不改产品门禁或预算。最终独立失败case完整1/1通过（67639ms），包含Alice/Bob各5题、单题100th/101st、金额上限及跨账号拒绝全链；相关 `stage3-learning-service.mjs` 47/47通过，均cancel/skip0，scoped lint/format/diff检查通过。均为本地D1/R2或SQLite加受控模拟HTTP，未调用真实模型。不重跑本地完整44套、不提高限制。

- 本次定向日志SHA256：pr117-runtime-grade-before.log `331381c47526ea0930f5077acf1d7d4f5d950106c3824a84c7e3534e14fc05f3`；pr117-runtime-grade-after-final.log `fb7db291a9a11c65d5d5cf6a1186164361dfd1d585b34a5fd44b54a9217adddc`；pr117-runtime-grade-related.log `f42cc2c2b24767ef80d1e7c2510a0456fff44193925729e98a76d918d121dfb1`。下一提交前最小检查为该真实端到端case与47项服务守卫/幂等/费用测试；新head仍须核对其自身CI，不把原652项的651pass移作新head全部通过。

- PR118 的旧 head [run39093729338/job117575693303](https://github.com/provestx/unnc-year1/actions/runs/39093729338/job/117575693303) 实际 checkout 从日志核实为 `5794fbafbdbd3666637e79896865988a498217ab`。新 head 同步时该 job 最终 cancelled，但取消前已有同一 configured-production-wiring case 的真实失败，并有 grade HTTP422 计时记录；此版本 runtime fixture 与失败的 d924 完全相同，仍只答1/5。不能用 cancelled 掩盖已观察到的断言失败，也没有完整 tests/pass/fail 终态计数；不作全组通过或完整执行结论。原始日志SHA256 `5b683545ae4a1f6a4355d4d4beef8e07eb7253a3b85ac322b7ca1dceabec931a`。依赖修复 e2de 已通过保留历史的 merge 纳入 PR118/be43a27；其实际产品工作区独立端到端1/1（61.2s）与恢复/阶段18/18、测试lint/格式通过，新云run的后续终态如下。没有新增产品修复或重发真实模型。

- 修复候选 e2de703 的 [run39093725828/job117575681261](https://github.com/provestx/unnc-year1/actions/runs/39093725828/job/117575681261) 已自然 completed/success；日志 actual checkout 与候选均为 `e2de703be0393a9b980ed7905f59d4c2f1cc6a5c`。44套定向652/652，fail/cancel/skip0，213778.7ms，exit0/signal=null/spawnError=null，fullNode=false。格式 [run39093725873](https://github.com/provestx/unnc-year1/actions/runs/39093725873) 成功，实际 checkout 为 merge `e5b99c52ab4f8b49e25f81e4f72ae1495615e6dc`；四个完整回归/浏览器/provenance jobs skipped，不算完整回归成功。回归raw SHA256 `620b1a626b414184499dbaa2aee6ab3a53933a103aac1219c61ec53e0c1b2df4`、格式raw `7c0908046a53682b449032260cac8f249aba5b8a3bc62b58ce7fab8931c65917`。原失败run保留，没有手动rerun、完整回归dispatch或生产操作。

- PR118 修复同步后的 [run39093840046/job117576208802](https://github.com/provestx/unnc-year1/actions/runs/39093840046/job/117576208802) 自然成功，候选与actual checkout均为 `be43a27c7a2d5e6dbc711eddc88eaab750b7d826`，base e2de703；42套定向564/564、fail/cancel/skip0，138272.45ms，exit0/signal=null/spawnError=null、fullNode=false，raw SHA256 `25f6db311d1d9b2ff0b4bae18a71b939afda58b5c19c6560688f014bb07c8067`。格式run39093840064成功，实际checkout为merge `98a6256b1a36f3973cca3a24b960044f48c25146`。完整回归/浏览器/provenance job仍按feature条件skipped。最后仅补记本节与证据文档，不改变此已验证产品代码；文档提交的后续检查另按其真实head报告，不借旧pass代替。

## 2026-10-18：堆叠合并中间 main 尚未包含最终固定来源登记

- 用户已批准合并发布PR117/118及两项精确来源登记；登记与正反测试位于PR118。先正常合并PR117为main `2d3425a8598b883da9340d20f0fd824f89a79510`，已核实其tree等于受测e2de703。真实 [run39096692524/job117584537595](https://github.com/provestx/unnc-year1/actions/runs/39096692524/job/117584537595) 的候选与actual checkout均为该中间main；唯一执行job是promotion_provenance，报 `Main must be the merge of the final integration pull request`，exit1，Node/浏览器/feature均skipped，不是学术功能断言失败或完整回归执行。raw SHA256 `11da0e378d0bb38c026eaf5acbf1efb6ef59684f17f820939d64d73becb41904`。
- 已确认原因：中间main没有PR118中的117/118精确登记，因此固定来源识别不匹配，默认integration门禁拒绝。该状态不用于发布，不改校验绕过。后续按堆叠顺序将PR118转到main，保持HEAD与内容树校验，并在最终main含登记后核对其自己的promotion结果；当前尚不宣称最终main已通过或已发布。下次此类链条先明确最终来源登记在哪个PR，并将中间main的来源失败单独记录，禁止据此重跑功能测试或放宽分支、HEAD、PR合并来源与同树检查。

## 2026-10-16：PDF 修复后真实草稿冒烟409，按用户要求暂停后续验证

- H `dbf53d4b8cd852f086889a48415ab2de75d913ec` 的 Linux 定向 [38925598981](https://github.com/provestx/unnc-year1/actions/runs/38925598981) 成功：docs5/5、runtime215/215、13Node148/148、实际构建PDF1/1、focus8/8，零skip，三个child0/null/null；类型/lint/格式/build通过。fullRegression=false，不冒称完整回归。PR50合并为 M `add4c12fc069202208db0da91b01481b274c3c84`，同tree `8c1912d03b139ba9386c7b30c9148c6396a62cfc`，仅上传38926483027三job成功、没有切流。
- 本次唯一发布 [38926935522](https://github.com/provestx/unnc-year1/actions/runs/38926935522) / job117060774266失败：`phase=ordinary-account-smoke; code=SMOKE_HTTP_FAILED; message=Smoke /api/local/v2/intake/draft failed: HTTP 409; maintenance=enabled; live=candidate-1.1-verified; rollback=disabled-for-this-release; cleanup=retired-audit-links-preserved`。原PDF本人receipt解析门通过，新的失败发生在draft；真实识别/批改完整验收未通过，不能说零调用或免费重试。后备注销/保持维护/释放自身lease均success，公开GET确认1.1/H及maintenance=true、维护中文正常。
- 写入前TimeTravel+完整D1导出成功；私有7天artifact12057875015，81088bytes，ZIP SHA256 `ea19b444f37fa161fd3456d2e86af8cccfbb0b28239c3cac02c3479dc1c79a03`，2026-10-23T15:49:26Z到期，未下载内容。发布日志本地文件SHA256 `1012083bafe44f75dd9a7bc7b2a3b33b67d51fec67c5871660bfcf3c0b596328`，证据JSON `805e0f1f39d7a6a6e71bd898b0dffe2a0a73e1fd9e13f84dc4e3d832f6a3f274`。
- 源码存在明确风险：smoke在awaiting_confirmation且draft为空时未查看后台modelJob，就以另一随机operation请求draft；后台自动识别可能已占锁、改revision或已发送。409可能在预发送guard、首CAS或末CAS，原HTTP日志未保存业务code与被拒请求revision；必须先读取该专用已退役样本的结构/计数/结算状态，不能把清理后快照当作失败瞬间，也不能据猜测重发模型。
- 用户23:53要求合盖暂停，已停止本地和生产；当时补记因连接关闭失败，未虚报写入成功。本条在重连后补写。用户随后00:04明确“修完直接推送发布，不再进行其他验证”；仅本次当前409最小修复的一次未验证发布获准，不加跑测试或单独上传验证，不借旧green/产物，不新增付费AI验收；保留必要freshbuild、精确来源、备份、维护和部署回读，成功后由provest本人验收并亲手开放，失败即停不重跑/回滚。
- 受限修复分支的必要真实诊断 [38930634953](https://github.com/provestx/unnc-year1/actions/runs/38930634953) / job117073417883成功，源码fbc906750925bb19d9270693eaa1ffcbbaa25d9f；固定SELECT1条/HTTP200/matched1/rows_written0/changed_dbfalse/rows_read47。清理后16:16:33Z快照：本人receipt/parsedRevision真、1页；awaiting_confirmation/attempt2、job running且revision一致，deadline有效但现已过期，无draft/completion；draft操作仅1条pending且与job一致。call1为complete/failed/not_sent/UNAVAILABLE，无providerHTTP；upload usage仍reserved/questions0/预占1000000 micro-CNY、实收NULL/sentCount0。只读未触发AI或写入，没有清除预占；当前快照不唯一还原409瞬间或提供方收费。最小客户端修复应等待既有queued/running，不另发draft；未知/失败/原时限到达则停止，不能借重发使其变绿。
- 最小修复仅release smoke客户端：原30次×2秒轮询纳入已有queued/running识别，删除额外draft POST，failure/unknown/failed/cancelled即停；本人receipt、confirm及私有题源校验保留。未跑任何新增测试/检查/本地build。发布例外仅固定PR51及其分支，M/H必须同树、fresh build与manifest/公开commit均=M，明确unvalidated/testsRun=false，run/artifact不借旧值；跳过学术/AI smoke及owner重绑，不改权限/预算/状态机。旧call与usage分步结算可以留下已记not_sent但仍reserved的中间态，当前¥1为未释放预占，实收仍未知；本次不擅自改账或付费重试。

## 2026-10-16：首发真实 PDF 来源冒烟未通过，候选保持维护

- 用户明确同意本轮Linux定向覆盖；H `d3afc39d8b7bb4bc0c2a12a3cabf307df4d993ad` 的 [38919869990](https://github.com/provestx/unnc-year1/actions/runs/38919869990) 实际docs5/5、runtime215/215、受影响Node89/89、真实焦点8/8，零skip，两child0/null/null，类型/lint/格式/fresh build通过。fullRegression=false，不改旧两轮全套失败。构建artifact12053129843，ZIP SHA256 `bbd95ddc1c227cb782626b00a3c50be76d39832724ad9e3116df7ee4eb6012e4`；provenance12054650285，ZIP `4b5ceb364cb411aacbb3bcdd284e571ba3c537683e7a4cedd8a446115f9789c0`。
- #49以expected H合并为 M `b8286308944963a96e438d553cf8edbae8574c97`，tree `57121f0d718c6b7341506f43f91478c2deda7280`；main只做来源核验38920610822成功。合并后紧接仅上传验证 [38920672666](https://github.com/provestx/unnc-year1/actions/runs/38920672666) 的inspect/serialize/upload全部成功，之后直接一次触发发布 [38920994704](https://github.com/provestx/unnc-year1/actions/runs/38920994704)。没有重复dispatch或Mac Cloudflare可写认证。
- 发布job117040567542实际失败：`phase=ordinary-account-smoke; code=SMOKE_FLOW_UNCONFIRMED; message=Smoke source parsing did not produce this account's verified upload; maintenance=enabled; live=candidate-1.1-verified; rollback=disabled-for-this-release; cleanup=retired-audit-links-preserved`。后备cleanup为not-created（内部已注销），保持维护、释放lease均success。停止后续生产动作，不自动回滚、开放、重跑或清空旧账号内容。
- 真实匿名GET版本为1.1/H；首页HTTP503、`text/html;charset=utf-8`、严格UTF8解码成功、替代字符0，中文为“网站正在升级，预计稍后恢复”，保留管理员登录入口。不能因此宣称真实学术冒烟或首发验收成功。
- 写入前Time Travel+完整D1导出已保存私有7天artifact12055085722，79567bytes，ZIP SHA256 `c2931bdf008691665aa2680951385e62741afc7ad75f6e7c9138ba077e4a1bd3`，未下载或打印备份内容。上传验证observations artifact12054128250，ZIP `c2115a7455649850049c13b634d996ac5675d096d37ae5a61734ade865ec992b`。
- 现有smoke在解析轮询后先比较receipt.accountId；receipt缺失、账号不符或轮询尚未完成都会归为同一固定错误，Actions安全诊断没有持久状态细节。不得通过删除所属账号断言或替身把它变绿；下一步先用GitHub Actions只读SELECT取得此专用小样的state/failure.code/retryable、receipt是否存在及其所属一致性布尔值，再据实修复。只输出结构/计数/状态，不打印账号ID、私有正文或凭据。
- 用户随后授权“重试一遍”，但要求确定性失败时先报告，额外生产重试当前0/1。真实本地built Worker `6ad284c5d653c72831edbc2f1a2a1a8f129bea86`（app/hooks/components/lib/cloud/build/依赖与配置/smokesource均与H无差异）+Miniflare D1/R2+native HTTP登录303/建课200，对同一1147字节PDF（SHA256 `d9d6bd772a24777bed7cfbf8662c6c11462bb492262269d7d6c0982e50014db0`）上传200，首轮poll即failed/attempt1、failure=INVALID_INPUT/retryable false、receipt null、modelJob null，2.8秒复现同一guard失败；日志SHA256 `4fd1fdee04c9b1ec5961f7f5bde08bab9bc3de8c3ecd1c20d5c34fbbf7881044`。此本地证据不能冒称线上D1实际状态，但证明原样产品的PDF入口缺陷，不应盲目消耗一次重试。
- 静态装配缺口：production-assembly两处普通createIntakeDocumentParser未接workerd专用worker-parsing.mjs，而后者显式绑定PDF.js WorkerMessageHandler；普通parser的非IntakeError异常被timed统一映射INVALID_INPUT。需要先读取线上专用小样状态闭合，再验证最小装配修复的真实构建入口，不能放松PDF安全检查。RELEASE_AI_SMOKE=false只控制可选grade，不关必需识别；当前active已1.1时原样false重试会跳过批改，原失败脚本尚未走到grade，故不能把该重试当作首次完整真实AI验收。
- 两个隔离本地workerd的因果对照：ordinary factory对同一公开小样422/INVALID_INPUT，临时诊断bundle只对本公开小样取得原始cause `Setting up fake worker failed: No such module "pdf.worker.mjs"`；已有createWorkerDocumentParser则200、1页、487字符。最小产品改动仅production-assembly import及两处factory接线，worker适配器与PDF安全检查原样。新增实际构建PDF回归覆盖维护下可信普通smoke账号、正常账号拒写、来源归属/hash/字节/页数、识别确认、私有初始题、隔离及幂等重放；模型出口显式本地wire替身，不冒称真实付费模型验收。独立只读诊断workflow草稿仅选择首个失败run的已注销synthetic样本状态/计数，不自动运行；本地修复不等于新候选获准生产发布。
- 本地候选 `9a471415f3d49fea68ce44e68479b98b9e60bfbd` fresh build成功；新实际Worker回归已完成PDF本人receipt/hash/1页及识别确认链，但其新增Bob读状态404期待错误：既有维护策略在业务归属校验前统一503。只改新增用例为精确503/UNAVAILABLE且无正文，明确这里只验证维护拒读，不冒称已执行业务404；现有业务隔离断言保持。相关13个Node文件实际148项，143pass/5fail，五项均同一未安装`/usr/bin/prlimit`的Darwin环境错误，未放松CPU/内存限制或加skip；新Linux定向仍须实际执行它们。本地TypeScript/lint/格式通过，不把这些本地分批证据称为CI全绿。
- 下一本地候选 `cd713f443fd5dde69df9148c7326e4d073636906` fresh build成功；PDF来源、识别确认、维护拒绝和同操作重放已通过，新测试最后读取预算前却因把两个SQLite文件都当业务D1而退出1。只读实证另一个文件恰仅含`_cf_ALARM`元数据表；测试helper仅排除这一精确结构，其余每个文件必须包含四张所需业务表，最终业务D1必须恰一个，异常不吞，原计数断言保留。临时诊断副本完整1/1通过、child0（日志SHA256 `6e26c53e651b54ae18b81e650217a24b9da95fee44b0381f3b9aeb1de0fc7655`）；该结果不冒称最终新提交验证。产品接线未再改，未新增生产run或消耗0/1重试。

## 2026-10-16：新旧维护状态的响应归因与真实切标签夹具

- Run：[38913743139](https://github.com/provestx/unnc-year1/actions/runs/38913743139)，event/实际checkout均 `2f9e620c5c7f8b9b8a118c1f7cca881a689964a5`。Node job117015799006完整2673 tests，2671pass/2fail，cancel/skip/todo0，真实child status1/signal null/spawnError null；docs5/runtime215通过，类型/lint/格式未执行。Ubuntu24.04.5、Node24.21.0、lock SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6`。上轮related-regression与1.0文案失败本轮均通过，没有重跑旧run。
- Node两个失败同属 `phase15-production-bootstrap.mjs:279/305` 的SQLite与D1场景。原完整25项本地23pass/2fail；实读新 `site:maintenance` 无行、未bind且enabled=false，但旧release fence确为closed，`assertMaintenanceOpen`抛真实 `ReleaseMaintenanceError(MAINTENANCE_CLOSED)`。黄1只归因新site维护，漏掉旧维护，退为泛化暂时故障提示。不能只改原 `/维护/` 断言：最小恢复真实legacy bound+closed的固定维护503/header，新site关闭时普通batch错误仍generic。保留全部原503、零数据库hash变更、runtime/fence和正式legacy边界断言，加双状态/class/header证明；完整bootstrap25+ordinary8+smoke4本地37/37，类型/格式/lint通过。下次最小检查：共用catch归因变化同时执行新site和原legacy fence完整消费者，不能仅靠新普通维护文件。
- Browser job117015798534实际33文件全部执行，前32个child0；最后 `frontend-focus-usability.mjs:596` child1，仅real-browser-tab-return false，其余7check pass、skip0、errors/external/bridgeFailures空。原工作流未收集outputs/frontend-focus报告与截图；实际下载并核对artifact12051854233，ZIP SHA256 `f537ebb0461d494a9ce05e7b24c95f12b0349d59d4f8dcae2ab5fbfd257c3105` 的21成员没有这些文件。因此无法从原CI回溯到底是无事件还是后续DOM判定，不能先归咎平台、增加Linux skip、放时限或伪造事件。只在独立本地控制实验确认最小修复，原失败证据永久保留。
- 本地控制实验实读锁定Playwright1.64.0安装源码，对每页默认发送 `Emulation.setFocusEmulationEnabled({enabled:true})`。仅真实切标签子例关闭此自动化焦点模拟，保留真实 `bringToFront` 与原1200ms，增加 `event.isTrusted` 的blur/focus及后台hasFocus=false断言，随后恢复原页模拟；其余确定性事件子例不变。最终修复 `afdf0d91bf4271b0af4b9ed818ca4b53bc3a747c` 的本地完整8项8pass/0skip，eventStarted与trustedTransition为true，errors/external/bridgeFailures空。删除旧macOS skip，补采集outputs/frontend-focus/。日志SHA256 `ef6fe151eec6173480a385e0aea240e23f79d7bf94eb349b666b90606824e196`，report `aefd52a023cd2f9ca13c495cd266f3674fb12fc4f5f15e9d258c9501eb049fbf`。这证明本地真实事件路径，不能替代尚未运行的新Linux候选完整CI，也不能补造原CI缺失报告。
- 合入后核对发现上述成功使用本机完整Chrome155。对同一新构建进行同版156.0.8078.4对照：headless-shell1248仍7/8、child1，无真实切标签事件；完整Chromium1248则8/8、skip0、child0。完整版本日志SHA256 `7618830cf98c9d1f2995813d8c41b47f4fd51705af0b63012054e4dad524ebd4`，report `b4f0730bc47a40f9249d507eb36fb4b97f5098af6ca737340de1f057acd62103`。焦点报告现记录实际executablePath；新Linux定向验证明确选用Playwright安装的完整Chromium，拒绝headless-shell，不增加skip或时限。
- 用户于2026-10-16 22:46北京时间明确同意本次以Linux受影响验证替代下一轮全套回归，保留上传验证与维护下发布smoke。因此新增独立targeted-linux工作流，输出fullRegression=false；原全套保留手动，旧失败run不改。新产物必须在最终源码SHA上clean install、fresh build并保存原manifest/tar，受影响Node、静态检查、真实焦点全通过才上传成功构建。发布门禁核实固定workflow/path/event、准确H、分支、最新run、唯一成功job和该run自己的未过期产物，再核对main同tree promotion。不能以旧全套前32文件成功替代新定向检查，也不能声称本轮全套已绿。
- 原Node日志 SHA256 `b84658ac8d75561a2dc4ab0a5fc56adf0d824d1985325f0004565e53f8533395`；browser日志 `09c66697287e203e080685d70b51497816fb0552cceb653ee4e763e8137204b9`。Node artifact12052870679 ZIP `db732f6f804c8173c094b85b46472c834ac6d24208baa0459eb52147433181fb`。原run不rerun，未推第三新SHA，未合并/上传/发布。新候选下一次完整CI须另按用户授权执行；本段不是放行。

## 2026-10-16：最终 Node 终态与合成 Git fixture 的 CI 变量泄漏

- Run：[38907122537 / Node 116993379243](https://github.com/provestx/unnc-year1/actions/runs/38907122537/job/116993379243)，event 与 actual checkout 均 `9aacd1600abd7d7bba56c81bd814b202ffc65c18`。完整自然结束：2667 tests，2665 pass / 2 fail，cancel/skip/todo 均 0；前置文档 5/5、runtime 215/215 通过，类型、lint、格式因 Node 失败未执行。Node v24.21.0，实际 lock SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6`，不是旧 1.0 run 的 lock。原始日志 SHA256 `660e8bfdcd0ec575237113ef1ef42750cceda90e11af3ecce2f4afbc99c47888`。没有 rerun，没有把运行中误判为挂住。
- 已确认第一处：`related-regression.mjs` 的合成 Git 仓库继承外层 `REGRESSION_EVIDENCE_DIR=outputs/regression`；调用 runner 生成未跟踪证据文件，后续 `git add .` 把证据和 docs 一同提交，故原 docs-only 选择期望 audit-docs、实际为空。同一变量本地原样复现失败；只在该合成 fixture 删除外层变量，完整五项 5/5，通过真实 child 与失败传播断言，不改变生产 runner 或选择范围。下次最小检查：新建隔离 Git fixture 时明确去除会在其内部写文件的外层测试变量，并至少一次带 CI 原变量执行。
- 第二处为下节已记录的 `stage6-preview-startup.mjs` 旧 1.0 候选文案，最小更新后完整 2/2。该次没有出现历史未复现的 SynchronousFetcher 断言；不据此声称其未知原因已解决。新候选仍须完整 CI 通过，不能用本地定向绿灯抵消原 run 失败。

## 2026-10-16：移除 preview 后的浏览器覆盖与静默复核修复

- 原失败七文件保留旧管理员兼容覆盖，普通学术正向路径转为真正 configured native Worker、D1、R2、登录及持久化；preview 拒绝另作反向断言。受影响七文件在各自干净本地提交完整通过：workbench 21、practice-refresh 11、practice-prompt-once 10、tasks-and-archives 12、task-details 15、privacy 5、practice-delete 9。公共夹具 PDF 必须把 UTF-8 字符串转为 Buffer 后编码 base64，不能使用字符串 toString('base64') 冒充有效 PDF。旧 build 来源如实记为与失败 H 产品树相同的 2e34，最终集成另构建，不冒称本段是新 H 完整 CI。
- Claude 四项建议同批处理：维护关闭时普通暂时性注册 503 不误报维护，保留输入且手动重试先刷新 CSRF；发布异常只输出固定 phase/code/消息，未知 message/stack/原响应不回显；刷新后采纳服务端原生成 opId 并继续查询、未知不重发；静默复核暂时失败保留已确认页面、焦点及草稿，仅一次重试，真实身份/权限失效仍清空。最终集成复验和完整 CI 结果后补，不把计划记作通过。
- 新增 403 scope 回归首跑 4 pass / 1 fail，是测试在真实导航后读取已销毁 ElementHandle，不能证明业务清理；改用原 document MutationObserver 在离开前报告私有输入断开及隐藏，沿用已有 401 证明方式，context destroyed 不算通过。随后 session 9/9、scope 5/5；focus 7 pass / 1 个已有 macOS 无头真实切标签事件限制 skip，明确保留。受影响 focus 和新注册暂时失败文件加入完整 browser selector，原选择不删除，共 33 文件。
- 集成新构建 a9c3c53 的完整本地浏览器复验先发现两个旧 silent-503 遮罩假设：practice-refresh 原 11 项中 10 pass / 1 fail；navigation 同类项经扫描确认。仅更新对应测试契约，保留原 DOM、输入、焦点、离开确认、轻量刷新和不调用旧入账路径，新增 503/网络/原 15 秒 deadline 下仅一次退避；完整 refresh 11/11、navigation 12/12。未改产品或时限，已知 401/403 及显式 pageshow 的清理覆盖保留。
- 继续执行的 practice-read-timeout 原 7 项中 1 pass / 6 fail，复用夹具 Cookie 的 /auth/me 实际为 401。已确认 helper 在登录 click 后、真实页面与 Cookie 就绪前缓存；最小加四行，等待 page-heading 并检查实际 /auth/me200/admin 后再缓存，复用仍严格要求200/admin。原七项正文不变，完整 7/7、页面错误与外部请求均0。扫描其余33文件没有第二处当前同类提前缓存；这是本地先发现的问题，不冒称新CI已通过。
- site-tasks 的角色数组还遗漏一个 preview 正向登录假设：原前六项通过，第七项等待 page-heading 超时。只把数组内 preview 分离为真实 legacy 登录303之后前端回登录、私人详情与伪造管理员保存403；Alice/Bob原隔离、admin任务原样、最后桌面与375px列表/看板/日历全保。完整8/8，旧Notion调用/重复key/真实账号写入均0；configured preview401仍由真正native策略套件覆盖，不混淆两个运行模式。
- multiuser 原套件在旧“练习提交暂未开放”精确文案处停止；当前页面已按本批要求改为“尚未确认本人的私人练习权限，可以只读查看旧版练习记录。”。仅对齐这一句精确预期，原本人隔离/旧写403/冷与热PDF401清空/有效Bob文档503保留全不动，完整20/20、页面错误0、18张截图。Bob账号内测banner仍存在，源码与实际证据均要求1，未因名称含preview误删该断言。
- 后续本地阶段六套件的 clean-source 守卫在协调器尚未提交测试修复时明确拒绝执行；保留该守卫，统一提交后在干净新SHA执行。三个旧浏览器脚本硬编码Linux的/usr/bin/chromium，在Darwin正文前启动失败；仅同既有runner约定读取CHROMIUM_EXECUTABLE、Linux默认不变，不替换Chromium或测试实现。intake原有PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH用实际本地浏览器路径配置，不改测试时限或业务断言；这些属于本地预检未执行，不计通过，也不是新CI失败。

## 2026-10-16：隔离启动测试仍要求旧候选版本

- Run：[38907122537 / Node 116993379243](https://github.com/provestx/unnc-year1/actions/runs/38907122537/job/116993379243)，候选 `9aacd1600abd7d7bba56c81bd814b202ffc65c18`；协调器观察到该测试失败时 job 仍在运行，完整 CI 终态及远端实际 checkout 留待原始日志核对。本地独立工作树实际 checkout 为同一 SHA。
- 类型：代码／测试（旧版本文案预期）。原样运行完整 `tests/stage6-preview-startup.mjs` 为 1 pass / 1 fail，exit 1；确切错误在第 81 行，测试要求 `/1\.0 开发候选/`，真实隔离 shell 显示 `1.1 开发候选 · 未发布`。失败早于后续维护断言，不据此认定维护异常。
- 修复及验证：只将该断言更新为 `/1\.1 开发候选 · 未发布/`，没有修改脚本、产品、fixture、时限或维护断言。相同 Node `v24.19.0`、lock SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6` 下完整套件 2/2、fail/cancel/skip/todo 0、exit 0，实际完成关闭后 503、不发 cookie、私有缓存、身份读取、重新开放、零模型发送与幂等清理检查。针对该测试的 Prettier、ESLint 和 diff 检查通过；这不是新完整 CI 结果。
- 证据：原样失败和修复后完整 stdout 保存在 [baseline.log](evidence/1.1-node-preview-startup/baseline.log) 与 [fixed.log](evidence/1.1-node-preview-startup/fixed.log)。下次版本元数据变更时，搜索候选文案的固定版本断言，定向执行对应完整消费者；保留未发布标记与所有维护行为检查。

## 2026-10-16：Worker 已宣布监听但登录就绪条件未满足

- Run：[38899922257 / browser 116969345745](https://github.com/provestx/unnc-year1/actions/runs/38899922257/job/116969345745)，候选、event SHA 与 job stdout actualCheckout 均 `3f3a5b9686457258aaa70bc021f41389dbf803d7`；Node `v24.21.0`，lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。browser job 真实执行失败，非账单拦截；后续 regression 汇总 job 未启动的 billing annotation 属另一事件。
- 失败类型：本地 Worker 登录就绪探针；`stage6-focus-scope.mjs` 两场景均在 before 阶段失败，正文未执行，不计通过。此前 `stage6-maintenance.mjs` 已通过，不能替代该文件验收。
- 已读取原 artifact：`isolated-regression-browser-logs`，id `12046106478`；下载 ZIP SHA256 `ed6b4c601724a370eec96ab4568e9bd49a5d30f4b166cc67970e5bcdb58f4f8e` 与 GitHub digest 相同。`unnc-browser-KFDefh-worker.log` 仅三行启动信息，宣布 `http://127.0.0.1:37151/`；无响应状态、header、body 或请求轨迹。
- 实际源码：该 SHA fixture.mjs 使用 `http://localhost:37151/auth/login` 探测，Worker 绑定 `127.0.0.1`。最终异常是探针收到 response 后主动抛出的 `Worker login is not ready`，说明最后一次请求的 status=200、X-Workbench-Version、正文“进入工作台”至少一项不满足；不是最终一次 fetch 连接异常。保留日志不足以证明请求未到 Worker，也不足以判定 IPv6、端口占用、503 或 SynchronousFetcher 是本例根因。
- 修复与验证状态：未重跑旧 CI，未放宽 200/header/正文断言或增加 timeout；根因仍待针对响应证据定位。已向 fixture/runtime 负责人传递原始事实，需在现有诊断改动中记录实际 probe/runtime origin、最后响应 status、白名单 header/body 条件及 fetch 错误类别。
- 下次最小检查：先在新的最终源码与 CI 成本策略下定向验收完整受影响文件；读取响应证据后才决定最小修复，并保留真实 child 状态与原有断言。不以 localhost/127.0.0.1 差异直接认定 IPv6，也不把其它场景或成功复跑写为根因已消除。

## 2026-10-14：材料生命周期恢复场景的原件 metadata 503

- Run：[38507326002](https://github.com/provestx/unnc-year1/actions/runs/38507326002)，source/candidate、event SHA 与日志中的 actual checkout 均 `7b55698d5e6e035169ddc54fa0855ab80cb51ec2`；Node `v24.21.0`，lock SHA `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。最终完整 CI failure：browser job `115667699973` failure，Node job `115667699840` success（文档 3/3、runtime 207/207、130 选择文件的 Node 2189/2189，fail/cancel/skip/todo 均 0；真实 child status 0、signal/spawnError null）。类型、格式及浏览器 Worker build 通过，lint 31 warnings / 0 errors；两个生产 job skipped。Node log SHA256 `4be04c785558d0fc75f40551b454e3d80b7b8d8aa277c0ed9e53f1ba32c07355`。
- 类型：代码／测试设置（HTTP 503），根因待查。根协调器已取得原始 browser job stdout：`tests/browser/stage6-material-lifecycle-recovery.mjs` 第 5 场景在第 702 行调用 upload helper，第 209 行严格状态断言实际 `503 !== 200`；该文件 5 项中 4 pass / 1 fail，cancel / skip / todo 均 0，真实 child status 1、signal / spawnError 均 null。浏览器选择 29 文件、实际执行 27 个唯一文件，26 文件 child 成功；最后两文件 `stage6-private-recovery.mjs`、`stage7-material-integration.mjs` 未执行，不计 pass。前阶段 descriptor 重挂用例本轮已通过。
- 已确认与待查：本次使用实际 React build 与 D1 synthetic 场景，已经显示「入库已确认」后，GET `/api/local/v2/materials/preview?materialVersionId=<UUID>` 原件 metadata 返回 503；不是 POST upload 或 GET original 下载失败，正式 409 恢复逻辑尚未开始。第 5 场景只注入本人 GET trash 网络 abort，未直接 mock preview。clean pending 本身不能放行 metadata 503；503 的服务端条件或 fixture 触发原因仍未知，不能直接归因 locator、环境版本差异或生产资源，也不能把 200 期望改成接受 503。
- 证据边界：已读的是 job stdout 及其中 `/tmp` 诊断路径，尚未读取 CI 原件诊断 JSON。provenance artifact metadata `11868243733`（digest 前缀 `2e157d…`）和 failure-log artifact metadata `11868204056`（digest 前缀 `550c…`）已可得；这些不是 artifact contents。先前 ZIP 读取遇 HTTP 403，本轮没有再下载/尝试这些 ZIP，不绕过限制，不据 metadata 声称已检查诊断正文或完整产物；不重试受阻的独立审计。原始 browser job log SHA256 `5bae9d5af970a025bc18843321eb35e8c4f6d22d5b5c68a434fab946f906f8de`，原始 CI 与原样复现的 17 个成员已逐 bytes/hash 归档到根目录 `docs/evidence/phase12-first-ci/index.json` 与 `raw.tar.gz`。
- 复现及诊断缺口：独立 clean `7b55698…` 原完整五场景一次 5/5 pass、0 fail/cancel/skip，真实 child exit0/signal/spawnError null，源码/config/实际安装依赖、Node binary、Chromium ELF/workerd 指纹前后稳定，另记录 15 个实际 API/harness 构建 hash。原 log SHA256 `143f8867231422c8b893fa56d29f3f9af27b20cb7446e521840bb735a5b7b40a`。本地 Node24.19/Chromium151 与 CI 环境区别保留；本地没有失败 JSON，不能由该 pass 宣称 CI503 已修复。现有 helper 在严格 200 assert 之后才记录 observed JSON，503 时 metadata=null，诊断丢失响应 status/公开 error code；已补非敏感响应证据并直接输出 stdout，原本地 artifact 的 metadata/UI/error 保留；stdout 只白名单公开字段与三种固定 preview503 类别，body 捕获受原 deadline 限制。原 200/私有性/恢复/幂等断言及原 10s/120s 预算保留。冻结 `f9177dcabfadb9dce5eea632ad5a5ae985e7b9ee` 的完整五场景一次 5/5、真实 child exit0/signal/spawnError null，source/config/deps 前后稳定；原 log SHA256 `45a2218d05462b78d622bcbee9de55c044a68959cf805a3ff209963f515d5b6f`。这验证诊断兼容，未取得原 CI503 内部原因。
- 受控诊断验证：同一冻结 source 的两份临时单场景副本分别返回 JSON503 与 preview text503，都保留 `503 !== 200` 严格失败、真实 child exit1/signal/spawnError null；stdout 区分公开 UNAVAILABLE envelope 与 preview_unavailable 类别，未输出 cookie/CSRF/额外 JSON 字段。它们是预期失败的诊断实验，不计正式场景通过，也不说明原 CI 错误属于哪一层。原始副本、before/after、日志、真实 child 结果和正式5/5证据保存于根 `docs/evidence/phase12-preview-diagnostics/`。
- 后续候选终态：[CI38511926307](https://github.com/provestx/unnc-year1/actions/runs/38511926307) 在 `2026-10-14T04:48:04Z` 完整 success；actual checkout/event/source 均 `ea90b0f367e137ddb91467d3d4bdd8ebfdca8039`，同 lock 与 Node24.21。文档3/runtime207、130选择文件 Node2189/2189，真实child0、fail/cancel/skip/todo0；类型/格式/Worker build通过，lint31warning0error；浏览器29选择29实际唯一文件全部child0，10个Node footer与19个custom脚本，不伪造统一assertion总数或custom skip计数。原失败五场景及最后两文件本轮通过，生产tail两skipped。未输出新的503诊断，故原间歇503内部原因仍未知，不能由本轮成功宣称根因消除。原日志与实际metadata逐bytes/hash保存在根 `docs/evidence/phase13-ea90-ci/`；ZIPcontents仍未读取，也未重试独立审计。
- 下次最小检查：先从完整受影响文件取得失败请求的确切 route/status 与脱敏错误、实际 fixture/故障注入条件和执行轨迹，区分预期恢复故障与 upload 前置失败；确认原因后只做最小修复，保留原 200、私有性、恢复与幂等断言及 timeout，在干净新 SHA 上完整验收该文件并登记真实 child 结果。Node/完整 CI 终态与已执行范围已补齐；后续只对新增脱敏诊断进行必要验证和 CI，按实际错误层定位，不以成功复跑证明未知原因消失，不删断言或 skip。

## 2026-10-14：descriptor 重挂与脱离节点的背景色读取

- Run：[38497615338](https://github.com/provestx/unnc-year1/actions/runs/38497615338)，event 与日志中的 actual checkout 均 `62add53fdb456a910517faf42bee2b3bffdd53aa`，Node `v24.21.0`，lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。文档 3/3、runtime 207/207、Node 全回归 2061/2061 通过，类型/lint/格式/构建通过；Node lint 31 warnings / 0 errors，不能写成无 warning。
- 浏览器 29 文件选择、21 实际执行，前 20 文件通过；第 21 `tests/browser/stage2-joint-preview.mjs` 2 场景中 1 pass / 1 fail，剩余 8 未执行。真实 failing child exitCode 1，signal/spawnError null；两个生产 job skipped。失败在第一个上传确认场景第 52 行：贡献者已可见且显示 `Alice_Demo`，但 `getComputedStyle(el).backgroundColor` 得到空字符串，严格期望 `rgb(255, 243, 206)`。
- 受控定位：exact `62add53…` 的原完整文件本地 2/2 通过，不能证明 CI 问题消失。临时诊断副本只暂停真实 D1 metadata 200：旧 badge 原先 connected=true / color=`rgb(255, 243, 206)`；放行 descriptor 后，旧 handle connected=false / color='' / rects=0，当前节点 connected=true / color 仍为正确 RGB / rects=1。副本两完整场景 2/2，含原 Bob 隔离和确认断言；源码/config/deps 稳定，实际生成的六个 API/harness 文件有独立 hash。此实验证明同一空值的产生机制；原 CI 没有 node 轨迹，不声称取得其瞬时节点直接证据。
- 修复：保留产品 `personalOriginal` descriptor key 与私有 eligibility/questions 的重置；测试增加真实 metadata 暂存→释放→旧节点脱离的受控覆盖，在同一 DOM 回合 query 当前连接且可见 badge 并取实际非空颜色，仍以原严格 RGB 断言判定。不会轮询到“任意最终正确值”来掩盖错误颜色，也不更改 20s 草稿/默认 30s 等待、不删除后续账号隔离/零私有任务/正文错误断言。诊断原始证据在根目录 `docs/evidence/stage11-badge-diagnostic/index.json`；修复后完整文件需新 SHA 定向验收，再运行必要 CI。
- 原始 job 日志与准确 SHA/已执行范围在根目录 `docs/evidence/stage10-first-ci/index.json`。GitHub connector 返回 provenance artifact 下载引用，但本执行环境读取 ZIP 返回 HTTP 403，暂未核对 artifact 内 before/after/依赖内容；不将远端 metadata 或日志中的 artifact hash 冒充已经读取的完整产物。没有改凭据。
- 下次最小检查：异步 server descriptor 会替换组件时，定位器的等待、正文读取和 computed-style 读取是分开的 DOM 观察，需定向验证元素连接及作用域。代码/测试修复必须以受控证据说明，不能用 Node 通过替代浏览器，也不能盲目重跑整套或跳过最后账号隔离步骤。修复及定向验收后再按既有授权运行必要 CI。
- 定向验收：新冻结 `2a0ade947b93d93f9c3a5e074e30d5325169f67b`，完整原文件 2/2、fail / skip / cancel 0，actual browser child exitCode 0 / signal null / spawnError null，无 timeout；源码、配置、全部实际安装 package manifests、Node binary、scoped esbuild / workerd 与 Chromium launcher + ELF 前后稳定。实际生成六个 API/harness 文件分别记录 hash；局部 lint / format 工具 exit0。新证据在根目录 `docs/evidence/stage11-badge-fixed/index.json`，不能转写为尚未完成的新完整 CI。

# CI 经验记录

执行要求见根目录 [AGENTS.md](../../../AGENTS.md) 基本规则第 16 条。本页保存案例及证据，同类问题更新原条目。失败类型使用“工作流未启动／依赖或环境／代码或测试／部署验证”，有多层问题时分开说明。每条包含 run、候选及实际 checkout SHA、确认与待查事实、修复、验证、下次最小检查。历史通过只在 SHA、配置、依赖适用时复用；修改影响到的验证仍须执行。

## 2026-10-13：新增测试未通过格式检查

- Run：[38346312967](https://github.com/provestx/unnc-year1/actions/runs/38346312967)。候选 `70e4792906834744b6bb89fb7e5fa9be8c740e41`，实际 PR 合成 checkout `a215f48c3103f940ace6d9fda99ac46b19ecc624`。
- 类型：代码／测试（格式约束）。已确认：Node 24.21.0、npm 11.19.0，安装成功后 `format:check` 报告 `tests/stage7-ai-cost-seams.mjs`、`tests/stage7-capture-binding.mjs` 格式问题并退出 1。未取得业务测试失败证据。
- 修复及验证：按现有 Prettier 修正格式；更正候选 `7f31dd6614305c83f1a3eaa032f7e01f82e0b27f` 的 [38347086303](https://github.com/provestx/unnc-year1/actions/runs/38347086303) 格式成功，实际 checkout `d96b22448371b2579ee6be93df148d4327ec836b`。这仅证明该次格式检查通过。
- 证据：复用 [P1 复盘](stage6-p1-release-repair.md)、[来源索引](evidence/stage6-p1-release-repair.json)、[原失败日志](evidence/stage6-p1-release-repair/pr22-original-format-failure-excerpt.log)及[更正日志](evidence/stage6-p1-release-repair/pr22-corrected-format-remote-excerpt.log)。
- 下次最小检查：使用锁定依赖，在应用目录对新改测试运行现有 Prettier `--check`；formatter、配置或检查 glob 变化时执行 `npm run format:check` 的完整范围。新增测试同样受格式约束，检查不得删断言或 skip。

## 2026-10-13：回归工作流没有创建 job

- Run：[38351646955](https://github.com/provestx/unnc-year1/actions/runs/38351646955)，候选 `ba280722127c29f448bbf7eea32c4d9d903b9383`，时间 `2026-10-13T05:29:29Z`，来自本次集成分支 push。父对话已读 jobs 为空数组、持续时间为零，实际 checkout 无 job 可证明。这是未执行回归，不能记作测试失败或通过。
- 后续同类 run：[38351648150](https://github.com/provestx/unnc-year1/actions/runs/38351648150)，候选 `2c4d6471cebd2eb2d61cca688692c4bf187cd4aa`，时间 `2026-10-13T05:29:30Z`，已取得 `completed/failure`，已只读核对 jobs 为空数组。[38351650131](https://github.com/provestx/unnc-year1/actions/runs/38351650131) 在 `05:30:24Z` 的成功仅为格式结果。
- 类型：工作流未启动。已确认静态缺陷：`.github/workflows/workbench-regression.yml` 在 job 级 `env.STUDY_ROOT` 使用 `${{ runner.temp }}`；[GitHub 官方 context availability 表](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability)规定该位置不支持 `runner` context，step 级 env 支持。YAML 语法检查通过不能证明 GitHub expression 合法。该缺陷足以阻止 job 创建。
- 待查：尚未取得上述 run 的 GitHub 校验 annotation，不能把静态缺陷直接写成这两个服务端事件的已证实根因。
- 修复及验证：集成负责人删除 job 级 `env.STUDY_ROOT`，把含 `runner.temp` 的值放入 setup-node 后的 step 级 `env.REGRESSION_STUDY_ROOT`，再通过 `GITHUB_ENV` 设置后续步骤的 `STUDY_ROOT`。用户于北京时间 15:30 批准 `31630e95fa5efa979fe771155ddd7caa5de5a85c`；[38363321863](https://github.com/provestx/unnc-year1/actions/runs/38363321863) 已创建 job，该配置步骤成功。完整回归在另一 preflight 失败，见下条，不能记作整套通过。
- 2026-10-16 同类复发：发布三工作流的 job 级 `env.RELEASE_BACKUP_DIR` 再次误用 `runner.temp`。GitHub 真实页面 annotation 分别明确 `publish-site.yml` 第24行、`owner-operation.yml` 第22行、`emergency-rollback.yml` 第17行：`Unrecognized named-value: runner`（表达式 `runner.temp`）；这次已取得服务端错误证据。候选/event 为 `ac5be5ce7455b51b101c4ccfee227db3c461dcbf` 的 [publish 38897804118](https://github.com/provestx/unnc-year1/actions/runs/38897804118)、[owner 38897802943](https://github.com/provestx/unnc-year1/actions/runs/38897802943)、[emergency 38897805325](https://github.com/provestx/unnc-year1/actions/runs/38897805325)，以及后续 `fef2d9979b85b9ae88eb4066cb0bfa0e5464d640` 的 [publish 38897944109](https://github.com/provestx/unnc-year1/actions/runs/38897944109)、[owner 38897946761](https://github.com/provestx/unnc-year1/actions/runs/38897946761)、[emergency 38897945571](https://github.com/provestx/unnc-year1/actions/runs/38897945571)，API 逐一回读均为 push/completed/failure、`jobs=[]`；没有 checkout，不是测试失败，也没有任何生产操作。
- 本次修复：三处目录表达式移到 setup-node 后的 step 级 `env.RELEASE_BACKUP_PATH`，通过 `GITHUB_ENV` 设置后续步骤所用的 `RELEASE_BACKUP_DIR`；artifact step 的 runner.temp 本就在允许位置。没有为验证而 dispatch 发布/owner/紧急恢复。YAML formatter 通过只代表格式，不再当作 GitHub workflow 可运行证据；修复前同一 actionlint 1.7.12 对三文件分别复现 `context runner is not allowed here`（退出1）；修复后三文件表达式语义检查退出0（`-shellcheck= -pyflakes=`，只关闭外部脚本检查，保留工作流/表达式校验）。官方 arm64 下载包 SHA256 `aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f`；修复后的远端解析与回归结果将在实际新 SHA 上另补。此前本地25/25不覆盖 GitHub 表达式作用域，因此不能作为这些零 job 的成功证据。
- 下次最小检查：按 GitHub 官方 context availability 表检查修改过的表达式位置，并以 expression-aware workflow 校验补充 YAML 语法检查；获准执行后核对 jobs、实际 checkout、退出状态及产物。零 job 不复用为任何代码验证。

## 2026-10-13：发布脚本预检的关闭期望及总预算中止

- Run：[38363321863](https://github.com/provestx/unnc-year1/actions/runs/38363321863)，push 候选、event SHA 和实际 checkout 均为 `31630e95fa5efa979fe771155ddd7caa5de5a85c`，北京时间 15:32:40 开始、15:33:23 失败结束。这是用户 15:30 明确批准后的唯一候选推送，没有 dispatch 或重跑。Node 24.21.0、npm 11.19.0，锁 hash `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`，安装成功；文档 preflight 3/3，通过。
- 类型：代码／测试。runtime preflight 207 项，204 pass、3 fail、0 skipped/cancelled，退出 1；Node 全回归、类型、lint、构建和浏览器步骤未执行。并行 [38363326802](https://github.com/provestx/unnc-year1/actions/runs/38363326802) 格式成功，仅为格式结果。模型容量中断不属于本次 CI 失败。
- 已确认：两条 `local-study-website-policy` 断言仍期待旧的候选基线校验消息，而 P1 修复后的默认发布入口先报 `Reviewed staged build verifier unavailable; release closed`。更新这两条关闭期望和测试名称，保留非零退出、禁止网络及无构建/文件副作用断言；不开放 loader。
- 已确认：公共版本轮询把剩余时间取整后供应给请求 signal，signal 因整个剩余预算中止后，原逻辑仍可按瞬时 `now() < deadline` 进入重试。CI 的 stalled fetch 计数为 2，原断言为 1；固定边界时钟的本地探针在旧源码上确定性复现 16 次请求。CI 未记录精确浮点时钟值，不把调度细节写成已实测事实。
- 最小修复：区分耗用整个剩余预算的 signal 和较短的单次请求 signal；前者 abort 后立即耗尽失败，fetch 和 body 两条路径均处理，后者仍按既有规则重试。原 `calls === 1` 断言保留，通过边界时钟使其确定，不增加超时、不删断言、不 skip。生产绑定、资源、凭据、模型和迁移范围不变。
- 验证：确定性旧源码探针失败及初步定向修复 4/4 日志已保留；冻结源码 `ef6dd09c2a2b59c8d2fcf825a23ec4e4b5f00407` 的完整受影响 runtime preflight 207/207、0 skipped/cancelled，变更文件 lint/格式均退出 0。精确命令、配置、依赖和退出证据见[本次复盘](stage7-final-ci-repair.md)及[来源索引](evidence/stage7-final-ci.json)。用户后续批准 `7d173237edabbda5098093d86017151cf62fe965`，其远端 runtime preflight 也为 207/207；完整 Node 的另一失败见下条。
- 下次最小检查：发布入口的关闭阶段变化时，定向追踪相关 CLI 期望及副作用断言；超时策略变化时，检查总预算中止、短请求重试和 body 停滞三个边界，再执行既有 `test:release-runtime`。禁止以旧源码的 pass 跳过本次受影响验证，也不为新期望恢复危险的发布入口。

## 2026-10-13：旧契约断言及恢复故障触发条件漂移

- Run：[38365714390](https://github.com/provestx/unnc-year1/actions/runs/38365714390)，候选、event SHA 和实际 checkout 均为 `7d173237edabbda5098093d86017151cf62fe965`。用户批准后的唯一 push，未 dispatch 或重跑；北京时间 15:54:40 开始、16:07:09 失败结束。
- 类型：代码／测试。文档 3/3、runtime preflight 207/207 通过。完整 Node 实际选择 105 个 root/preflight 文件，1749 项中 1745 pass、4 fail、0 cancelled/skipped，退出 1，无实际 signal 或 spawn error。日志里的 SIGTERM、ETIMEDOUT 为 runner 单元测试的明确模拟，不能写作 CI 超时。类型、lint、构建和浏览器未执行。
- 已确认：`stage2-contracts` 仍将 additive revision 断言为 4，而当前共享契约为 6；v1 请求和五格式验证未失败。只更新精确 revision 及测试名称，保留格式和拒绝额外权限字段的断言。
- 已确认：`stage2-joint-runtime` 的 SQLite 和 D1 两项 outbox 场景用 `reconcile()`，其默认参数为 `dryRun=true`；该模式按设计不派发，丢失队列后的 `sent[0]` 因而不存在。修正为显式 `reconcile(false)`，保留 parse/draft 丢失恢复、无正式任务及完成后不重复派发断言，不开放生产入口。
- 已确认：`stage2-review-recovery` 的故障注入绑定旧 SELECT 字段前缀，新增 `intake_id` 后未触发。现在按 operation 表的 SELECT 匹配，并断言提交响应丢失、恢复读失败都实际发生；保留 503、原件留存及相同操作重试恢复断言，不将实际 200 解释为恢复代码缺陷。
- 修复及验证：源码冻结点 `8759a91d6f8ce212ccb7a0324559d14d3993ec05` 的三个完整受影响文件 33/33、0 fail/cancelled/skipped，直接子进程退出 0、signal/spawn error 均为空；三个文件的 lint/格式均退出 0。前后 clean SHA、源码/工作流/依赖 hash 均稳定；本地 Node 24.19.0 与 CI 24.21.0 的区别明确保留，不写作远端验收通过。[复盘](stage7-final-ci-node-repair.md)及[来源索引](evidence/stage7-final-ci-node-repair.json)保存日志、精确命令及配置。下一次完整 CI 仍须针对新的最终交付 SHA 获得批准。
- 下次最小检查：共享 revision、dry-run 默认值或 operation 查询投影变化时，定向追踪测试期望及模拟触发条件；恢复模拟必须断言注入实际执行，再验证原业务结果。保留全套选择器和全部原断言，不删测试、不 skip、不增加超时。

## 2026-10-13：旧 UI 身份入口与会话遮盖回归

- Run：[38368460901](https://github.com/provestx/unnc-year1/actions/runs/38368460901)，获批候选、event SHA 和实际 checkout 均为 `b2266063d92130583b148bd34bd48c15842de49e`，北京时间 16:19:21–16:32:35。文档 3/3、runtime 207/207、105 文件 Node 1749/1749、类型/lint/格式/Worker 构建通过；浏览器选择 29 文件，实际先四文件通过，第五文件 `practice-prompt-once` 的十场景中九场景通过、一场景失败，余 24 文件未执行。失败为普通账号投影等待隐藏文字超过原 8000ms，实际 child status=1、signal/spawn error 为空；不能写作整套超时或环境故障。
- 新确认原因：该纯 UI 合成场景把旧 admin 的 role 改为 user，却保留非 UUID `legacy:admin`，没有匹配新增的 `/api/local/v2/me` 校验；session 隐私门禁按设计隐藏未确认身份的页面。文字元素只有一个，不是重复元素导致 `.first()` 选错。统一三处合成 account 身份为同一 UUID，并补严格无 capability 的只读 v2 身份；断言新增校验真实发生、账号 banner 正确可见，保留原文字可见、练习禁用、零写、零弹框、无离开保护及 8000ms 预算，运行门禁不改。
- 本轮最小验证：冻结点 `7027c6886d72caea37891bf686147766097d31c1` 的准确 Worker 构建及完整 prompt 十场景 10/10，通过；lint/格式通过，clean SHA、配置、依赖及实际构建 hash 已保留。继续前置本轮未执行的四个相关旧 root 功能文件，account-preview 和 session-revalidation 另复现 data/auth 200、v2/me 503 导致 hidden；不是 locator 重复或请求时间不够。
- 新确认入口缺口：本地 `scripts/account-preview.mjs` 没有安装完整 Stage2 runtime，却仍启动要求 v2 身份的新版前端。最小修复只在隔离目录生成只读兼容 wrapper，通过原 Worker `/auth/me` 的实际 cookie/D1 认证确认普通 UUID 用户，返回空 capabilities 及 disabled model mode；其它路径/方法仍走原 Worker。新增真实合成会话、失效 cookie 拒绝、旧 admin 不转 UUID 身份的断言，保留原所有写入拒绝及隔离断言。未安装完整 authority/runtime、不改生产门禁或迁移。修复后的四文件最终完整结果见下文；不把中途 partial 通过作为最终验收。
- 下次最小检查补充：前端 account 角色或可信会话校验变化时，核对所有该场景的合成 auth/data/v2 身份一致、校验真实执行及其本地预览入口，不能只追组件 mock。当前定向检查 19 个 browser 候选，确认其它完整 root UI 的四处投影已有同一 UUID/token/v2 bridge；没有将未执行的 24 个文件计作 pass。新候选推送及下一次完整 CI 仍需批准，不以旧页面局部投影绕过新门禁。
- 有限前置还发现真实焦点恢复缺陷，未按旧断言漂移处理：任务标题排序探针在真实 v2/me 200 被暂缓时，记录 h1 聚焦发生在 inert/hidden 门禁内，解除后未重试；同账号 PDF 恢复诊断记录输入框在解除瞬间仍 hidden、约 17ms 后可见，但没有恢复聚焦。原焦点断言保留。修复将任务标题的首次聚焦绑定当前验证就绪，已聚焦内容不因后台重查抢焦点；已保存焦点在可见后再恢复，保留待恢复引用并按新验证、销毁或用户的新焦点取消，历史标签在恢复后同步焦点。
- 课程历史第十场景实际等待公共 screen 耗尽 15s 预算后才放行 auth，最后等解除门禁超时。最初按现有“后台验证仅有 sr-only 状态”处理为旧前置并补门禁等待；完整 session-revalidation 随后第六场景确认这一判断不完整：已确认账号进入重查仍必须隐藏私有内容并显示公共状态，原隐私/零写/草稿断言有效。现在修正实际遮盖行为，history 保留原 screen 等待并增加门禁检查，不将展示回归归咎测试。原 20s/15s/180s 均保留。
- 账号请求白名单精确增加三个新只读 GET 路径，并新增必须 GET 的约束，仍拒绝未知路径和写请求。增加身份晚于正文的受控回归，所有旧场景保留。`d4d4c3e` 已取得 accounts20、prompt10、details15、history14、site8 完整通过及类型/lint/格式/准确构建；session 前五场景（含原 PDF 焦点）通过，但第六 pending screen 失败、第七未执行。因此这些结果不能记为完整会话或新最终候选通过。最终源码验证见下文，保留此中间失败边界。
- 最终本地冻结点 `913334a939239810ce1965b25fc554fc398065d3`：非增量类型、九个变更文件 lint/格式、准确 Worker 构建及 preparation 全退出 0；prepared 85 文件 hash `cadab9759c47c4c5505089a32a381458a7801f3537e1e5023dc522191250d502`。八个完整浏览器文件账号20、prompt10、导航12、保护13、会话7、详情15、历史14、站点8，共99/99；材料恢复5/5 TAP及集成1/1 TAP（内部三场景）通过；补验同一根页面pending/focus相交的工作区4、焦点范围2、草稿退出3、私有恢复4，共13/13 TAP，最终十四个完整文件全部终态。无筛选、skip、延时增加；实际 child exit0/signal及spawn error为空，前后 clean/source/config/deps 稳定。多数Chromium前后hash为启动器，ELF有独立事后补读；最后draft/private两lane额外捕获ELF前后hash，覆盖边界保留。完整命令、失败及修复后的日志、来源和环境边界见[本轮复盘](stage7-final-ci-browser-repair.md)和[不可变证据索引](evidence/stage7-final-ci-browser-repair.json)。
- 连续漏检范围已有限核对：原前置是十文件57项及五个旧模型文件中的15项 name-pattern，不是所有消费者；选择器通过不是实际执行通过。此次补足旧 auth/data/v2投影、本地preview入口及其五个直接浏览器消费者、身份晚于正文/焦点和原pending隐私路径。先前对history的旧前置解释由完整session第六场景纠正。CI与本地Node/npm/Chromium实际不同，但不把差异写成本轮已确认原因；CI安装/构建artifact二进制contents尚未取回。不得将第三CI的207/1749或本次十四个定向文件转记为新候选全套通过。下一次push/CI仍待新SHA明确批准，原件间歇超时及生产门槛保留。

## 2026-10-13：原件入口文案的旧恢复定位器

- Run：[38380879063](https://github.com/provestx/unnc-year1/actions/runs/38380879063)，唯一获批push；候选、event及实际checkout均为 `7ef94808f9cf266deeff35c3f40228ff4d2c3641`，北京时间18:04:43–18:30:37。文档3/3、runtime207/207、105文件Node1749/1749、类型/lint/格式/Worker构建通过。浏览器29选择，实际22执行：前21文件通过，第22 `stage2-review-recovery` 两项中1pass/1fail，剩余7未执行，生产两个job skipped。
- 类型：代码／测试。确切失败为首个P1/P2恢复场景在108行等待旧exact link文案“本人原件（可能含笔记，仅本人）”可见，超过原30000ms；实际child status1、signal/spawn error为空，不是job或整个browser文件超时。此前对象保留、恢复新UUID、旧编辑副本、确认一次及task/revision匹配、正式任务count1的原断言均已执行通过。
- 已确认静态缺口：当前 `app/materials/material-preview.tsx` 链接文案是“我的私人原件”；原件仍要求确切version/receipt与服务端descriptor绑定。旧文案定向追踪在对应app/materials/lib/materials及tests/browser范围仅此一处；未发现defaultpreview缺少material-preview adapter的证据。本地完整修复验收已读取新链接并验证与恢复收据绑定的私有原件200、private/no-store及原字节一致，见下文。
- 前置漏项：上轮14文件围绕可信root会话和恢复调用，未覆盖该独立Stage2恢复文件；也未把原件文案变更追到此最后一条浏览器断言。29文件覆盖矩阵按本轮实际CI与绑定当前源码的本地结果补齐，旧pass不冒充本候选。当前修复、未覆盖检查及证明已补齐，见下文。用户后续明确取消逐轮push/CI批准要求：具备修复和针对性证据后直接继续，失败仍必须复盘；生产及平台拒绝门槛不改变。
- 修复及验证：冻结 `d952a954801c46b45cab2767c2f8f8d7dad83fca` 的完整review2/2、维护恢复1/1、变更测试lint/格式全exit0，clean source/config/deps/真实ELF前后稳定。仅更新当前exact链接名称并新增同源originalId/收据、preferred、200/private-no-store/原PDF字节断言，所有旧恢复断言与原timeout保留。产品/fixture/锁/工作流不变；不重复已经在当前CI执行通过的21消费者。29矩阵先确认并集27，补这两完整文件后才有当前源码来源齐全的29文件证据，但仍不等于新CI全通过。完整[本轮复盘](stage7-ci-fourth-repair.md)及[来源索引](evidence/stage7-ci-fourth-repair.json)已记录。
- 下次最小检查：UI入口名称/位置改变时，沿实际组件→调用→mock→断言追踪精确定位器，并保留其原业务保证；恢复入口断言需验证收据及真实原件内容，不能只等成功文案。提交前覆盖矩阵对照完整selector区分实际执行、旧SHA、当前绑定本地结果和真正缺口，缺口完整文件补验。配置/依赖或业务代码变更会使相应复用失效，不能用并集结果替代下一次完整CI。

## 2026-10-15：S4 合入 PR27 前的本地预跑（S5-a）

- Run：未推送的本地预跑，候选 S4 `5d9fddbffef84c1bcd226c722108ab21776528a2`（源码 `fce9c95`），对照 PR27 `ae92635e7751f77fbbbc4bc304126250f8ea195c`；Node 24.22.0，Linux 云端容器。PR27 自 `160f3ce` 起提交均带 `[skip ci]`，此前没有远端完整回归。
- 类型：代码／测试 14 项（S4 引入）；代码／测试 2 项（PR27 `160f3ce` 引入）；依赖或环境 22 项（仅本地）。
- 已确认（S4 引入）：旧 grader 改走单表日额度账本后，`stale-grading-claim`、`audit-backend` 的合成库没有 0012 表、D1 batch 和空 `platform-ai-budget-v2` 状态，返回 `no such table: ai_daily_usage`／502；`phase15-production-bootstrap` 完整上传识别同样缺空池，账本按设计关闭，模型零发送，且仍断言旧池 reservation，与已批准的“上传只写单表”不符；C 类冻结的备份投影 `stage8-6264621` 只覆盖 0006–0011，`stage9-production-backup-projection`、`stage10-legacy-assets-producer` 的合成库却经 `reviewedMigrationSteps()` 带上 0012，得到 `CAPTURE_INCOMPLETE`。
- 已确认（PR27 原有，未在本轮修改）：`cloud-migration` 仍按字面文件名要求 `migrate-cloud.mjs` 与 `account-preview.mjs` 包含 0006+，而迁移器改为经 `reviewedMigrationSteps()` 读取；`regression-selectors` 的发布工作流锁未包含 `approve_1_0_bindings` 输入。前者涉及本地预览是否加载 0006+，后者是发布授权，均交负责人和用户决定。
- 已确认（环境）：`stage8-reviewed-release-file-ports` 22 项在只有 node、没有同目录 npm 的临时 Node 24 下 `spawn …/npm ENOENT`；补齐同目录 npm 后 22/22 通过，与源码无关。
- 修复：只改测试，产品代码不变（普通 1083＋登记 5＝1088）。三个旧批改/上传测试补 0012、D1 batch 与空池（注明生产缺失仍关闭）；上传测试改断言单表 settled 712、旧池保持空；迟到批改的模型调用期望由 2 改为 1（同一 attempt 的重放不再二次付费，原“返回新 Review、不改新结果”断言保留）；两个 C 类测试把合成库固定在其 0006–0011 配置，不改冻结模块。
- 验证：受影响文件 stale 4/4、audit-backend 14/14、phase15 25/25、backup-projection 16/16、stage10 41/41、file-ports 22/22；完整 Node 回归复跑结果见本次提交说明。不把本地结果写作远端 CI 通过。
- 后续处理（2026-10-15，用户决定）：CI [run 38682154539](https://github.com/provestx/unnc-year1/actions/runs/38682154539)（`edfff8f`）Node 2381 项中 2379 通过，仅剩上述两项 PR27 原有失败；浏览器停在 `practice-prompt-once`，其“无练习权限的普通账号仍显示不可用提示”断言揭示 S4 真实界面缺口：缺 `own:learning:*` 时练习页既无面板也无提示。用户批准普通产品上限放宽到 1095，`a96988a` 以 `canUsePrivateLearning` 二选一显示（普通 1092＋登记 5），原断言不改即通过。`cloud-migration`：0006+ 改为断言登记在 `ORDERED_REVIEW_MIGRATIONS` 且迁移器经 `reviewedMigrationSteps()` 执行；本地 `account-preview.mjs` 按设计只读、不授予权限、不组装 Stage 2 运行时，故断言它不加载 0006+，0001–0005 原断言保留。`regression-selectors` 的发布开关已获用户批准，交 Codex 按原基线逐字追加。本地浏览器 `multiuser-accounts`、`session-revalidation` 的 PDF 文字层断言在 `ae92635` 同环境同样失败，判为本地 Chromium 环境，以 CI 实际执行为准。
- 下次最小检查：新增迁移或更换财务权威时，用 `rg` 追踪所有自建合成库的测试（schema.sql／迁移清单／`reviewedMigrationSteps`）及旧权威断言，按受影响文件整组复跑；带 `[skip ci]` 的提交在冻结前必须补一次完整回归；本地 Node 版本切换要连同 npm 一起，避免把环境缺失误判为代码失败。处理结果：2026-10-15按用户批准，在c715010之上仅按8d4cb19原基线精确补齐Node选择器与160f3ce绑定开关期望，regression-selectors 11/11及该文件ESLint／Prettier检查通过，工作流与cloud-migration均未改。


## 2026-10-15：G1 发布接线后的旧无参断言

- Run：[38704588606](https://github.com/provestx/unnc-year1/actions/runs/38704588606)，候选、event 与 Node 实际 checkout 均 `c3453552356fe57feef885869e29ade936974dc4`（本轮读取 job 116320726195 checkout 输出确认）；08:38:29 UTC 完整 failure。Node 2389 项中 2388 pass、1 fail；browser job 116320726649 同样失败，不能用 Node 局部修复认定全套通过，两个生产 job skipped。
- 类型：代码／测试。Node 唯一失败为 `tests/cloud-migration.mjs:95` 仍要求无参 `migrateBeforeDeploy()` 紧邻 deploy；G1 已合法接为同一已审 factory 端口。修复保留非破坏 schema 断言，并分别要求 code-only/full 两分支传 `await reviewedStage2ForPublish()` 后紧接 deploy，额外约束调用总数恰为2，不删除部署先迁移保障。
- browser 根因：`stage2-review-recovery` 的 async `waitForFunction` predicate 返回 Promise，当前 Playwright 先以其truthy结束轮询，最终false仍返回handle；测试又未断言handle，故未真正等待administrator，不能据此认定产品授权错。按用户16:42批准，仅测试等待精准任命POST的200及匹配operation/target/administrator/hash回执，再显式GET断言administrator；保留DB两条授权及普通账号隔离全部断言。
- 本提交受影响本地验证：`node --test tests/cloud-migration.mjs tests/stage8-production-migrations.mjs` 59/59；完整真实 `node --test tests/browser/stage2-review-recovery.mjs` 2/2（13.68秒）；两变更测试ESLint／Prettier通过，产品权限净增0。以上不替代新候选完整CI，旧失败run未重跑。
- 下次最小检查：发布调用参数或顺序改变时，同时验证 cloud-migration 的两条实际部署路径与 stage8 的共享 query/lease、缺端口拒绝；只改旧字符串匹配不能丢掉已审端口和顺序约束。未重跑旧失败 CI；新候选的完整回归仍须对应实际 SHA。


## 2026-10-15：两阶段发布与原生 Workers redirect 的旧测试契约

- Run：[38803755851](https://github.com/provestx/unnc-year1/actions/runs/38803755851)，候选、event 与两项任务日志的 actual checkout 均 `b8c133ead0bc9359c91b1b0851249feec18580fa`，原 `codex/stage9-production-plan` 分支 push。2026-10-15 20:56:11 UTC 完整 failure；Node `v24.21.0`，lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。
- 类型：代码／测试。Node job `116659172770` 实际选择153文件，2566项中2563 pass／3 fail，cancel／skip／todo均0，真实guard status1／signal null／spawnError null／exit1。TypeScript、lint、formatting未执行，不能用提交前本地通过代称这次远端通过。Browser job `116659172343` 完整成功：29选择／29实际文件，全部child成功；其中10个报告TAP的脚本合计33/33，其余custom脚本不伪造统一断言总数。aggregate失败，两个生产job skipped。
- 已确认首个失败：`tests/regression-selectors.mjs:229` 仍整文件匹配旧 `publish-site.yml` 模板（只允许Node selector与binding opt-in）；B8尝试的stage/select入口加入显式参数、独立审批下载及内部精确租约，240行strictEqual因此失败。Claude在05:05 FIX明确否决该两阶段方向；B9的测试修正不能构成该架构获批。后续恢复9e单次工作流、唯一approve输入及原acquire/release结构，只登记受审source owner及串行完整回归所需时限的精确差异。
- 已确认另外两项根因：`tests/stage4-legacy-daily-usage.mjs:325` 原生D1发送得到UNAVAILABLE，`tests/stage9-legacy-grader-bootstrap.mjs:194` D1 reviewed-open批改实际502/UNAVAILABLE而非200；两文件fetch mock在361行／22行仍严格要求 `redirect:error`，新原生Workers transport传 `manual` 后旧断言抛错并按设计映射为UNAVAILABLE。本地原样重现了两处相同失败与技术栈，分别仅更新该行manual期望后，完整stage4 7/7、完整stage9 1/1通过，原身份拒绝、单次发送／重放、settled账本及金额预算断言均未变。没有更改产品错误处理或放宽200期望。
- 修复及验证：B9曾按stage/select契约修正selector，完整selector 11/11；与上述两个完整文件共19/19，ESLint及Prettier检查退出0。B9完整CI run [38806725285](https://github.com/provestx/unnc-year1/actions/runs/38806725285) 仅留作历史证据；即使通过也不能替代Claude对方向的否决。两项manual mock修复保留，selector恢复原单次发布基线并仅登记最小受审差异；CI实际失败证据摘要的SHA256为 `8c690ff1879054f1e2c99c20e77f744bc9df704d3663c0d5e84d8560b8cec5b4`。
- 当前边界：未重跑原失败run，未减少选择器或原预算、身份、发送次数及保留断言；GO、生产数据库／R2写入、Worker上传和部署均未执行，模型全局仍两次unknown，未新增真实调用。
- 下次最小检查：原生fetch选项或发布工作流契约变更时，在所有直接消费者中追踪 `redirect` 严格断言及整文件工作流基线，再完整验证受影响文件；仅phase15测试或独立新入口组合通过不覆盖旧stage4/stage9及全文件selector消费者。保留原错误拒绝和业务断言，不加skip或增加超时掩盖失败。


## 2026-10-15：B9 扫描 PDF 浏览器测试达到现有时限

- Run：[38806725285](https://github.com/provestx/unnc-year1/actions/runs/38806725285)，候选、event 与 browser 实际 checkout 均 `b9ebf05741cc31f117eb19e1a8c3ab82b95b96f4`。2026-10-15 21:16:53 UTC 实际 API 显示 browser job `116669379153` completed/failure；Node 当时仍在运行，尚无完整 run 结论。Node `v24.21.0`，lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。
- 已确认失败类型：浏览器测试超时。`tests/browser/stage2-intake-ui.mjs:430:3` 的 “upload-scanned preserves one private PDF upload and only the first eight rendered PNGs” 在 15001.466514ms 达到原 15000ms 时限并取消；该文件 tests9／pass8／fail0／cancelled1，外层 guard status1／exit1。29 个选择文件仅执行20个：前19个成功，此文件停止后9个未执行；不能称浏览器完整通过。
- 最终回读：run 于21:25:08 UTC completed/failure；Node job 116669378745 完整成功，153文件、2566/2566，fail／cancel／skip／todo均0，1271621.808761ms，外guard status0／signal null／spawnError null／exit0，TypeScript、Lint、Formatting全成功。aggregate job116679476418 因 NODE_RESULT=success／BROWSER_RESULT=failure 退出1，两个生产job skipped。最终摘要 SHA256 `8638d86278d5d014829f5fd037968f80ca769e0d901a0452a8dde41f9590119d`。
- 待查事实：页面等待、PDF／PNG 资源处理及运行器稳定性均未确认根因；B8 同浏览器集通过不能证明 B9 此次超时只是环境。只读保存实际日志摘要与定向排查，不增加超时、不减少断言、不重跑旧 run 来覆盖失败。Mac仅在内存替换既有浏览器路径，原15秒与完整断言的单用例1/1通过（948.921ms），不能据此证明Ubuntu CI根因；实际25项bundle依赖不含本次a/b模块，B8→B9的intake源码／测试／锁／runner字节一致。日志 UTF-8 SHA256 `0dffbcc73202a5e933571f8b0b2145a034b8e6665ba14efe6c84dc07530a2598`。
- 当前处理：B9 与 B8 共用的两阶段发布方向已被 Claude 05:05 FIX 否决；本地恢复原单次工作流，保留 manual transport 与 source owner 租约最小修复。已实际完成 transport／受影响路径60/60、完整 cloud-migration＋stage8迁移64/64、selector11/11，TypeScript／针对性 ESLint／Prettier／diff检查退出0；均不替代新候选完整 CI，也不代表扫描 PDF 超时已修复。
- 访问限制：只读CI失败附件的原动作及一次补充当前人类授权证据复核，均被自动审批拒绝（理由为超出R0范围／附件未获授权）；下载解析未执行，原文与复核记录保留在上述最终摘要。已停止该附件操作，不换渠道或间接获取。现有job日志与本地复现不足以定位CI最后等待阶段。
- 同类新候选：[38811960817](https://github.com/provestx/unnc-year1/actions/runs/38811960817)，候选、event 与 browser 实际 checkout 均 `950272191fbd91af38902782e74d3d7dac78dcf6`。browser job `116687128878` 于21:55:24 UTC在同一430行用例达到原15000ms时限（15000.944893ms），21:55:35 UTC退出1；文件9项中8 pass／1 cancelled，fail／skip／todo均0。29个选择文件实际执行20个，19个成功、该文件guard status1／signal null／spawnError null／exit1，后9个未执行。Node 24.21.0、锁hash与B9相同；Node任务此时仍运行，不预判整体结果。实际job日志SHA256 `51607557e35f2e155944b329c2c621cc0e1c713b233baa579ae19da49e1db589`；日志仍不含页面状态或最后等待点，重复出现同一超时不证明其根因。只使用既有job日志继续定位，不增加时限、不重跑旧run、不取已被拒绝的附件。
- 该候选最终回读：run于22:00:39 UTC completed/failure。Node job `116687129299` 实际checkout亦为950完整SHA；150文件、2507项中2505 pass／2 fail，cancel／skip／todo均0，1015352.619506ms，guard status1／exit1／signal null／spawnError null。两项为缺显式绑定opt-in的CLI拒绝契约：`tests/stage10-publish-entry.mjs:46` 仍期望旧publish action拒绝消息，`tests/staged-build-provenance.mjs:241` 仍期望旧staged verifier拒绝消息；实际均由 `publish-cloud.mjs:53` 更早抛出 `1.0 retained release requires the explicit binding opt-in and three operator flags`。这证明消息期望不匹配，不证明生产发布绕过。TypeScript、Lint、Formatting在此run未执行，aggregate失败、两个生产job skipped；Node实际日志SHA256 `3f8f414bf7867ff3a19da62f8f0ed6487e16817190399828ca466e1b8ab87f54`。
- 浏览器测试诊断：原成功路径现在等待标题或错误提示，并明确要求标题存在、错误提示不存在；超时同步记录当前阶段、该合成场景POST数及页面／console错误，原15秒和PDF／8 PNG／字节／存储隔离断言保留。Mac既有Chrome完整9/9通过；仅临时故障fixture加入已知危险OpenAction时，517ms内明确失败、posts0、INVALID_INPUT，而非误判成功或等到超时。该诊断并未证明或修复Ubuntu上的未知超时根因。
- 提交前处理：仅修正上述两个CLI案例名称和更早拒绝消息，stage10另保留并强化敏感占位不回显检查；冻结C模块与其余API拒绝、非零退出、网络拦截及空目录断言不变。两个完整Node文件24/24通过。浏览器诊断补充标题可见性断言后，完整9/9再次通过；同一临时危险PDF负例503.278ms明确失败，fixture已清理。三个改动测试ESLint、Prettier及diff检查退出0，产品代码净增0。950完整CI证据摘要SHA256 `820785914d98fa79c2576162be657d516ecdeff76da927948e869abb9ab1937d`；这些本地结果不替代下一候选完整CI。
- 下次最小检查：先追踪此测试真实等待与清理路径，在同一候选／构建／依赖上复现；只有证据支持的最小修复才能修改测试或产品。保留单个原件、前八页 PNG、字节／页数／账号隔离和状态回读断言。

## 2026-10-16：1.1 只读实测发现没有 Wrangler 迁移登记表

- Run：[38894367042](https://github.com/provestx/unnc-year1/actions/runs/38894367042)，候选/event/实际 checkout 均 `837e328f8ba40254d76f8a2a2035de69e6463a77`；只读生产诊断 job 116951185913。类型：部署前真实行为诊断。
- 已确认：`sqlite_master` 没有 `d1_migrations`，直接 SELECT COUNT 返回 HTTP 400 / Cloudflare 7500。现有业务表存在，不能把未登记历史误当未应用迁移。修复先查 sqlite_master 中登记表数量；本批无 schema 迁移，不运行旧迁移全量 apply。其他真实 GET/SELECT 已成功，详见 [实测记录](1.1-production-observations.md)，本 run 不计全绿。
- 下次最小检查：迁移工具更换先只读确认登记方式；Cloudflare 结构断言必须源自真实输出，不以本地替身证明。

## 2026-10-16：临时诊断脚本首次提交缺格式化

- Run：[38894457364](https://github.com/provestx/unnc-year1/actions/runs/38894457364)，候选 `837e328f8ba40254d76f8a2a2035de69e6463a77`，PR 实际 checkout `debebe402ed8bba839b33bae3a45e914f62581f0`。类型：代码格式。
- 已确认：仅 `scripts/diag-1-1.mjs` 未经项目 Prettier；依赖安装成功，非测试断言或环境故障。修复用锁定依赖的 Prettier 格式化该文件，再 `--check`；后续 run 结果另补。
- 下次最小检查：临时脚本同样必须先运行对应 Prettier 检查；node --check 不能证明格式通过。

## 2026-10-16：浏览器 Worker 启动的端口释放与重新绑定窗口

- Run：[38897581900](https://github.com/provestx/unnc-year1/actions/runs/38897581900)，PR32；source、candidate、actual checkout 均为 `4c76a8d400579e2bb8b9ff78835b2117c5243389`，browser job [116961665587](https://github.com/provestx/unnc-year1/actions/runs/38897581900/job/116961665587)。类型：测试夹具启动失败。
- 已确认：前 25 个 browser 文件通过；第 26 个 `stage6-workspace-recovery.mjs` 在 before 阶段启动 Worker 时返回 `ERR_ADDRESS_IN_USE 127.0.0.1:34439`，4 个用例正文均未执行，不计通过。旧 `testWorker()` 先 `net.listen(0)` 取得空闲端口、关闭监听，再让 Miniflare 绑定同一端口；两次绑定之间存在已确认的竞争窗口。实际占用者未知，不能归因“偶发”或共享 runner。
- 修复：默认直接把端口 `0` 交给 Miniflare，由运行时一次性绑定；从已有 `ISOLATED_FIXED_RUNTIME_READY` 日志读取实际地址后再检查 HTTP 就绪。保留显式 `TEST_PORT`、原启动时限、非零退出与原业务断言；不通过重跑旧失败 run 碰运气。历史 UI 夹具同时明确为本地 `isolated-local` 并加载 0002–0005 基础账号表，用于保留旧组件回归；不作为 1.1 configured 原生账号验收。
- 验证：本地同一构建并发启动 3 个独立 Worker，实际端口互异、登录页全部 HTTP 200；关闭后逐一核对临时目录已删除、原监听地址请求均拒绝连接。Node 24.19.0 / macOS；记录为本地启动与清理验证，不替代该失败文件或新候选完整 CI，前 25 个旧 pass 也不能补记为本候选全绿。
- 下次最小检查：测试服务需要动态端口时由最终运行时直接绑定 `0` 并返回实际地址，不把“探测后关闭”的端口当作预留；验证并发启动、真实 HTTP 就绪和完整清理，随后在新 SHA 完整执行受影响的浏览器文件并记录实际结果。

## 2026-10-16：1.1 runtime 的 Worker mock 缺少新增导出

- Run：[38899559015](https://github.com/provestx/unnc-year1/actions/runs/38899559015)，候选/event/Node 实际 checkout 均 `9e8ac207e9e2e0a3c7b04a940f253a05c100699e`；job `116968147023`，Node `v24.21.0`，锁 SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。
- 类型：测试装配。`tests/production-runtime.mjs` 的 handler mock 仅导出 cloudRequest，Worker 新增导入 sessionRole 后 esbuild 报 No matching export，文件正文未执行；release runtime 203 项中 202 pass / 1 文件级 fail，docs 4 pass，后续完整 Node / TypeScript / lint 未执行。
- 修复：mock 增加同接口 sessionRole；前两项旧 R2 审批／冻结 schema 控制流改为 1.1 configured 启动不读审批、缺资源仍保留旧路由，以及畸形维护状态明确 503。该测试只证明合成 Worker 边界，真实本地 D1 / R2 及两空号完整学术链由独立 configured integration suite 覆盖。
- 验证：完整 production-runtime 10/10 通过，匹配源码 build 完成；合入 PR38 浏览器 fixture 的显式隔离种子和端口 0 原子绑定，完整 release preflight 文档 4/4、runtime 212/212 通过。首浏览器前三项通过后，复用 admin Cookie 得到 401；缓存发生在 click 后、等待页面登录完成之前，改为等待页面并验证 /auth/me 再缓存，保留复用会话必须 200 的断言；完整首浏览器待新候选回读。未重跑旧 head；新 head CI 当前遇账户 Billing 外部阻断，尚未执行。
- 下次最小检查：Worker 新增导出依赖时同步检查 esbuild mock 的导出，并运行完整受影响文件；旧 release 审批测试不能替代当前 configured 生产契约。
## 2026-10-16：私人课程 repository 签名与调用方没有同批提交

- Run：[38897081547](https://github.com/provestx/unnc-year1/actions/runs/38897081547)，候选、event 与 actual checkout 均 `1c648eafdb6bc3cb9377b1ce28f3d14f30ac6ea5`；Node job `116960006949`。2526/2526 Node 测试通过、真实 child exit0，随后 TypeScript `cloud/materials/service.ts(273,54): TS2554 Expected 0 arguments, but got 1` 退出2。该次浏览器成功；整体CI失败，不能写成全绿。
- 类型：代码／接口签名漂移。调用方先用了 `repository.courses(ownerId)`，repository 参数仍是零参；后续 `d55c112` 已同批更新本人目录签名、识别上下文和确认事务归属校验，没有通过放宽类型或权限绕开。修复后精确新SHA的类型及完整CI结果独立核验。
- 下次最小检查：提交接口调用方前，同时检查实现及所有消费者，在干净依赖分支执行 TypeScript；不能用 Node 测试通过替代编译验证。

## 2026-10-16：Actions 账号账单限制阻止 job 启动

- Run：[38900671445](https://github.com/provestx/unnc-year1/actions/runs/38900671445)，候选 `bc7e80f2992ebdcddfaf2b553ceb8a592c793a5c`，inspect job `116971847715` 没有任何 step、checkout 或日志。GitHub 页面 Annotations 已直接确认：近期 account payments failed 或 spending limit 需调整，要求用户查看 Billing & plans。不能推断具体欠款、余额或付款方式；未修改账单设置。
- 同候选格式 [38900678617](https://github.com/provestx/unnc-year1/actions/runs/38900678617)、回归 [38900671632](https://github.com/provestx/unnc-year1/actions/runs/38900671632) 的所有 job 同样没有 step。随后新 runtime 候选 `abf8b9490e422188ddb20d6ec45c3df09358117c` 的 38900968081/38900961457 及 boundary 候选 `3c5a3a4aa47fec44c420680da6885ece770e6db8` 的 38900639172/38900609679 也在同一时间窗失败；后四次尚未逐条读取 annotation，不把它们冒报成代码断言失败。
- 类型：外部账号／CI 尚未执行。此次 GET-only 诊断也未执行，没有任何生产读取或写入；不能据此声称配置实测成功。本地 source/课程/浏览器结果与以前 SHA 的绿灯分别保留。
- 处理与最小检查：已报告用户自行恢复 Actions 可用状态，不扩大支付/支出设置，不重复重跑碰运气。恢复后先确认真正创建并启动 step，再针对最终精确 SHA 完成 Node、浏览器、类型和格式；候选上传仍只能用户点击独立 workflow。

## 2026-10-16：按用户限额把草稿检查与完整集成回归分开

- 用户恢复 Actions 并自行设置 $10 支出上限后，要求先降用量；没有修改付款或增加费用授权。旧草稿完整回归 38902284032、38900496191、38900152198 已主动取消并回读 cancelled，不记为通过或失败，不重跑任何额度失败旧 run。
- 草稿 PR 使用精确 head checkout，只跑格式、类型和按实际 base...head 选出的相关 Node suites；有固定域的有限 seam 覆盖与其它源码的依赖消费者，记录完整选择和实际退出码，不宣称覆盖全部受影响代码。纯前端没有 Node 消费者时明确仅类型/格式；完整 Node/浏览器仍须在集成候选执行。
- 完整回归仅 main / codex/1.1-integration push 或这两分支的人工 CI；原全套 Node、browser 选择器、超时和构建来源校验保留。所有 CI 按 workflow 加 branch/PR 分组并 cancel-in-progress；人工生产发布、完整备份和只上传验证继续独立串行，避免取消中断生产动作。
- 本地校验：actionlint 1.7.12 对修改过的三个 CI workflow 退出0；selector 的真实 Git/child 及既有完整选择器15/15通过、Prettier/diff通过。配置先完成再集中推；所有首批组件叠齐后仅运行一次完整集成 CI，后续实质修复仍按新 SHA 验证，不借旧绿灯或隐藏未执行测试。
## 2026-10-16：PR36 课程装配遗漏与独立 D1 代理断言

- Run：[38899258527](https://github.com/provestx/unnc-year1/actions/runs/38899258527)，候选/event/Node job `116967162705` 实际 checkout 均 `ba3d1023a69f6a814274db897abf2d126d71982d`。实际执行了测试：Node 共 2538 项，2529 pass / 9 fail；release runtime preflight 212/212 通过。此 run 不是 Billing 未启动事件。
- 已确认代码根因：`first-batch-courses.mjs` 六项与 `private-course-rollback-compatibility.mjs` 两项失败来自课程创建适配器遗漏。精确 ba3 独立 checkout / 独立 npm ci 保留原断言，完整 rollback 与 stage6 两文件 17 项中 15 pass / 2 rollback 首 POST 503；仅临时本地诊断捕获 `Stage2BoundaryError: UNAVAILABLE → requireAdapter → adapterAvailable → stage2Request`。router 强制 POST `/courses` 的 createCourse，但 access assembly 未把 modules.createCourse 转接进去，故尚未进入课程服务或 D1 batch。
- 修复与验证：PR37 `9e8ac207e9e2e0a3c7b04a940f253a05c100699e` 已有相同最小接线（两个可选接口与一行转接，净增 9 行）。在精确 ba3 仅应用这 9 行后，完整 rollback、first-batch-courses、stage6-material-lifecycle-recovery 三文件 23/23 通过，没有改断言或跳过用例。诊断日志只存在独立本地合成环境，未保留到生产错误日志。
- 依赖与环境边界：独立 npm ci 安装 789 包；lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`，Miniflare `4.20260515.0`、workerd `1.20260515.1`、Wrangler `4.92.0` 与 lock 一致。CI 为 Ubuntu 24.04.5 / Node `v24.21.0`；本地为 Darwin arm64 / Node `v24.19.0`，使用 Darwin workerd 包，不能称精确 Linux 重现。尝试独立获取 node-darwin-arm64@24.21.0 返回 ETARGET，不以另一 patch 版冒称同环境。
- 尚未确认的独立失败：CI stage6 D1 用例在 fixture 首次 prepare 时抛 Miniflare `SynchronousFetcher.fetch` 的 `message?.id === id` 断言；本地该完整文件原样 15/15 通过，接线后再次包含在 23/23 中。每次 fixture 都有独立 API bundle / DB / Miniflare，t.after 返回 dispose Promise；文件使用 Node 默认进程隔离，未发现共享 wrapper 或提前 dispose 的证据。同步代理通知时序仅为待证候选，不记作 CI 根因，也不以课程修复声称已解决此断言。
- 下次最小检查：新增模块方法必须在 actual HTTP assembly 完整转接，并运行两种真实持久层的原完整接口测试；代理断言应保留实际环境、堆栈和复现条件，不能用独立通过或重复旧 run 掩盖。未 rerun 旧 run、未执行生产或 CI 推送。

## 2026-10-16：仅本次 1.1 首批的最终 CI 与发布授权

- 用户新授权：首批集中为一个最终 `codex/1.1-integration → main` PR；原条件为最终 head H 的一次完整 CI 全绿且 Claude 最终审查没有 🔴。2026-10-16 22:02北京时间用户明确“越过这个关卡合并吧”，仅取消因Claude不可用而无法取得的新SHA人工放行；全部本地阻断修完、集中一个新H完整CI全绿后助手才能在GitHub合并，不能以旧H绿灯代替。main 合并提交 M 只做 promotion 来源核验，必须与 H 的 tree 精确一致、来自该已合并 PR，并复用 H 原始产物；不得把 M 的 promotion 核验记作 M 完整测试通过。最终 run、H、实际 checkout、M、tree 和产物哈希在真实执行后补记，本段不是 CI 或发布成功证据。
- 本次交付顺序：来源核验后，经 GitHub 工作流完成仅上传验证，通过后立即发布，中间不夹其他工作。普通用户无需 Merge 或 Run workflow；最后由 `provest` 本人登录验收并亲手关闭维护。上传验证、发布或 smoke 失败继续维护，不自动回滚；应急 1.0 只在明确要求回滚时使用。
- 验证与范围：旧失败／未启动 run 不重跑、未执行不计通过，实质代码变化须对应新的 H 验证；复用 H 产物不得重建或绕过来源检查。生产动作仍只经 GitHub 工作流，Mac 不执行生产命令；本次授权不改变后续常规发布规则，也不授权清空数据、owner 正式同步、网页额度设置或 R2 字节备份等第二批工作。

## 2026-10-16：最终集成本地预检先发现服务端 bundle 目标漂移

- 不是 CI run：最终提交前本地 release preflight，docs5项通过，runtime在 production-task-preflight 文件装配时报 node:async_hooks/node:crypto 无法按 browser 目标解析，其余195项通过，不能计整组绿灯。新增维护守卫使实际 site-tasks 依赖服务端 Node 兼容模块；预检 helper 和对应测试仍沿用 browser bundle 目标。
- 最小修复：这两个 Node 侧装配点改为 platform=node；保留实际 task service、只读 adapter、固定 SELECT 白名单、隐私拒绝和全部原断言。完整该文件20/20通过；随后重跑整组发布预检。未放宽权限、测试断言或时限，未连接生产。

## 2026-10-16：最终浏览器首文件仍假设 preview 可以登录

- Run：[38907122537](https://github.com/provestx/unnc-year1/actions/runs/38907122537)，候选/event/browser实际checkout均 `9aacd1600abd7d7bba56c81bd814b202ffc65c18`；browser job `116993378780`。Node v24.21.0 / Ubuntu24.04.5，原lock保持；Worker构建成功。浏览器31文件的首文件 workbench.mjs 在 :975 `context("preview",375)` 登录后等待 .page-heading 原8000ms超时，child status1/signal null/spawnError null/exit1，后30文件未执行；Node组仍运行，不能预判整体结论。
- 类型：旧产品测试假设与当前移除preview要求冲突；首文件此前检查已成功，但不能抵消文件失败。已交前端修复并扫描同套旧preview依赖；不得恢复生产preview、伪装admin、放宽时限或删移动端/草稿/权限覆盖。确切新测试与验证结果完成后补写，不把计划当修复证据。
- 原失败附件 ZIP SHA256 `7a9d90006cd8a7e01bf3350287c4ca82bf82b242083a961f7fb12a9aa3e67517` 与 GitHub digest 一致，内部worker日志SHA256 `bd87de9dd4429e05a088924e3e14dfea86e9d5f4d52110657f52d69463020373`。隔离legacy夹具13:23:07.647的preview POST /auth/login为303，后续/auth/me200，客户端13:23:08.228回/auth/login；不是后端登录401。首文件实际14项PASS。真正configured预览拒绝须在原生策略环境验证，不能要求旧compat夹具凭空401。
- 实际job日志UTF-8 SHA256 `1b10065f89f266e48a34d4d778f253007cc5806d93a0c3c3bf3ada62caeb6333`。原run不rerun；新源码或测试提交必须按新SHA验证，当前H禁止合并或发布。

## 2026-10-17：只读调用日志诊断遇到字段未确认，按约定立即停止

- 这是诊断 Actions，非被豁免的回归 CI。Run [38948192794](https://github.com/provestx/unnc-year1/actions/runs/38948192794)，job `117132578484`，临时诊断提交 `5e3ca8c6114027db57fbc0a0ae3e8d2e9e52e662`。用户明确允许一次最多3个POST查询已有日志，查询为dry模式，不改配置或权限、不调用AI。
- 实际仅执行1次keys请求，HTTP200；service/trigger/type/message字段被确认，但outcome/cpu/wall字段未被确认，稳定码 `REQUIRED_KEYS_UNCONFIRMED` 退出1。后2次查询未执行，不重跑、不放宽字段断言或扩令牌范围；这不是生产写入失败，也不能冒称已读到取消原因。
- 此前GET/SELECT诊断run38946481716成功且D1零写入：该样本model start在uploadedAt后19648ms，sent标记在其后32025ms；浏览器响应时间与uploadedAt相差2581ms，故sent距响应约29444ms。仍无HTTP/usage/capture；只能强指向30秒waitUntil生命周期，不认定唯一根因。当前版本usage_model=standard、cpu_ms字段缺失，不由此推断套餐或CPU上限；日志开关已开启也不代表本次聚合字段一定可查。
- 下次最小检查：先用实际keys返回确认字段及类型，再只查询固定调用的聚合；文档字段名或离线模拟不能替代当次真实结构。未知结果继续保留预占，不自动重发/退额，不以更换图片或账号绕过验证边界。

## 2026-10-17：固定 SELECT 验收对象超过 D1 函数参数边界

- 只读诊断 Actions [39009786871](https://github.com/provestx/unnc-year1/actions/runs/39009786871)，job `117329665509`，执行一条固定新合成样本 SELECT 后收到 HTTP400，稳定码 `D1_HTTP_ERROR`。没有写入、AI 调用或识别重发；失败不记为真实验收通过。
- 查询扩充后，单个 `json_object` 从52键/104实参变成64键/128实参；本地较新SQLite的26项检查未发现目标运行时的不兼容。原始错误体和SQL不输出，不把本地SQLite默认上限当作目标D1精确上限。
- 最小修复：拆为两个固定SQL列，分别40和88实参；JS先拒绝缺列、非对象、重复键，再合并执行原64键严格白名单。新增实际SQL各函数实参不超过已实测88的断言，原26/26本地检查保持。修复只读run [39010118105](https://github.com/provestx/unnc-year1/actions/runs/39010118105) HTTP200、零写入，成功读到已有OFF识别1次、实际费用¥0.013162且预占归零；没有再次调用模型。该实测不声称已确定函数的精确最大参数数。
- 下次最小检查：扩展聚合SELECT时统计每个JSON函数的实际参数数；真实D1限制不能用本地SQLite版本或替身测试代替。

## 2026-10-17：并行合入使合并结果与已检查 PR tree 不同

- 发布 [39010397005](https://github.com/provestx/unnc-year1/actions/runs/39010397005)，job `117331535443`，main `7989bf9b292361577a9fbc389c1b355f2a4c2a59`、PR83 head `36775ceccf7e89f9a8fa7b8899940a707bf4831b`。来源核验在构建、租约和生产变更前失败：`Merged main tree differs from the fixed hotfix source`。线上仍为此前已确认的 `e5770932b3e3524ffa90604ea3cc8e946ddb0ef9`，不把此run记作发布成功。
- 准确差异为期间合入PR84的 grader、handler、recall-modes 三文件。保留当前main/tree/分支来源校验，不能放宽或重跑失效候选；用户已明确授权统一核查后一起发布，重新从完整main建立候选。
- 集成检查同时发现S025混合“不会+正常回答”的模型调用计划数与真正发送数不符，并须保留原题数计数；修复和验证在新候选完成后单独记录，不以原单一路径检查冒充混合场景已通过。
- 新候选已修正实际调用数与题数分离，零模型专用入口仅新增零预占/零费用的幂等settled计题，不修改旧unknown。完整recall27/27、原生D1预算及正式bootstrap11/11通过；修复两处不存在的Question知识点字段后，TypeScript与相关recall5/5通过。真实schema只读 [39011386657](https://github.com/provestx/unnc-year1/actions/runs/39011386657) 的7个约束旗标、1表/7约束/14列均匹配，零写入；不把结构读取冒称生产零模型计题业务已执行。
- 下次最小检查：发布前核对所有并行合入内容；源码tree不同必须形成新的完整候选，再验证受影响路径，不把来源检查视为可豁免的CI。
- 2026-10-24 同类复现：发布 [40075009145](https://github.com/provestx/unnc-year1/actions/runs/40075009145)，job `120816380815`，候选及实际 checkout `88c0173c11b5928d34bbd35dec8299bb82a5fa4c`。先合入只读统计 PR176，再合入仍基于旧 main 的 UI PR175（head `8bfc4faf27f36014114280a75fa6070f8cc827ee`），使最终 main 另含 PR176 的三个文件；即使最终 main 定向验证 [40074632665](https://github.com/provestx/unnc-year1/actions/runs/40074632665) 成功，来源校验仍正确以 `Merged main tree differs from the merged PR head` 拒绝发布，构建下载、租约和全部生产修改步骤均未执行。此次漏检发生在顺序合入，不是并发操作。保持来源守卫不变，从包含两路的当前 main 建立集成 PR；产品代码与已完成的最终 main 浏览器 15/15、专门统计 6/6 相同，仅补充本条既有经验，再将合并后的精确 SHA 绑定正式验证与原始构建。合并前必须确认最新 main 已包含在待合入 head，并预先比较预期合并 tree 与 head tree；这些检查不替代最终候选验证。

## 2026-10-17：性能验收固定 SELECT 被真实 D1 以 HTTP400 拒绝

- 只读诊断 Actions [39044469989](https://github.com/provestx/unnc-year1/actions/runs/39044469989)，job `117430347638`；候选与实际checkout为 `ffbc1a822b32ecfcdc60145dcaacc806401de51f`。一条固定新合成会话SELECT返回HTTP400、稳定码`HTTP_ERROR`，未写入、未新增AI，不计验收通过；线上发布`fd282599f5be1cf92757c739e9762867a17c9e3e`未因此回退。
- 本地真实SQLite和模拟HTTP的11项通过只能证明本地查询及过滤合同，不能替代当次真实D1限制。初始报告未输出上游错误类别，具体根因仍待查，不能先认定绑定数量、语法或运行时限制。
- 严格分类版 [39044907310](https://github.com/provestx/unnc-year1/actions/runs/39044907310)，job `117431598057`，候选/实际checkout `6fc0a5acd2a2bad422a831a23d34b614aefa813a`，仍一SELECT后HTTP400。只输出数字错误码7500和`complexity:1`特征桶，未披露原消息或SQL；这支持查询复杂度限制，不代表已测得精确上限。保留失败状态，不把安全分类成功记作数据库读取成功。
- 缩小为精确 execution 的回执证明后，[39045229764](https://github.com/provestx/unnc-year1/actions/runs/39045229764)，job `117432521668`，实际checkout `d737bf26c7420f1b736208e502adadd2462e4e3b`，一条SELECT返回HTTP200、零写入。匹配执行与身份各1条；`response_validation`失败、费用`reported`且账本`settled`，实际7034 micros；回执和capture对象均0，旧两笔未知预占仍为2000000 micros。此结果收窄到结算后的响应校验，不支持后置receipt身份计时器假说；具体校验项仍须现有安全日志，不能猜测模型输出内容。
- 下次最小检查：定向查询按待证命题只取必要字段，先确认真实D1可执行再扩展；复杂度特征不能冒称精确上限。401/403立即停，不输出原始错误、SQL、正文或凭据，不重发旧识别或批改，不把账务已知与会话未知混为一谈。


## 2026-10-18：PR116 相关测试选择失败被 tee 掩盖

- Run：[39056672984](https://github.com/provestx/unnc-year1/actions/runs/39056672984)，feature_checks job [117465938109](https://github.com/provestx/unnc-year1/actions/runs/39056672984/job/117465938109)；候选与实际 checkout 均为 `882c437b1bd9ce2dbb9fd5edaad1f9e740576001`。类型：CI 退出码传播与相关选择范围；格式、TypeScript 成功，但 Node suites 未开始，不能计为测试通过。
- 已确认：选择器选中107个文件，超过原100文件限制而退出1；其中97个由 `lib/workbench-state.mjs → cloud/handler.ts` 的共享依赖扩散选入。默认 `/usr/bin/bash -e` 下 `node ... | tee ...` 仅返回 tee 的0，job因此假绿。
- 最小修复：相关步骤显式 `shell: bash`，采用 Actions 的 `-eo pipefail`；导航工具使用既有有限 domain seam 机制，覆盖全部六个直接 Node 消费者，保留100文件限制及全部测试原断言。新增真实失败选择器经 bash/tee 仍退出1，以及101个共享handler消费者不会扩大导航seam的合成Git验证。本地针对性9文件102/102通过（含两个新增选择器/管道负例），actionlint和diff检查通过；复用本机依赖、Node24.19/macOS，不冒称Linux或完整回归。新HEAD实际相关选择和CI结果以新run为准，未执行不计通过。
- 下次最小检查：凡测试命令经 tee 保存日志，明确检查 shell 的 pipefail；共享 handler 导入的前端小工具采用可审查的直接消费者seam，保留选择报告、实际执行结果与退出码。完整回归仍按用户本次要求跳过，不调用真实AI。


## 2026-10-18：PR116 旧后台刷新夹具仍假设作答页读取掌握度

- Run：[39057724822](https://github.com/provestx/unnc-year1/actions/runs/39057724822)，job [117469042847](https://github.com/provestx/unnc-year1/actions/runs/39057724822/job/117469042847)，候选及实际 checkout 均 `a506b8cdda10434920811944d1af671ce480020d`；格式、TypeScript成功，38文件498项中494 pass / 4 fail，cancel/skip/todo均0，child exit1 / signal null / spawnError null，pipefail正确使job失败。
- 已确认：4项均为 `learning-background-refresh.mjs` 的夹具固定 `presentation=practice`，仍期待保存后发起 mastery 读取；当前产品明确在作答阶段隐藏掌握提示，practice路径只执行已保存答案的session核对和后台history，inline路径保留mastery读取。失败是旧测试模式假设未同步，不恢复作答时评分／掌握度提示。
- 最小修复：原4项后台mastery/history竞态断言保留，夹具改为真实支持的inline模式；另明确验证practice保存后没有mastery请求、旧掌握状态清空、history失败不覆盖新草稿。仅修改该测试与本记录，产品代码不变；本地完整该文件11/11通过、Prettier与diff检查通过。新HEAD CI结果独立核对。
- 下次最小检查：组件按presentation分流时，让后台刷新和作答隐藏提示分别覆盖合法模式；保留读回确认、迟到响应隔离及草稿保护断言，不能通过删去mastery断言掩盖错误。

## 2026-10-22：PR162 最终补充的浏览器用例未再次格式化

- Run [39635928422](https://github.com/provestx/unnc-year1/actions/runs/39635928422)，feature job `119346257437`；候选/实际 feature checkout `65b2cd24f3b7855501f61279cfe127cb2d80406d`。独立格式 run [39635928388](https://github.com/provestx/unnc-year1/actions/runs/39635928388)，job `119346257181`，实际 checkout 为 PR 合并预览 `331cb7b4407fa390a126f96957dee3539b74e4a2`。
- 两次均在 Prettier 失败，明确列出 `tests/browser/course-monitor-ui.mjs` 和 `tests/browser/native-course-navigation-ui.mjs`。feature 的 TypeScript/相关测试被跳过，没有执行，不计为通过；不是 billing 或零 job 失败。
- 根因：最后追加草稿保护用例和修正取消提示断言后，漏掉这两处最终格式化。仅应用锁定版本 Prettier，保留全部测试、断言和时限；更新候选前同步已合入 main 的正式发布流程。
- 最小验证：完整 `npm run format:check`；新候选的类型和相关测试结果以真实新 run 为准。旧 run 不重跑，不把上一轮本地定向通过记为 GitHub CI 全绿。
- 本地整合后的相关选择预检触及既有100文件上限（共享任务依赖扩散）；没有修改选择上限、白名单或断言。该预检不是CI实际测试，超范围按既有精确main正式验证流程处理，不能把PR诊断检查当发布资质。

- 新候选实际 CI：run [39732153522](https://github.com/provestx/unnc-year1/actions/runs/39732153522)，job `119669411886`，候选及实际 checkout 均为 `5416fe4355dd229d16e85b384684bbe6f80fbe8a`。安装、完整格式和 TypeScript 成功；相关测试入口在执行子测试前明确拒绝 `Related suite budget exceeds 100; use integration validation`，不计为测试断言失败或回归通过。独立格式 run [39732153556](https://github.com/provestx/unnc-year1/actions/runs/39732153556) 成功。发布仍须另跑精确 main 验证并复用其原产物；本记录补充不改产品、测试或预算。


## 2026-10-24：PR172 的相关 Node 测试缺少编译 Worker 前置构建

- Run [40069371859](https://github.com/provestx/unnc-year1/actions/runs/40069371859)，feature job `120799289317`；候选与实际 checkout 均 `4be576abdd2e84ce6bd2a5e384f169e944954198`。格式、TypeScript 成功，首批150项149通过／1失败，后续不计通过。
- 已确认根因：本次扩展共享 `tests/browser/native-fixture.mjs`，相关选择器正确选入 `tests/processing-shell-http.mjs`。该文件读取编译 Worker 并复制 `dist/client`；feature job 原来只有安装、格式、类型和 Node 执行，没有构建，故 `ENOENT .../dist/client`，业务断言尚未执行。本地此前的浏览器验证已有构建，未暴露这一干净 CI 差异。
- 最小修复：保留该 HTTP 套件及所有相关选择，只在选中它时先执行一次现有云端构建入口，再运行原 Node 批次；构建纳入既有整体时限并单独记录结果，失败或超时不得执行或确认剩余套件。不修改工作流权限、测试预算或服务端保护。
- 本地修复工作树验证：选择器完整26项通过（含新增成功／构建失败两项），移走旧 `dist` 后实际相关选择先构建，再执行10个完整文件152项，全部通过；构建前置和批次退出均0，没有未执行尾部。该次本地 checkout 仍为旧 SHA 加未提交的3文件修复，不冒称新 SHA 的 CI 实测。最终修复 SHA 和新 CI run 以 PR 实际结果为准，原失败 run 不重跑，不记作成功。

- 修复后 run [40069721296](https://github.com/provestx/unnc-year1/actions/runs/40069721296)，job `120800349591`，候选／实际 checkout `c1d6cc942c2bdde5187e617eb3aaf309ae97ac9e`。格式、类型通过，构建在 `GITHUB_SHA 与实际 checkout HEAD 不一致` 停止，Node 批次未运行且 completedFiles 为空。已确认：该 PR 作业显式检出 head，Actions 的事件 SHA 则对应合并预览；构建校验正确拒绝不一致。后续将构建预期绑定选择器已验证等于实际 checkout 的 requested head，并单独保留原 event SHA；版本构建守卫和选择器 HEAD 不一致拒绝保持不变。新增用真实 Git 的 `readBuildCommit` 验证 PR 事件／head 绑定，不移除来源检查。
- 后续本地工作树验证：模拟 PR 事件 SHA 与 head 不同，现有构建守卫通过已核实 head，构建与10文件152项均通过；另外构建／生产来源保护相关58项通过，原 HEAD 不一致负例仍通过。该次 checkout 为 `c1d6cc9` 加未提交的来源传递修复，原事件和实际预期已分别记录；新候选仍需真实 CI 确认。


## 2026-10-26：个人资料退役后的 bootstrap 夹具仍调用旧资格接口

- PR182 的相关选择 run [40291320129](https://github.com/provestx/unnc-year1/actions/runs/40291320129)，实际 checkout `c44052538b6e2a2657769d400d7f955c79cf1044`，格式/类型通过，选择器超过100文件预算而在断言前退出；保留原限制，按既有精确 main 定向验证处理。
- main run [40291631626](https://github.com/provestx/unnc-year1/actions/runs/40291631626)，实际 checkout `0e6c2822b3485dd854973020bcb242719e66bef1`，199项中198通过、1失败。`phase15-production-bootstrap.mjs` 仍断言已退役资格/净页接口成功和新增贡献者记录；当前路由已关闭它们，个人上传只登记本人资料回执。构建尚未执行，未产生发布产物或生产写入。
- 最小修复仅更新该集成夹具：旧接口404、本人原件描述与字节完整、他人描述不可读、贡献者零新增；保留模型结算、原件隔离、历史快照不变和幂等断言。不恢复已取消的共享功能、不修改产品权限或测试预算。新候选的受影响用例与正式构建结果分别以实际运行记录为准。

- 后续最终 main run [40292437993](https://github.com/provestx/unnc-year1/actions/runs/40292437993)，实际 checkout `04718280fb0a464800e63bb3763f652a08d85173`：199项 Node、类型、lint、格式及 Worker 构建通过，但真实本地 PDF 冒烟在 confirm 返回503。已确认其自建一次性数据库仅初始化到0012，遗漏新版资料确认依赖的0013个人资料表；共用 native fixture 已正确追加0013，这个独立 smoke fixture 未同步。最小修复仅为本地 smoke schema 追加既有 personalMaterialsSchemaPlan，保留实际上传、隔离、维护和幂等原断言，绝不在该测试远程迁移。原失败 run 不记成功；后续焦点检查尚未运行，发布构建产物尚未上传，生产尚未备份/迁移/部署。

## 2026-11-03：合成大 PDF 容器测试的运行器缺少 rg

- Run [41627911927](https://github.com/provestx/unnc-year1/actions/runs/41627911927)，候选及 checkout `b9f49b7aba5e286ed5c7f99e4d4c2dcf77b69ab0`。镜像构建和本地 Worker 启动完成，测试脚本因 GitHub ubuntu-24.04 运行器没有 `rg`，无法识别就绪日志而退出；容器请求与断言没有执行，不计为通过。
- 修复仅将固定字符串就绪检查改用标准 `grep -Fq`；保留超时、100 MB 合成文件和结果断言。新候选重新运行以确认 Worker、Durable Object、容器链路，旧 run 不重跑冒充新证据。
- 后续 run [41628514778](https://github.com/provestx/unnc-year1/actions/runs/41628514778)，checkout `c6915c8b0df8ea7e8b9da5709cdd3f5f26f7b3e5`：就绪检测修正后本地 Worker 接受了请求，但返回 503；现有日志未打印响应正文及代理容器状态，尚不能判断根因或宣称已到达解析器。下一候选补充合成测试响应和代理状态诊断，原断言与时限保持。
- 诊断 run [41628736769](https://github.com/provestx/unnc-year1/actions/runs/41628736769)，checkout `6869bcc979522acf79b0ade351ca512cbaa95be0`：响应明确为本地 Worker 在 POST 期间重启，代理与解析器容器显示运行中；不能将 503 判为文件解析错误。下一候选先以无文件 GET 等待容器就绪，再单次发送合成文件，保留失败和未知结果，不自动重试 POST。
- 预热 run [41628974633](https://github.com/provestx/unnc-year1/actions/runs/41628974633)，checkout `7f351c8628625763a1efc401851b1704fc06bf43`：GET 就绪请求返回 200，代理和解析容器运行中；随后合成 POST 返回 503，响应仍为本地 Worker 请求中重启，耗时约 8ms。没有解析结果，无法判定解析器运行失败；需查明本地 Worker 重启触发原因后再作针对性验证。
- Wrangler 4.92.0 的本地代理代码仅在请求出错且下游 Worker 地址改变或代理处于切换时产生该 503；这不是内存耗尽的直接证据。本地同版本对照中，无容器的 Worker 及 Worker→Durable Object 均流式接收 100,000,000 合成字节并返回准确计数。下一候选增加独立 1 MB 容器链路对照，保留 100 MB 单次 POST 与原断言，进一步定位大小与容器路径。
- 对照 run [41629490402](https://github.com/provestx/unnc-year1/actions/runs/41629490402)，checkout `716005d4545f2c2bb90e243ef43839008efea4e9`：预热 200，1 MB 合成 PDF 的 Worker→DO→容器解析成功；随后 100 MB POST 在 8ms 返回本地代理切换 503，原解析未证实执行。为匹配正式解析器的确定长度流行为，下一候选仅在合成 DO 转发中使用 FixedLengthStream，并在失败时中止流；保留两种大小的原断言与单次 POST。
- 确定长度流 run [41629746146](https://github.com/provestx/unnc-year1/actions/runs/41629746146)，checkout `febe9d8afae282017800dfa569407a50c5514824`：1 MB 仍通过，100 MB 被 DO 测试代码的转发异常捕获并返回 503；不能将其计为解析失败。下一候选只在无真实数据的测试夹具打印异常名称与信息，继续查明流或容器端口失败原因。
- 诊断 run [41629954345](https://github.com/provestx/unnc-year1/actions/runs/41629954345)，checkout `71d0c76d71dac44c1e5b64963fb46a159699eb78`：1 MB 通过，100 MB 返回测试夹具的转发失败，Wrangler 输出未包含 console 错误信息。下一候选将合成夹具捕获的异常文字写入测试响应；无用户内容或生产请求参与。
- 诊断 run [41630172830](https://github.com/provestx/unnc-year1/actions/runs/41630172830)，checkout `469021ca4828b1ebbbdf50e87c3c1cfb862ce8e3`：捕获到 AbortError，但它由测试夹具收到非成功响应后自身中止流产生，不能作为原始故障。下一候选保留并返回原响应，同时等待中止清理，不重试 POST。
- 原响应 run [41630354700](https://github.com/provestx/unnc-year1/actions/runs/41630354700)，checkout `349d9b063e0c747a5e15c2baac9e86e98b03b025`：1 MB 完成后 100 MB 请求仍返回 Wrangler 本地代理的 Worker 切换 503，固定长度流不能排除此问题。下一候选在两次合成请求间检查 5 次本地就绪状态，作为启动热重载时序对照；100 MB 保持单次 POST，不视等待为生产解决方案。
- 时序对照 run [41630552683](https://github.com/provestx/unnc-year1/actions/runs/41630552683)，checkout `6e78cfb9f3f3305facd9c6ed488db3770cadaa0e`：1 MB 解析及后续五次 GET 均成功，100 MB 仍返回 Wrangler 切换 503；增加就绪间隔未解决。单独本地对照确认 curl 对 1,000,000 字节不发送 Expect，对 100,000,000 字节自动发送 `Expect: 100-continue`，与产品内部解析请求不同。下一候选仅关闭 curl 自动添加的 Expect，保留长度、单次发送和结果校验，以隔离该差异，不修改服务商限制。
- 请求头对照 run [41630772085](https://github.com/provestx/unnc-year1/actions/runs/41630772085)，checkout `10723449e42a5687d7a7853e1f5b64cb3fec26cf`：移除 curl 自动添加的 Expect 后，1 MB 与 100 MB 合成 PDF 均经本地 Worker→DO→容器解析并通过哈希与内容断言。该结果说明匹配内部请求头时测试夹具可通过，不证明任何生产部署；后续生产容器类必须以自身代码重新验证。

## 2026-11-03：复习详情资料格式 PR 的现有检查失败

- PR #295 候选／实际 checkout `20b876b56897bcb57eeb3ee2d0b37fab08d461b3`：格式 run [41682139139](https://github.com/provestx/unnc-year1/actions/runs/41682139139) 报告 103 个文件；功能 run [41682139077](https://github.com/provestx/unnc-year1/actions/runs/41682139077) 在 lint 阶段报告 40 errors / 46 warnings，后续选择的回归未运行。
- 已核对该 PR 的任务详情文件：主线该文件格式检查也失败；候选和主线该文件单独 lint 均无报告。不能据此认定所有其他失败均为旧问题。本地 TypeScript 和资料格式定向用例通过，不代表 CI 后续回归通过。

## 2026-11-03：重叠题目来源候选的全仓检查失败

- PR #296 候选 `ad6428a7e705f72ebbdb86297bc2e2f89e062fb2`：格式 run [41682462747](https://github.com/provestx/unnc-year1/actions/runs/41682462747) 报告 103 个文件；功能 run [41682466177](https://github.com/provestx/unnc-year1/actions/runs/41682466177) 在 lint 阶段报告 40 errors / 46 warnings，后续 Node 和浏览器回归未运行。
- 与主线同树 `09c6043c` 比较，103 个格式失败文件完全相同；本 PR 修改的验证和测试文件单独 lint 在主线和候选均无报告，其余受检代码未变化。已运行定向来源校验和 TypeScript；不将 CI 后续回归记为通过。

## 2026-11-04：邮箱验证迁移后的相关检查

- PR #297 run [41781824508](https://github.com/provestx/unnc-year1/actions/runs/41781824508)，实际 checkout `4f9fed7919180ccd83ab0119a8aa1208f8ef9980`。格式、类型、lint 与构建通过，相关 Node 失败；浏览器步骤未运行，不计通过。
- 已确认的失败包括维护与密码重置测试夹具仍使用旧用户名登录或缺少邮箱表、预检工作流测试截取了后续无关 job，以及 Office 测试仍要求拒绝未引用的嵌入对象；后者现有解析路径会忽略其内容，其他主动内容与路径拒绝断言仍须保留。另有密码重置文件超时，确切原因及修改后的完整 CI 结果待确认。
- 该 Node 文件本地完整运行 34 项用时约 66 秒；CI 中它与其他文件同批受到五分钟进程时限约束。候选执行器将每批从 20 个文件拆为 10 个，保留全部选中文件、原超时和失败时未完成记录；是否消除 CI 超时仍须看新运行，不能将本地结果记为 CI 通过。
- PR #298 run [41784896439](https://github.com/provestx/unnc-year1/actions/runs/41784896439)，候选 `e9a2334fdb38c3504a890bd30a00dc1370bfd3e9` 的两项登录 challenge 失败：共享维护 fixture 已创建邮箱表，原登录 fixture 又重复执行相同迁移。移除重复初始化并保留真实登录、CSRF、过期和拒绝断言后，本地两项通过；该 run 的后续测试未执行。
- PR #297 run [41786783178](https://github.com/provestx/unnc-year1/actions/runs/41786783178)，候选 `54b75211c4d7b6fe1e0da856dbfdd910621597f8` 的 `phase15-production-bootstrap` 在确认任务后读取本人任务返回 503。隔离 fixture 只加载到 0012，缺少当前任务投影依赖的 `0015-task-manual-material.sql`；补齐既有本地 schema 后，原确认回执、费用、个人隔离与原件断言通过。生产未执行迁移，CI 后续范围尚未执行。
- 本地整个装配测试文件 25 项中 24 项通过；一项 SQLite 用例遇到本地连接关闭（`fetch failed`），同一用例单独重跑通过，原因尚不确定，不能将整文件记为通过。

## 2026-11-04：PR305 美元已结算额度候选格式检查

- 格式 run [41798239580](https://github.com/provestx/unnc-year1/actions/runs/41798239580)，候选及实际 checkout `315a477279147e3f617441d1d2cf6caa64d0215e`；Prettier 对 `cloud/production-model-ports.ts` 报错，其余结果以对应 run 为准。未把该 run 记为通过。
- 已对该文件运行锁定版本 Prettier；本地完整格式检查通过。关联的 Node 本地测试首轮有一项旧错误类型断言失败，原始 `10fce661` 上可复现：服务端已返回证明未发送的 `ModelNotSentError`，夹具仍期待旧名称。更新断言并保留错误码、状态与可重试断言后，45 项定向测试通过。
- feature run [41798239600](https://github.com/provestx/unnc-year1/actions/runs/41798239600) 另行执行；结果以该 run 和实际 checkout 为准，不能将旧候选证据记作新候选实测。未部署。
- 后续 feature run [41801401443](https://github.com/provestx/unnc-year1/actions/runs/41801401443) 实际 checkout `d69908a092789d853ebb4c0b94deca6b1d39e9cb`；前两批分别 97/97、162/162，第三批 159 项中 148 通过、11 失败，后续浏览器步骤未执行。失败涉及响应后的费用记录／输出阶段、旧临时额度窗口边界及恢复夹具登录；其中部分此前已在 `10fce661` 本地复现，其余根因和新基线适用性待核查，不能记为通过或归因于本次额度修改。

## 2026-11-04：发布测试的任务来源夹具

- 发布 run [41799956716](https://github.com/provestx/unnc-year1/actions/runs/41799956716)，main `9dbfb539b1d7dcc0397131d8e0c032a4a9992841`，受影响 Node 阶段 221 项中 219 项通过；两项任务来源读取失败，部署未开始。
- 隔离 SQLite 夹具只加载至 0004，缺少现有的资料来源、生命周期及手工关联表。补齐真实 schema 后，本地任务测试 24 项通过；没有对生产执行迁移，也不将后续未运行的发布步骤记为通过。

## 2026-11-04：身份修复发布的格式检查

- 发布 run [41817365046](https://github.com/provestx/unnc-year1/actions/runs/41817365046)，实际 checkout `8a5ad8b7790365f0118b20c9c531174c34b9cd81`：lint 无错误，格式检查报告 `cloud/stage2-runtime.ts`、`cloud/worker.ts`、`tests/production-runtime.mjs` 和 `tests/runtime-configuration-1-1.mjs` 四个文件；后续构建和发布未执行。对这四个文件应用项目既有 Prettier 格式，最终发布结果待新 run 确认。
- 后续发布 run [41818298445](https://github.com/provestx/unnc-year1/actions/runs/41818298445)，实际 checkout `40a88707145eb33e719c9f7297973107a987c0b7`：选定 Node 批次 71 项中 70 项通过，`fixed-learning-erasure.mjs` 的 Worker 测试编译时其模拟依赖缺少新身份路径所需的导出。该次生产发布未执行；补齐测试隔离依赖后，最终运行结果待确认。
- 发布 run [41820722710](https://github.com/provestx/unnc-year1/actions/runs/41820722710)，实际 checkout `b4bf22be747eab3e8cd16724d6e62b1ccece208d`：定向构建与测试、模型记录确认通过；切流即时读回未确认，失败处理随后读到对应候选及公开版本。维护保持开启，完整发布与真实账号／AI 验收未完成。即时读回与随后读回不一致的具体原因尚未确认。

## 2026-11-04：PR305 新主线候选的相关测试失败

- PR run [41827264406](https://github.com/provestx/unnc-year1/actions/runs/41827264406)，实际 checkout `a3366e208e360fc78ec9f82b2afe0c4db508fb0e`。格式 run [41827264199](https://github.com/provestx/unnc-year1/actions/runs/41827264199) 通过；功能检查的类型、lint、构建通过，Node 最后一批 178 项中 164 通过、14 失败，浏览器步骤未执行。不能将未执行部分计为通过。
- 失败覆盖模型响应结算与拒绝、历史临时窗口、启动回滚及恢复登录；在原始生产源码基线 `80e374d2df0840050bada094f0fa8eeb4918512e` 和候选分别重测其中 10 项，均为 1 通过、9 失败，说明这 9 项可在未引入本次额度改动时复现；其余失败根因未确认。不得把基线失败或未测部分记为通过。
- 候选代码的本地额度 45 项和生产装配定向 2 项通过。普通精确 main 发布 run [41828968623](https://github.com/provestx/unnc-year1/actions/runs/41828968623) 独立验证合并源码 `5fe1247f2baa58afe14951926dfad78809c7490f`，具体发布结果以该 run 及生产回读为准。

- 正式发布 run [41828968623](https://github.com/provestx/unnc-year1/actions/runs/41828968623)，实际 checkout `5fe1247f2baa58afe14951926dfad78809c7490f`：所选 Node 批次中 4 项启动夹具失败，均为只读身份 `/me` 返回 200 而旧断言期待 503；发布 job 跳过，未部署。当前身份隔离改动允许身份只读但在 AI 装配不可用时继续拒绝受保护学习读取。更新这四项共同夹具以检查本人身份和学习路径 503，本地 SQLite／D1 四项通过；其余未运行测试和最终发布状态不得记作通过。

### 2026-11-04：100 MB 候选 PR 的格式与主线 lint

- PR #324 的 run 41881215198、41881215660 实际 checkout `4151b5e0b3c163bc4080fadd0377e4fa906768c8`；前者因全量格式检查发现 120 个文件不符合格式而失败，后者在 lint 阶段因主线既有 `hooks/use-retained-state.tsx` 两条 `react-hooks/immutability` 错误失败，后续选择的测试未运行，不能计为通过。
- 候选包含发布工作流变更，因此原检查器按既有策略选择全量格式与 lint。格式修订 `f5d7f874ec0c653c7f9206b70dcb8dbcec1c753f` 经逐文件比对，120 个文件均为 `4151b5e0` 的 Prettier 输出，其中两个需要第二遍；本地全量格式检查、TypeScript 和迁移互锁定向测试通过。修订包含 1 个主线已有文件的机械格式变化。
- 该修订的格式 run 41881718669 通过；回归 run 41881719251 在相同的两条主线缓存 lint 错误处失败，后续测试未运行，与首轮属于同一问题。
- 缓存 lint 修复以类方法设置和清除同一回调，未更改调度逻辑；本地完整 lint 为 0 errors、56 warnings，缓存相关 Chromium 测试 2/2 通过。禁止把旧候选失败或跳过的测试写成新候选通过。
- 隔离集成 run 41882465206 的 `8c0bb7b7094887db6e155408a341e724c3ebc72c` 在发布脚本预检停止；本地复现发现主线既有测试仍断言旧 `release-1-1.mjs`，而主线正式流程已使用 `npm run deploy:quick`。保留“学习推送不能发布”等断言并更新入口后，该测试 6/6 通过；该 run 的 Node 后续未运行，过时的浏览器作业和同头 PR 作业已取消，不能计通过。
## 2026-11-05：今天页直接快进主线的来源检查

- 主线 push run [42022449425](https://github.com/provestx/unnc-year1/actions/runs/42022449425)，候选及实际 checkout `2986ca278546f5a7bddbb5145117ced63c3b70f0`：`promotion_provenance` 失败，提示主线必须对应且仅对应一个已合并 PR；其余回归作业按 push 条件跳过，不计通过。
- 已确认该提交直接快进到 main，没有关联的已合并 PR；分支保护接口未启用不能替代仓库的主线来源要求。当前合并已发生，如何恢复符合流程的可发布来源由整合工作线处理，不得将本 run 或跳过的作业记为通过。

## 2026-11-06：关闭候选上传后停止

- 发布运行 [42095373185](https://github.com/provestx/unnc-year1/actions/runs/42095373185)，实际 checkout `0b298e3ff923f6fa2b97993f0e9b227607635cb7`：同次备份回读通过，关闭候选上传并记录后失败，租约释放成功。日志没有输出具体错误，根因未确认。
- 只读运行 [42141646463](https://github.com/provestx/unnc-year1/actions/runs/42141646463) 确认检查点为 `range-closed-uploaded`；旧 Worker 100%、旧暂存版本 0%，新候选尚未进入流量配置。不能把上传当作切流或验收通过。
- 只读运行 [42143163165](https://github.com/provestx/unnc-year1/actions/runs/42143163165) 确认旧活动版本的大文件通用／Office／图片开关缺失、范围开关为 false，而上传候选四个开关均为 true；其余指定资源检查通过。Cloudflare 的版本上传继承绑定取最近上传版本，可能不是部署版本；这与继承 0% 候选的现象一致。关闭候选必须显式设置四个开关为 false，上传后仍须读回全部配置。

## 2026-11-06：扫描切换的历史未结记录

- 开启运行 [42144840891](https://github.com/provestx/unnc-year1/actions/runs/42144840891) 等待 owner 围栏后失败，租约已释放；只读运行 [42146835476](https://github.com/provestx/unnc-year1/actions/runs/42146835476) 确认围栏标记及四个触发器均无，旧关闭版 100%、候选 0%，并有 22 条 sent／unknown 记录。超过原先两条的事务上限必然阻止围栏，但不能据此排除请求还遇到其他问题。
- 用户确认当前没有在途任务并要求直接切换。保留全部历史记录和费用预留，将围栏的单次遗留清单容量调整至 256；它不是实时并发数。现有并发调度与每人每日 100 题限制保留。隔离 D1 定向测试覆盖 22 条保留、超容量事务回滚、旧发送阻断、新发送与每日题额限制。

## 2026-11-06：真实候选验收未确认

- 开启运行 [42148119941](https://github.com/provestx/unnc-year1/actions/runs/42148119941)，实际 checkout `109392140c91f2e4538730b07480cc5e903dbd19`，围栏由 owner 确认后验收页面报告未确认；任务失败且租约释放。只读运行 [42150340013](https://github.com/provestx/unnc-year1/actions/runs/42150340013) 确认围栏标记和四个触发器存在、22 条历史项已登记，验收运行登记为 active，但对应上传操作、原件证明及回执均不存在。失败具体原因未知。
- 上传服务先持久化操作再开始 R2 分片；恢复在新租约下检查旧任务、围栏定义、登记归属和无上传／回执／原件证明，保存完整审计后终结临时登记，保留围栏与原数据。验收界面仅显示固定失败阶段及 HTTP 状态，不能将下一次失败记为通过或盲目重发。

## 2026-11-06：加载优化候选的回归范围

- PR #354 的运行 [42274182568](https://github.com/provestx/unnc-year1/actions/runs/42274182568) 在 Node 测试步骤失败；可见日志未提供具体失败项，产物访问返回 403，根因尚未确认，后续浏览器步骤不能记为通过。
- 本地检查发现修改共享预览脚本会触发全量回归选择。已恢复该脚本，将模拟邮箱限定在多账户浏览器测试的临时夹具中；课程导航测试按现有界面更新，同时保留权限与重复操作断言。后续以实际检查结果为准。

## 2026-11-07：普通发布遇到未完成的大文件验收

- PR #354 的回归运行 [42280547012](https://github.com/provestx/unnc-year1/actions/runs/42280547012)，实际 checkout `0df295c6e3ab4bc7a3a10fbd62855b595116ff1e`：Node 阶段通过；`practice-delete` 的 9 个场景等待已移除的用户名登录框而失败，后续未运行的浏览器测试不计通过。本地修正登录入口后，旧练习入口和历史写入准备仍不能通过；未据此判定生产功能有缺陷。
- 普通发布 [42282954732](https://github.com/provestx/unnc-year1/actions/runs/42282954732)，实际 checkout `bd9cfa700b14c0d355b256101cf8a5b063d43413`：构建通过，发布互锁因旧大文件验收未完成而在迁移和流量切换前停止。只读运行 [42317093561](https://github.com/provestx/unnc-year1/actions/runs/42317093561) 确认阶段为 `activation-live-unverified`，没有验收回执或原件证明。

## 2026-11-07：发布修订触发全量静态检查

- PR #355 的回归运行 [42318254916](https://github.com/provestx/unnc-year1/actions/runs/42318254916)，实际 checkout `5286e70854f07a81bf9d35b35a2f3e74f2ac336f`：TypeScript 通过；工作流改动触发全量 lint，已有测试文件的局部变量 `module` 触发一项错误。构建、Node 和浏览器回归未执行；手动运行专用作业按条件跳过，不计通过。
- 格式运行 [42318254832](https://github.com/provestx/unnc-year1/actions/runs/42318254832) 同样选择全量检查，报告四个既有文件格式不符。本次仅重命名测试局部变量并对四文件执行 Prettier；验证结果以实际测试记录为准。

## 2026-11-07：本地复现 PR #356 Node 回归

- PR #356 的运行 [42320336486](https://github.com/provestx/unnc-year1/actions/runs/42320336486)，实际 checkout `d0fe55782527d2ca8fa2f964e01bdfc4aeb55646`：格式、TypeScript、lint 和构建通过；Node 步骤失败但日志未输出失败项，浏览器回归未执行，CI 失败根因仍未知。
- 本地以相同基线、候选和选择器复现，规则选择 400 个 Node 测试文件；前三批 30 个文件通过，第四批发现两项旧测试预期：配置化补题仍期待金额上限拦截，PDF 原件和截图大小提示仍期待旧文案。前者改为验证现行停用金额上限后的成功路径并保留后续身份与防重发检查，后者保留大小边界和未发送断言。不能将本地发现当作已确认的 CI 原因。
- 修正后，本地重跑原第四批 10 个文件，41 项通过。对应 CI 产物访问返回 Forbidden，未重试；原 CI 的具体失败项仍无法确认，其余未运行批次不能记作通过。

## 2026-12-21 `publish-site.yml` 首页冒烟外部网络/边缘拦截

- **Run**：`50763487728`、`50764421070`（`release_kind=code`，候选 SHA / 实际 checkout：`f648199b7af524019e5e4577c2f879c63387de4c`）
- **失败类别**：外部域名解析 / 边缘访问拦截（非代码构建或 Worker 上传失败）
- **已确认根因**：
  - `50763487728`：5/5 构建、D1 迁移、Worker 上传（`756407a3-255f-4351-a761-74be1ae059cf`）及流量切换均成功，仅在 `deploy-quick.mjs` 最后一步首页冒烟报 `getaddrinfo ENOTFOUND unncstudy.online`。
  - `50764421070`：DNS 恢复后重试命中 `deploy-quick.mjs` 幂等恢复分支，确认线上已生效版本为 `756407a3-255f-4351-a761-74be1ae059cf` 并收口 checkpoint 为 `selected`，但 GitHub Actions runner 侧 `fetch("https://unncstudy.online/")` 收到 `HTTP 403`；用户 `provest` 本人浏览器实测主页与新入口可正常访问，确认属 Cloudflare 边缘规则拦截无头 runner 请求。
- **待查事实**：Cloudflare 控制台针对 GitHub Actions 机房 IP 的 WAF / Bot Fight Mode 规则放行策略。
- **最小验证**：用户本人浏览器实测 `https://unncstudy.online/` 与 `/hub` 可达，并核对 `/api/public/app-version` 对应 `f648199`。

### 主域首页现有跳转与发布检查

- [53156677004](https://github.com/provestx/unnc-year1/actions/runs/53156677004) 的候选和实际 checkout 均为 `6e436593826a92b373507d87b7c529eb218b848c`。主域首页预检收到 302，构建、上传、切流均未执行。
- 只读核对确认 Cloudflare 已配置主域页面跳转至 https://sal.salistudy.com/，主域版本接口仍直连。规则启用时间未核实。四个版本接口当时均为上一版本。
- 保持匿名手动检查，只识别主域首页的精确 302 目标，独立检查目标首页和版本，并保留主域版本及两个旧入口检查。用 tests/deploy-quick.mjs 覆盖错误目标、状态、二次跳转和版本不一致，再以 scripts/verify-study-origins.mjs 核对公开入口。
