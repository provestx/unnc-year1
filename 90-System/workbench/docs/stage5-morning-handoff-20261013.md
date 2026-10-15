<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 2026-10-13 晨间交付状态：只读核对固定候选

首次只读核对时间：2026-10-12 21:58 UTC／北京时间2026-10-13 05:58。核对对象固定为 `d66c65c982bd8f8fe9b0ab95a8d0c960e636f0e2`，分支 `codex/stage2-contracts`。首次核对未运行测试，保存本汇报及[只读核对结果](evidence/stage5-morning-handoff-readonly-20261013.json)。后续按明确授权于北京时间06:06只补一个本地合成D1备份/独立恢复场景，新增[独立子进程证据](evidence/stage5-single-d1-backup-20261013.json)，不改运行代码或原14项记录。没有启动用户预览端口、连接Mac、查询生产、调用模型、配置资源或执行永久清理；证据保存后暂停新增开发，等用户早晨的预览与外部验收决策。

最终运行代码为 **R=`d8afec5f2d18b82110b5493171b3b5184192889f`**；测试修正为 **T=`9d56f40a12d3e916ac8e10b51323db372700ce24`**。R→核对对象只有两份测试修正及docs/evidence。378项源码/配置与T验收后的hash一致，40份Stage5归档hash全部一致。下列各组按自己的执行SHA、配置、锁及实际安装依赖复用；没有把历史数量累计成R或T的全量验收。

## 1. 预算

**代码：** 最终R内共享人民币池、跨午夜占用、幂等结算、unknown保守占用和默认拒绝出站已实现。当前预算源码最后变更为 `0d186668ed8589a24e370c43e1114bd0a2aa1882`；价格/中央出站/DeepSeek/grader/followups五文件仍与 `1b28ea5a43ad9a1177f30b24239c778a1854350d` 一致。当前预算与learning bridge七文件与Stage5记录一致，不能把budget.ts整体称作仍为1b源码。

**合成／本地D1：** 原四门禁在clean `1b28ea5` 有21项预算及2项最终中央门禁证据；学习预算桥接后clean `0d186668` 又有其自身21项预算回归。两批不相加。旧dirty的23/60项只保留其支持范围。[预算报告](stage2-budget-gates-validation.md)、[Stage3证据](evidence/stage3-development-integration.json)、[Stage5源码复用范围](evidence/stage5-release-preparation.json)。

**真实外部：** 未验收。可信CNY报价目录为空，严格输入上界及当前人民币价未核验，live执行器未注册；unknown不是零费，不能重发或退款。**生产：** 新池及真实执行链未启用。已批准北京自然日¥10、累计¥100、验收¥20包含累计；金额、全局池和DeepSeek方向不再重问，金额授权也不替代文件外发许可。

## 2. 注册用户私人学习

**代码：** 最终R具备可信UUID本人范围、可靠来源开练习、作答保存、模拟评分、掌握/历史、归档与恢复；答案/评分/个人任务不共享。本人材料库、名称大小写与原5–15ASCII约束接通。Stage4增加资格epoch与可靠匹配旧答案只读；其learning核心与R一致，但Stage5公共维护装配已改变。

**合成／本地D1：** clean `0d186668` 首次公开HTTP10/10、React/本地D1浏览器3/3；Stage4完整组合固定 `2abce3b6202369b11d6ee12d2d0148e4f796aabb` 的HTTP13/13、浏览器3/3，定向learning service6/6、client10/10。`48a3e074f6e6996a73d4771016e19b24b1cc9be8`只追加竞争场景1/1。这些保留在各自源码与配置，不称R重新全跑；本轮新装配后的整体私人学习/浏览器回归未执行。[Stage3](stage3-development-integration-validation.md)、[Stage4](stage4-development-integration-validation.md)。

**真实外部：** 真实可靠题proof、真实评分语义/准确率和付费批改未验。**生产：** 本候选私人写入链尚未启用，旧生产账号403记录不能当新链已上线。

## 3. 集成与材料生命周期

**代码：** 最终R内上传→模拟分类/待办草稿→本人修改确认入库、版本/hash/收据/贡献者、本人原件优先、同确切版本资格、净页失败无原件共享回退已接通。Stage4的非UUID旧owner桥接/任免审计、全部有效本人收据撤回、30天持久回收站/捕获集合恢复和匿名贡献者投影已实现于合成范围。Stage5新增维护epoch/CAS/完整回执检查、合成完整备份/独立D1恢复、先持久撤owner enrollment后独立恢复名称的两阶段执行器；第二阶段失败保留失权和closed。数据库真实时钟上界及同批准确操作证据检查也在R。

**合成／本地D1：** Stage4上述13/3联合证据及模块记录属于Stage4来源；R的新材料低层故障仅2/2通过，原13正文保留但未重跑。R维护原始日志14 pass/0 fail/skip/cancel，有独立child退出码缺口。后续clean `c4625e59ca42919c3bc2bae2cc72c50fe98f8cda`只补选定D1备份恢复1/1、实际child status0/signal=null，原14项缺口不追溯更改。R回退初次6 pass/1 fail、HTTP初次5 pass/2 fail；T仅重跑失败D1回退1/1和失败HTTP两场景2/2，实际child exit0，其余6/5不重跑。没有一个T完整7项回退或7项HTTP执行记录。[Stage5报告与全部原始证据](stage5-release-preparation-validation.md)。

**真实外部：** 原件存储、净页、可靠题、密码/身份及模型均为合成；没有生产R2或真实用户闭环。**生产：** 没有真实改名、任免、迁移或启用。既定账户目标及30天规则不再询问。

## 4. 真实AI／OCR／净化及出题

**代码：** 有界PDF.js/ZIP/XML解析、格式与安全拒绝、严格草稿schema/长度/枚举/内容安全、页级净化与可靠题验证端口已实现。净化端口需要可信独立底稿与证明；模型自述、客户端proof或零annotations不能取得共享资格。缺真实OCR适配时拒绝，不能制造文字。首次课件优先既有可靠初始题，近重复只建议本人确认。

**本地真实文件与合成验证：** 历史受限workerd确实读过真实文件：46页PDF/13208字符、22页PDF/6906字符、13页PPTX/1923字符成功；另一PPTX和DOCX因外部关系/主动内容等安全策略拒绝。执行源为dirty `d06b5b185a69af35d9ee36bf195e1d0dafaac5c6`，源码归档 `4d163fae1325d8c17827b1b143b18d94ada5f65c`，不是R的新执行。parser与cleaning核心仍与4d一致；旧clean `f9ee25ccf594e0628a94f10b0dfbe64231ecfd74` 的定向解析证据存在，整体66项组合包含已变化模块，不能整组代称当前通过。[真实样本元数据](evidence/stage2-worker-real-samples-1.0.json)、[来源与局限](stage2-1.0-validation.md)。

**真实外部：** DeepSeek实际分类/评分、真实OCR、扁平笔记分离、逐页净化质量和可靠出题proof均未验收。22页零annotations的旧发现不能证明没有扁平笔记；workerd新样本记录没有重新测该数量。没有成功的真实DOCX样本；模拟净页/题/评分不是实际语义质量证明。**生产：** 未启用；真实出站、Files API及付费模型关闭。

## 5. 生产资源／迁移／备份

**代码：** R已有只生成metadata的准确源码迁移预检、版本化维护与合成备份/回退控制流。SQL0006–0011仍为未注册提案，0009/0010原字节不变；0011的SHA256为 `5ac052c2c8b9252260a1d281e5574e5cf48c9b6d7664f1eddbfa6be45608de34`。[审阅清单](evidence/stage5-release-preparation/stage5-current-review-plan.json)、[生产身份规格](stage4-production-identity-plan.md)。

**合成／本地D1：** 实际完整schema/所有应用行/外键恢复到第二个独立本地D1并逐项重读；安全元数据或声明成功不足。artifact限8MiB及已支持SQL标量，没有生产全量备份格式批准。维护必须在同DB准备statement/接收请求前绑定；已有其他handle/旧statement不追溯包装，外部storage/queue/model适配要在实际派发边界检查epoch，不能撤销已派发动作。

**真实外部：** 未核对真实身份/schema/resource/套餐；没有生产完整D1+R2等跨资源备份/独立恢复、production provider/准入装配或受控登录恢复探针。**生产：** 未迁移、部署或新建资源。按本轮前提“Cloudflare Free/R2尚未开通”，资源启用、私有存储/队列选择和实际费用条款需用户决定；不凭源码绑定或本地D1推定R2已开。Free的HTTP10ms及两套餐128MB/isolate仅为既有官方规则证据，没有代表性文档invocation CPU、实际cpu_ms/套餐/日志，因此没有必须升级的结论，RSS/wall不是isolate指标。[资源边界](stage5-cloudflare-readiness.md)。

## 6. 最终回归、易用性及发布

**代码／开发证据：** R的Worker/server/RSC/client/SSR构建和非增量类型检查exit0；默认未绑定身份定向3/3。T的20文件lint/format和准确源码metadata检查exit0，未知/错SHA拒绝。d66的[38313454687](https://github.com/provestx/unnc-year1/actions/runs/38313454687)仅formatting成功；没有最新候选全套CI、浏览器组合重验或真人易用性签收。旧586 Node/178浏览器完整CI属于生产 `0253f5106e8957aedf013c3d57788352908371a2`，不得转记1.0。

**真实外部／生产：** [PR9](https://github.com/provestx/unnc-year1/pull/9)在d66交付时为draft、未合并，展示1.0不等于已发布。最后已验收生产基线为v0.5.13／0253，main后续文档为 `f8615ec98583776e36b5aaa560a0d6a5ab1d084d`；本轮未重新探测线上。部署、生产最终回归、真实文档质量/资源和最新候选真人体验仍未完成。永久清理关闭，网站不增加Notion模块。

## Stage5三处初次失败与最小补证

1. 回退D1摘要夹具枚举了后端内部 `_cf_METADATA`，读取key触发 `SQLITE_AUTH`，在执行器干运行前失败。T只过滤内部表，同时新增“每个应用表都与完整备份表集合相等”的独立断言，完整业务行摘要保留。
2. 已撤权但旧binding尚未移除时尝试open，既有身份不变量正确返回 `FORBIDDEN403`；测试误期待 `UNAVAILABLE503`。T改为精确403，closed/权限/无变更断言保留，后续真正第二阶段重试及开门已定向通过。
3. 碰撞夹具临时使destiny登录/profile映射不一致；可信身份先失败关闭为 `UNAVAILABLE503`，测试误期待失权 `FORBIDDEN403`。T在制造碰撞前、恢复映射后分别证明owner403，在不一致期间同时证明resolve/revalidate503、enrollment0与全部摘要不变；没有放宽为“任意错误”。

核对git diff确认T仅修改 `tests/stage5-owner-rollback.mjs` 与 `tests/stage5-release-joint.mjs`，**没有修改运行代码或共享fixtures**。时钟/忽略写的实现修补属于之前固定R，不是通过测试失败后再改运行代码。

维护14项的原result明确写明组合命令exit0是在测试之后生成after记录，独立child exit未捕获；raw Node摘要及cleanup支持14项场景通过，但不能可靠恢复进程退出码。不能由另一个HTTP或回退结果替代，也不改原字段。现按授权只执行以下一个实际D1完整备份/独立恢复场景：

```sh
node --test --test-reporter=tap --test-name-pattern='^D1: complete backup bytes and actual independent restore issue an immutable read-only proof$' tests/stage5-release-maintenance.mjs
```

实际执行HEAD为clean `c4625e59ca42919c3bc2bae2cc72c50fe98f8cda`，维护运行代码/选定测试/fixtures/config与R准确diff为空。2026-10-12 22:06:41–22:06:50 UTC执行，父记录器 `spawnSync(process.execPath,args)` 在after记录器之前直接捕获**child status=0、signal=null、spawnError=null**；1 test/1 pass/0 fail/skip/cancel/todo，用时8.359秒。before/after同HEAD且clean，378项源码/配置、根与安装锁、13项根安装包及实际Wrangler scope esbuild/workerd二进制指纹一致；全部Node after hooks完成，没有新增遗留stage5模块临时目录。原始stdout、stderr、合并日志、结果、前后指纹和父记录器7文件归档见新证据。日志SHA256=`4c38a86dff68cc46c60706364a4c29ddb2ed39481d3fa223708e18feb3c26761`。

这只说明“选定单项在c462来源实际child exit0”，**不能追溯补齐原14项的退出码**，不代表重新运行完整集合，也不相加为15项全量验收。原40份证据及原child未知字段原样保留；若必须取得原集合进程status，旧记录仍无法满足。本次没有真实外部或生产验收。

## 今天能打开的预览与最新候选必要步骤

父对话确认的Mac `http://127.0.0.1:5175` 是**旧Stage2预览**，只能在该Mac本机且原进程仍存活时访问；不能冒称最新1.0。本轮没有Mac回读存活状态，也没有新的可确认最新候选URL。云机器的127.0.0.1不能直接从Mac浏览器打开，本轮不启动新端口或公开转发。

最新候选预览在已获准的启动机器需要：

1. 在独立目录/工作树检出准确d66，保留Mac现有5175与旧数据，不能在main上操作或复制Linux的node_modules。核对Node≥22.13、对应锁定平台依赖；证据环境为Node24.19，必要时只在新目录按lock安装。人工预览无需Playwright；后续自动浏览器验证才需要其对应浏览器。
2. 在该检出的 `90-System/workbench` 运行 `node scripts/stage2-preview.mjs --lifecycle`。默认端口0，只绑定127.0.0.1，并打印实际空闲动态地址；显式端口只能先确认空闲，不能占用5175。默认synthetic，全是合成身份/文件/净页/题/模型；`STAGE2_PREVIEW_MODE=disabled` 可关闭学习评分，仍不是生产模式。
3. 在同一机器打开打印地址，检查本人库重载、作答/反馈/归档恢复、材料回收站与合成owner登录。reload保留同一次性D1，退出/重启创建新库。启动器 `--lifecycle` 自动启用learning并装配 **stage4Fixture**，不会装配stage5Fixture；最新业务源码可预览，不自动演示Stage5离线维护/rollback，后者当前通过已有证据审阅。
4. 要由助手在Mac检出/安装/启动/检查浏览器，必须等Mac回连并实际读到其状态；用户若自己在Mac终端执行，则不依赖云端连接。其他已批准机器可以准备同机loopback，用户跨机器浏览需要另审访问方式，本轮不建立。源码阅读、证据核对和文案无需Mac；R2、Cloudflare套餐及模型凭据都不是合成本地预览前提。

## 可以继续离线与至多五项用户决策

本次授权单项退出码补证完成后，**暂停新增开发，等待用户早晨的预览与外部验收决策**。后续另有明确指令时仍可离线处理合成适配/预检、维护回退证据、既有parser受限真实文件可行性、净化底稿/proof设计、资源测量方案及候选易用性检查清单。缺真实模型/资源不能阻止这些工作，但模拟不能代替真实质量、云端限制或生产恢复验收；本次不自动继续。

真正尚待用户决策只有以下五项，均不重问预算金额、账户目标或30天回收规则：

1. 是否进入受限真实DeepSeek/OCR外部验收，以及允许外发的样本/私人数据范围；用户亲自配置凭据。先完成可审阅价格/输入上界/live执行器绑定，不能仅交key或开env即执行。
2. 真实净化的独立无笔记底稿或人工可信对照来源。没有来源时不能承诺扁平笔记能恢复干净正文，不能臆造可靠题。
3. 生产私有对象/队列采用及是否开通已有免费额度下R2等资源；实际条款/配额与费用风险需审阅。当前不要求升级付费套餐，也不创建资源。
4. 是否允许开始生产身份/schema/已有资源的只读核对，并在完整可审阅备份/恢复/维护包及候选体验确认后另批真实执行窗口。现有账户目标保持，真实迁移/改名/授权/部署没有被开发授权覆盖。
5. 私人答案及不可变操作历史的长期容量/保留/匿名化政策与另批物理清理范围。这与已确认30天材料回收站不同；当前保留历史，永久清理不自动开启。

生产没有因保存此汇报发生动作，原40份证据不改，原始测试失败与退出码缺口完整保留。
