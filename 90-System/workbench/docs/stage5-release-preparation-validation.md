<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 5：离线维护守卫、完整备份预检与两阶段回退验收

运行代码固定为 `d8afec5f2d18b82110b5493171b3b5184192889f`；测试夹具修正固定为 `9d56f40a12d3e916ac8e10b51323db372700ce24`，只改两个测试文件，运行代码、公共装配、fixtures 和配置均与运行提交一致。开发分支 `codex/stage2-contracts`、draft [PR #9](https://github.com/provestx/unnc-year1/pull/9)。本批承接 `49614e42c09ef2749896262a14aa2ff632f10bb4` 的[身份变更规格](stage4-production-identity-plan.md)，只完成合成身份和一次性本地数据库可验证的维护与回退，不构成生产执行授权。[机器证据](evidence/stage5-release-preparation.json)登记40个原样归档文件及 SHA256，保留初次失败和定向复验。

## 已实现的离线控制流

维护绑定必须由服务器显式提供 `isolated-development`、准确同一个 DB 对象、合成 UUID allowlist 和 deployment revision。缺表、缺状态、未知或损坏回执均关闭写入准入；不会自动初始化 open。维护切换持久保存不可变 operation/hash/receipt，使用 CAS 和永不复用的 revision，丢响应先回读同一请求。每个异步请求冻结自己的原始维护 epoch，关门后重新开门不能使旧请求提交。普通 prepared mutation 与混合 batch 在真实 D1 批事务前后冻结 epoch 和完整回执，最后一刻不一致则整批回滚。

绑定后的公开 auth、v1/v2 业务和后台执行统一受守卫约束。closed 时登录、注册、重置表单和业务写入不可用；不会产生 nonce、续期或 lastSeen 写入。审阅过的静态资源及 `/auth/me`、v2 `/me` 可只读访问，网站入口显示通用维护响应。维护控制器、离线能力、备份提供者和回退执行器没有 HTTP 端点。非 dry-run 解析/恢复调度、实际 storage mutation、队列和模型边界检查原 epoch；真正 dry-run 不写队列或调用 storage/model。open 同批核验完整身份 schema、唯一 owner、准确 F/D UUID、登录/显示名/alias、退休 revision 与外键，身份异常保持关闭。

备份预检实际读取合成数据库完整应用 schema、表列与全部行，计算实际 bytes SHA256，并把同一 bytes 恢复到**第二个独立的本地 Miniflare D1**，重读全部 schema/行及 FK。只有完整覆盖、来源 freshness 和恢复比对全部通过，才登记不可变安全摘要并签发准确 DB 的不透明端口。仅安全元数据、计数、`rehearsalPassed:true`、复制能力或自写 `SELECT 1` 检查不构成备份证明。备份原始 bytes 不写报告、Git 或 HTTP。三个维护控制表的行只在来源 freshness 中排除，仍完整包含在备份和恢复校验中。

回退 manifest 冻结真实合成 forward operation/hash、R/F/D/E、F/D 原 profile 值及物理存在性、完整备份/schema 摘要、authority 元数据和 closed maintenance 坐标。`dryRun/inspect` 只读。第一阶段单独提交准确 R 的 enrollment 撤销与不可变回执/审计，事务末端强制断言实际撤权；实际可信身份解析及重验随后拒绝 owner 能力。第二阶段由独立离线能力执行，不依赖已失权 owner 会话；先验证第一阶段准确持久证据，再 CAS 恢复 F 的准确登录/profile 或原来不存在的 profile 行，保持 D 不变并移除准确旧绑定。原生 UUID、密码、角色、grants、原生会话、私人数据及历史不改。第二阶段冲突、中断或证据异常时第一阶段不回滚，维护保持 closed，退休 R 不能重新登记或提前开门。响应丢失回读同一操作；同 ID 不同 hash 冲突，不重复插入历史。

按定向审阅另外修补材料生命周期两处低层可靠性：撤回时间取应用与数据库真实时钟的较早值，同批限制截止不晚于实际数据库提交加30天；慢应用时钟可保守提前到期。操作 INSERT 后同批核对准确八字段证据，`RAISE(IGNORE)` 不能造成业务提交但操作缺失。普通 HTTP 客户端不能注入服务端时钟或触发器，本轮未发现普通客户端利用路径。

## 精确来源的有限验收

所有正式执行前后工作树干净，源码、锁文件与对应已安装依赖指纹一致。Node24.19.0/npm11.9.0；实际 Miniflare4.20260515.0/workerd1.20260515.1/wrangler4.92.0。fixtures 从 Wrangler scope 加载 esbuild0.27.3；根安装 manifest/module/binary 是另一份 esbuild0.28.0，两者路径与 hash 均记录，不能只报根版本冒称实际 bundler。复用现有 node_modules，没有重新安装。数据库兼容日期2026-05-15、d1Persist=false、cf=false；外部 worker service 拒绝，模型只有合成 transport。

| 检查 | 实际结果及适用提交 |
| --- | --- |
| 维护守卫、完整备份/独立恢复模块 | clean `d8afec5`：14/14，fail/skip/cancel=0，28.395秒。CAS/replay/ABA、方法与混合事务、损坏回执、忽略写、身份漂移和不足备份均覆盖。原始日志完整通过；记录器只捕获组合命令 exit0，**没有单独保存 Node 子进程 exit**，不补写为0 |
| 两阶段回退模块 | `d8afec5` 初次6 pass/1 fail，exit1；失败为摘要夹具误读 D1 `_cf_` 内部表。保留全部应用表及独立覆盖断言，修正后在 clean `9d56f40` 只跑失败 D1 场景：1/1、实际子进程 exit0，原6项不重跑 |
| 实际 auth/HTTP/D1 联合维护与回退 | `d8afec5` 初次5 pass/2 fail，exit1；两处精确错误码预期有误。保留并加强权限、enrollment、状态和回滚断言；clean `9d56f40` 只复验中断第二阶段及名称冲突：2/2、fail/skip=0、实际子进程 exit0，24.094秒，原5项不重跑 |
| 材料时钟与忽略操作 INSERT 故障注入 | clean `d8afec5`：仅新2/2，0 fail/skip、exit0，5.281秒；真实 SQLite 和本地 D1、失败整批不变、相同原 op/hash 重试和 replay。原13用例正文逐字保留，没有重跑或算成本轮通过 |
| 默认未绑定身份兼容 | clean `d8afec5`：定向3/3、0 fail/skip、exit0；UUID 本人能力、旧 admin/preview 不提升及注册显示/大小写唯一性 |
| Worker/server/RSC/client/SSR 构建及非增量类型检查 | clean `d8afec5`：全部 exit0，原始输出归档；既有 chunk/plugin/proxy/动态路由分类提示保留 |
| 受影响静态检查 | clean `9d56f40`：20个文件 lint/format 全部 exit0，前后 source/install hash 一致 |
| 可审阅迁移计划 | `d8afec5` 和 `9d56f40` 准确源码 metadata 输出成功；未知/不一致/非法 SHA 拒绝。没有数据库连接、凭据发现或迁移执行能力 |
| GitHub Actions | `9d56f40` [38312457369](https://github.com/provestx/unnc-year1/actions/runs/38312457369) formatting成功；仅格式，不是完整 CI |

各组独立陈述，不相加为发布总数，也不声称修正提交重新完整运行7项模块或7项联合测试。原先通过场景只在原提交、相同配置/依赖和明确源码范围内复用；受影响失败均有新定向结果，没有删除断言或 skip。`d8afec5→9d56f40` 378项源码/配置指纹仅两个测试文件不同；详细原始状态、命令、SHA 与依赖见机器证据。材料运行源码已改变，原13项仅为历史证据。

预算/定价/出站五个关键源码及 budget/learning bridge 七文件相对496基线逐字不变，历史预算21项仍绑定[原提交/配置/依赖](stage3-development-integration-validation.md)，不计为本次执行。统一人民币池仍为北京自然日10、累计100、验收20包含累计；报价目录与真实执行器仍未开放。维护改变了 runtime/module 装配，不能据此宣称旧解析和学习全链路完全未改或重新通过。

## 装配前提与生产人工步骤

维护装饰必须在准确 DB 对象准备 statement 或接收请求**之前**绑定；其他 handle 或绑定前保留的原始 statement 不会被追溯包装。生产适配必须统一连接并明确全部 mutation 入口。可信 storage/queue/model adapter 还必须在实际副作用边界检查原 epoch，守卫无法撤销已经派发的外部动作；当前分类端口没有内部真实派发回调，live 执行仍关闭，不能把模拟适配证明当生产外发保障。

备份只支持最大8MiB的合成完整 SQL artifact，拒绝不支持的 SQL 值；restore callback 是可信服务端边界，必须恢复独立资源，不能伪造另一对象指向同一生产库。当前实际演练为独立本地 D1，没有生产全量备份 provider、R2/其他资源覆盖、生产准入装配或自动开门。预检的行读取包含合成私人数据，只在显式合成范围内授权；生产身份审阅仍限定非秘密元数据，生产完整备份须另行明确受控适配与授权。

不可自动执行的下一步是确认真实 F/D 稳定身份及现有 schema/资源清单；审阅维护配置和全部写入口、已有资源的完整备份与独立恢复演练；批准生产 migration/config/部署与维护窗口；在 fence 内按冻结计划先撤权回读，再独立恢复名称/绑定；按批准的受控登录与旧 admin 恢复探针核验后才人工解除维护。任何权限异常、后续业务变化、名称占用、备份不足或回执不一致都停在 closed，提交新的精确恢复计划。真实身份读取、真实授权/改名、生产迁移、部署、实付模型和新增收费资源本批均未发生。

[Cloudflare资源依据](stage5-cloudflare-readiness.md)附官方 HTTP CPU 与 isolate 内存规则；当前没有代表性真实文档的 invocation CPU、实际套餐/cpu_ms 或日志配置证据，不能判定必须升级。Node/workerd RSS 和测试 wall time 不能替代 isolate 指标。真实扁平笔记分离/可靠题 proof、跨资源恢复、私人答案保留及物理清理政策、当前报价/真实结算执行器仍待后续批准范围，网站没有 Notion 模块。

## 可直接转交的文件职责

从运行 `d8afec5`、测试修正 `9d56f40` 及本报告所在文档提交继续，保持独立开发分支。A 只拥有 `lib/access/release-maintenance.ts`、`cloud/access/release-maintenance.ts`、`tests/stage5-release-maintenance.mjs`、[维护说明](stage5-release-maintenance.md)：提供同DB opaque 离线能力、open/closed epoch checks、真实完整备份/恢复及只读预检端口。B 只拥有 `lib/access/owner-rollback.ts`、`cloud/access/owner-rollback.ts`、`tests/stage5-owner-rollback.mjs`、[回退说明](stage5-owner-rollback.md)：消费 A 注册端口，冻结 manifest/forward/phase1证据并实现先撤权、后恢复，两阶段不自动开门。

唯一集成负责人拥有认证/路由/入口、runtime/module、共享契约/fixtures、proof/预算/D1装配及 migration 清单。新增 SQL0011 的三张维护/备份表、不可变历史、阶段唯一索引、退休 enrollment/open 触发器均未注册；SHA256=`5ac052c2c8b9252260a1d281e5574e5cf48c9b6d7664f1eddbfa6be45608de34`。SQL0009/0010原字节不变。实现者只提交精确端口或 SQL 需求，不能自行写 migration 或生产准入；跨模块安全/恢复验收由集成负责人统一处理。

在应用目录运行 `node scripts/stage5-release-plan.mjs 9d56f40a12d3e916ac8e10b51323db372700ce24` 只生成准确源码的审阅元数据；执行器 `dryRun` 的实际只读验证由上述合成测试覆盖，没有生产 CLI、HTTP 或执行指令。交接不含密钥或备份正文。
