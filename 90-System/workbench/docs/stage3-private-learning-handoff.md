<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

当前开发集成已完成至运行 SHA `0d186668ed8589a24e370c43e1114bd0a2aa1882`，PR #12/#13/#14 已合入开发分支；`2359faf586522262db3b01ebd74f10acb2aaa6e6` 仅补旧确认夹具断言。以[联合报告](stage3-development-integration-validation.md)和[契约修订 5](stage2-contract-revision5.md)为后续开工依据。本页以下分工/提案保留历史交接记录，其中“尚未集成/拟增加/下一修订装配”均描述开工时状态；旧 admin 无 UUID 的真实 owner/Secret 别名桥接仍待办。

# 全注册用户私人学习：并行接口与集成边界

开工代码基线 `7c07584ea07ef8df1668df4d770363a256f33384`，开发分支 `codex/stage2-contracts`；先读取根规则和本批用户授权。用户明确解除此前“仅 admin 持久化学习”的限制：所有真正注册且有可信 UUID 的用户均可拥有自己的作答、掌握记录和批改。固定 preview/未知身份不是可信注册 UUID；不得把全注册用户能力解释为读取其他用户或旧 admin 私人范围。网站不新增 Notion 模块。

后续唯一集成基线为 `1b28ea5a43ad9a1177f30b24239c778a1854350d`，参见[预算四门禁及来源](stage2-budget-gates-validation.md)。账户/材料两路仍保留其独立开工 SHA；PR #12/#13 和私人学习模块尚未合入。`cloud/model-egress.ts`、`cloud/model-pricing.ts`、`cloud/intake/budget.ts`、`cloud/intake/deepseek.ts`、公共入口和共享迁移均归集成负责人；其他实现不得新增真实 fetch 或 live 注册。模拟模型只通过服务器显式注入，真实价格/数据/预算装配未齐时拒绝。

## 已独立分配的两路，禁止重复写入

| 任务 | 交付内容 | 禁止修改 |
|---|---|---|
| 账号显示/登录，thread `01a13129-9c9c-76f1-8bf3-acd7160490e6` | 独占文件清单由其先报告；规范登录名和显示名分离、合成原子冲突/回滚计划。Provest 登录 provest；原普通账号 Provestx 登录 provestx；既有 destinyrr 登录不变、显示 ⁺destinyRR₊，例外仅绑定已核验稳定 UUID | 公共契约、入口、迁移、全局配置/依赖、真实账号/角色及预算回收模块；不按显示名剥符号推断身份 |
| 私人笔记/净副本，thread `01a1312a-783d-724d-8e06-81f0a49860d7` | 先报告独占文件/接口需求；本人优先自己的私有原件，未获独立干净源前不向其他人展示；净页只有原已验证确切课件上传者有资格；不覆盖既有公共原件。上传外发告知/确认方案只进入设计和合成 UI | 同上；不另开共享资格/原件旁路，不假装真实 OCR/净化已完成 |

新的私人学习实现可独立写 `cloud/learning/**`、`lib/learning/**`、`app/learning/**`、`tests/stage3-learning*.mjs`、`tests/browser/stage3-learning*.mjs` 和自己的交接 docs。现有 `cloud/handler.ts`、`worker.ts`、`accounts.ts`、`access/grants.ts`、密码重置、顶层 page/workbench、全局 Data/路由/契约、所有 migration/schema、预算/回收文件只由唯一集成负责人写；其他任务只给端口与 SQL 查询需求。三个模块均从同一精确基线建独立分支，禁止多头改迁移或复制另一身份实现。

## 私人学习内部接缝：先完成独立模块，不注册公共路由

- Actor 只使用现有 `TrustedPrincipal.kind=account` 的可信 UUID、dataOwner、grantRevision，由 IdentityPort 在每次读写和模型返回提交前重验；登录/显示名不授予权限。客户端所有输入不接受 owner/role/capability。新能力拟为 own:learning:read/write/grade，由集成负责人统一扩展枚举和逐路由白名单，不能借旧 admin role 进入 legacy scope。
- `PrivateLearningPort` 交付 open/saveAnswer/readSession/readMastery/applyValidatedGrade/archive/restore。请求统一携带 operationId、expectedRevision、稳定 session/question/source 引用；服务器注入 actor。响应 saved 只在同批 CAS、私人状态/投影/回执回读匹配 actor、operation/hash/revision 后返回。同 op 改内容 409；响应丢失同 op/hash 重试。会话/掌握/反馈不混入共享课件 DTO。
- `LearningModelPort` 交付严格 grading/follow-up/拆题 DTO 与假 fetch 控制流，不自建预算池或直接 global fetch。调用前给统一 `ModelBudgetPort` actor/目的/资源 ID、操作与请求 hash、来源许可、上下文/输出上限及阶段；预算只授予财务预留，不替代身份/数据外发许可。当前 FiniteBudgetGuard 为 intake 接缝，学习资源/专用模型账本适配由集成负责人提供，不能伪造 material_intakes 行规避 FK。
- 草稿输入、作答、反馈、掌握/复习状态及 modelJob 都按 UUID 分区；新普通账号初始私人状态为空，不能从 admin 状态复制。允许题干来源须有自己的/获准共享的来源资格，个人答案评分不共享；原有 Source/Question 稳定 ID 保留显式旧 ID 映射。
- 模型输出先严格 schema/长度/枚举/内容安全/来源核对，再写入。取消、撤权、关闭账号、版本冲突和晚返回必须 fence；未知费用不重发、不归零，所有用户/阶段共用唯一平台 CNY 池：每日 ¥10、累计 ¥100、验收子上限 ¥20。HTTP 模型阶段来自可信装配；不能由浏览器切换验收/常规来绕过上限。
- 正式删除先回收站 30 天，永久清理仍关闭；撤回本人访问不删其他有效上传者材料，注销后共享贡献显示匿名而内部唯一贡献/预算审计保留。学习实现先给状态/查询需求，不自行执行物理删除或追加共享 SQL。

真实公共 DTO/路由、登录/display 字段、管理正文 BodyTarget、预算资源桥接和隔离迁移需唯一集成负责人发布下一兼容修订后才装配。现有 revision 4 和生产路径保持；任务先做自有存储/CAS/纯服务及显式合成端口测试，回交精确 SHA、依赖/config、调用样例和未测范围。不得把模块 mock 当联合验收。

## 账号迁移只能先做只读核验与可审阅计划

生产 UUID 未在本环境核验，不能猜 admin UUID。源码 `legacyPasswordMatches` 使用 LOGIN_PASSWORD_HASH 的固定身份路径，可能没有 native UUID。由主对话已授权的 Mac 只读核实 auth 表结构、目标账号 id/规范名/role、目标名占用、已有 owner/legacy map 和按 owner 的数据/关联计数；不读取或输出密码、salt、hash、会话 token/邮箱等正文。用户确认可验证登录账号，工程查标识，用户不手填 UUID。

账号子任务已确认：legacy:admin 的旧会话 user_id 必须为空，当前 UUID-only owner 契约无法表达该已确认主体。唯一负责人需先按其最终接口证据统一 principal、全局 owner 单例、审计和会话接缝；不为新显示名生成一个新账户，不把普通 provest 升成 owner，不复制 hash、不改 Secret/密码。不能直接把客户端或登录名字符串 admin 当 owner；真正 owner 必须由可信旧认证主体及显式唯一映射取得。未核验前不选取实际 UUID、不装配真实桥接。

原子计划必须先锁定精确主体与当前 revision/凭据指纹：确认 provestx 目标未被其他 UUID 占用；同一批先将原 native provest 改成 provestx、保持其 UUID/密码/所有关系，再将已验证 admin 的现有固定主体连接到规范登录别名 `provest` 和显示 Provest，最后只改既有 destiny UUID 的显示名。任一步 CAS/唯一性/映射/审计失败整批回滚。普通注册继续 5–15 ASCII，不能通用 Unicode 去符号。此处只是方案约束，实际公共迁移和真实写入仍未获执行授权。

回滚只反向恢复登录/显示/授予状态和本人会话绑定，不删除任何主体已产生的资料/学习/费用记录，不用旧数据库覆盖新写入。旧数据继续原 scope，只有经核实的旧主人映射可读；新增管理员不继承其私人范围。真实执行仍等备份、迁移/回滚验证及具体 SHA 最终批准。

## 外部依赖状态

Mac 已只读确认 Workers Free、唯一现有小体量 D1、R2 未订阅、Queues 空；今晚不升级、充值、建资源。告知上传者 DeepSeek 外发范围并由其确认的方案已同意，先合成；这不是所有用户私密样本的 blanket 授权。安全凭据、可信价上界、live 装配、R2/替代方案、CPU/单 isolate 内存和实际可用性均仍有门禁。此前 ¥50 累计/¥10 验收及 20 次作为用户要求的说法作废；最新金额上限按同一平台的包含关系执行。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
