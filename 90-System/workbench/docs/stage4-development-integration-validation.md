<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 开发候选：旧管理员、材料撤回与恢复联合验收

本页保留Stage4历史结果。后续离线维护、备份预检、两阶段回退及生命周期低层可靠性结果以[Stage5报告](stage5-release-preparation-validation.md)为准；不能把本页旧通过数代称维护装配改变后的完整验收。

运行代码 `38a7868433585e0ac32c339c31211b17fa1172ae`；完整联合测试固定在 `2abce3b6202369b11d6ee12d2d0148e4f796aabb`。后续 `48a3e074f6e6996a73d4771016e19b24b1cc9be8` 只追加一个竞争测试，原13项逐字保留、运行代码一致。开发分支 `codex/stage2-contracts`、draft [PR #9](https://github.com/provestx/unnc-year1/pull/9)，北京时间2026-10-13完成。没有合并 main 或发布。源码、配置、实际依赖及原始/归档日志 hash 见[机器证据](evidence/stage4-development-integration.json)。

本批从 `122a2993bc84e5f201026706e7091245b55478fc` 继续，只连接本批边界，不重跑前轮全部模块或全库审计。[前轮报告](stage3-development-integration-validation.md)保留为历史证据，旧未完成列表以本报告为准。

## 实际开发闭环

公开 auth 表单通过原 Secret verifier 的**合成密码**验证 `ProVest`，新 v2 NULL-user admin 会话同批登记准确 owner binding revision，返回稳定 `legacy:admin/Provest` 的非 UUID 平台 owner。现存 admin cookie、旧签名 cookie、从旧 `admin` 入口重新登录均不自动提升。原普通 Provest 同一 UUID 改为 `provestx/Provestx`，destiny 同一 UUID 保留 ASCII 登录及 profile，仅显示 `⁺destinyRR₊`。这些都是隔离数据库的合成身份，没有真实账号/密码/Secret变更。

owner 界面只显示平台任免和专用正文审计；不能进入 UUID 材料、课程、任务或私人学习入口。查询准确原生目标后任免使用原 wire hash、target grant CAS、准确 owner session/enrollment 与绑定同批 gate；重试不重复授权或审计。正文读取必须先持久 approved 审计、重验权限、读正文、成功审计再响应，审计丢失或被忽略时不返回正文。新增特权角色仍撤销此前 reset tickets，不能获得原 admin 私人范围。

本人库选择正式材料，可撤回自己同一确切版本的**全部当前有效收据**；重载回收站保留30日墓碑，恢复重新核对捕获收据及本人原件实际 bytes/hash/metadata。已被其他机制独立撤销的收据不恢复。撤回后原件旧 URL 不能绕过资格读取；他人同版本有效上传者继续读取自己的原件、已验证净页和初始题。零其他引用仅标回收保护，不删版本/题/净页/原件；不明引用保持 retain，永不猜0或回退共享私人原件。exclusive 到期及数据库真实时钟守卫有效，永久清理关闭。

服务端可信停用状态在本人库和所有确认路径（包括旧回执 replay）投影匿名 `{deleted:true}`，移除旧贡献者 UUID 与显示名；停用目标查询为空，手填 UUID 无法获任。内部停用 helper 只接受显式合成 UUID allowlist，撤销其会话/reset tickets，保留用户稳定 ID 和私人数据；没有公共生产删号 API。

## 资格、并发与恢复

- 新确认事务把准确 native session 和 material lifecycle 状态/revision 一起冻结到最后 D1.batch；撤销会话或在 prepared confirmation 最后提交前完成撤回，正式任务/题组/收据/贡献者/操作证据整体回滚，不会重新授予上传资格。
- 竞争撤回同一 expectedRevision 只一项成功；提交响应丢失保留原 op/hash/content，重试回读唯一持久回执。恢复只恢复墓碑捕获的收据集，并核对原撤销时间及当前 payload，不能越过期限或恢复他人/独立撤销的资格。
- 每次撤回/恢复改变资格 revision。即使恢复后 receipt payload 字节完全相同，旧迟到批改或旧 source 写操作仍拒绝，grade/mastery 无残留，不重发模型。
- 恢复后的可靠题内容与历史相同时，原答案保持可读并返回 `readOnly:true`，界面禁改/禁批改，仍可归档。proof 或题内容不可靠继续拒绝。用户重新开同选题的新练习取得新 fingerprint，可保存并模拟批改；私人答案与评分不共享。
- 所有 endpoint 保持严格 method/path/query/schema/Origin/CSRF 和 private/no-store；客户端提交 owner、receipt 集合或时钟字段不能授予权限。默认未绑定旧装配不查询新增表或自动获得 owner。

## 固定来源的有限验收

Node24.19.0/npm11.9.0，实际 Miniflare4.20260515.0/workerd1.20260515.1、Playwright1.64.0/Chromium151.0.7922.173、esbuild0.27.3；现有 node_modules 复用，根锁文件、安装锁文件和包 manifest/entry hashes 均记录。默认实际一次性本地 D1（d1Persist=false，cf=false，兼容日期2026-05-15），SQLite 临时库；拒绝外部服务。原件是私有内存存储夹具，源、净页、proof、密码和模型全是合成数据。

| 检查 | 固定来源与结果 |
| --- | --- |
| 公开 auth/HTTP → owner/审计/撤回恢复/匿名/迟到评分 | clean `2abce3b`：完整13/13，fail/skip/cancel=0，124.028秒；前后 source/lock/install hash一致 |
| 实际 React +公开 auth/HTTP +本地 D1 | 同一 clean SHA：完整3/3，0 fail/skip，77.152秒；147项 source/lock、9项安装依赖和 Chromium 前后一致；逐场景无外网/页面异常/浏览器存储 |
| prepared confirm 最后 batch 前发生真实 HTTP withdraw | clean `48a3e07`：仅新1/1，0 fail/skip，7.752秒；原会话仍200、所有新正式写入回滚；运行源码与2ab一致，未重跑旧13 |
| legacy owner 模块 | clean `2abce3b`：19/19（17SQLite/schema、2实际D1）；独立 owner fixture DDL，不能代称完整SQL10验收；SQL10由公开联合fixture实际应用 |
| material lifecycle 模块 | 同一 clean SHA：13/13（9SQLite、4实际D1）；到期、缺失bytes、独立revocation、未知引用与事务回滚 |
| lifecycle HTTP client | 同一 clean SHA：13/13；严格DTO/hash/readback、失响应保持op及迟到scope响应拒绝 |
| 受影响私人学习 service/client | 同一 clean SHA：定向service6/6、client10/10；本人/跨UUID、可靠来源、准确会话/source同批守卫与回执读取；不重复旧145集合 |
| 原生身份/reset票保护及原生正文审计兼容 | 同一 clean SHA：identity7/7；audit4个顶层场景含10个Node测试全通过，覆盖approved/读取/完成失败与权限变化 |
| GitHub Actions | `48a3e07` [38306976173](https://github.com/provestx/unnc-year1/actions/runs/38306976173) formatting成功；只为格式，不是完整CI |
| Worker/server/RSC/client/SSR构建、TypeScript、受影响样式 | 同一 clean SHA 全部 exit0；45文件 lint/format通过；48追加测试文件单独style通过，检查时仅证据文档dirty、测试hash前后一致。既有 chunk/plugin/proxy/动态路由分类提示保留，不是云端性能指标 |

各组独立陈述，不与前轮/三路模块计数相加。13+新增1是两个明确来源的执行，不声称在48提交重新全跑14。全部完整验收前后工作树干净；后续文档提交只改 docs/evidence。没有删断言或 skip，也没有调用付费模型。

早期 dirty 组合检查曾发现独立撤销原件被恢复、错误码跨模块丢失、owner 任免 wire hash 不兼容、历史资格 epoch 与只读读取边界；已在运行提交修正。浏览器读取已被 scope abort 的 response body 夹具改为核对实际持久回执及UI效果；准确 session 撤销预期改为既有401 AUTH_REQUIRED，所有回滚断言保留。初始失败及修正验证均归档，不以早期检查代替固定SHA完整结果。

预算/定价/出站五个关键源码及 budget guard/learning bridge 相对122基线未改，历史21项预算证据仍绑定[前轮准确SHA/配置/依赖](stage3-development-integration-validation.md)；本轮没有重复运行或算作新通过数。当前确认 repository/service 已改变，因此不声称整个旧 intake 恢复依赖链源码未改。唯一人民币池仍为北京日10/累计100/验收20包含累计，报价目录为空，live无注册执行器，真实模型调用关闭。

## 预览与下一步范围

从应用目录启动：

```sh
node scripts/stage2-preview.mjs --lifecycle
STAGE2_PREVIEW_MODE=disabled node scripts/stage2-preview.mjs --lifecycle
```

loopback 动态端口由进程打印；合成 Provest 登录表单可进入owner管理，合成UUID界面可演示本人材料、回收站与私人学习。第二条关闭学习批改、保留上传分类夹具和保存；所有模式没有真实模型或凭据。当前启动机器可访问，浏览器reload读同一一次性DB，重启新建。没有依赖Mac或切换环境绕过中断。

[兼容修订6](stage2-contract-revision6.md)明确principal、DTO、资格版本和端口。[生产身份审阅方案](stage4-production-identity-plan.md)固定正向CAS、参数、准确身份前提及两阶段回退：先持久撤销enrollment，再恢复名字/解绑，retiredrevision和全部审计历史保留。Stage5另完成隔离开发fence/备份预检/rollback executor；生产准入及adapter仍未实现，不把文档或开发mode当生产准入。

仍未完成：真实身份与生产schema核实、维护fence和跨资源备份/回退/部署验收；真实扁平笔记分离及可靠题proof（22页0annotations不能证明）；完整生产注销政策；私人不可变答案证据容量/保留和经批准物理清理；核验当前人民币价格/上下文/真实出站与结算执行器。旧管理员桥接及材料回收站的**合成开发闭环已完成**，生产尚未启用。真实账号/权限/数据未变，SQL0009/0010未注册、未迁移生产，未增收费资源，网站没有Notion模块。

集成负责人唯一拥有公共契约、认证/路由/入口、SQL清单及D1/预算/proof装配；后续实现者从固定提交开独立分支，只写修订6的各自文件，提交精确端口或迁移需求，由集成负责人合入和统一安全/恢复验收。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
