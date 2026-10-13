<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 9：资源装配、冻结表结构及恢复投影交接

Stage 8 的完整 CI 证据继续只属于 `6264621e1251afbd532e2ec3f25b58fb18b90b74`。新工程在 `codex/stage9-production-plan`，未重跑完整 CI，也没有更新生产流量或真实数据。资源与费用可批准动作见 [stage9-resource-operation-package.md](stage9-resource-operation-package.md)。

## 已完成并提交的主侧变更

源码提交 `b94c16391ff28ea78d11026ce3163b9c5b490304`：

- `cloud/production-resource-bindings.ts` 固定真实已知 D1 标识与拟创建的两个源 R2 名称，按 `MATERIAL_ORIGINALS` / `MATERIAL_CLEAN` 原生 handle 调用既有受审装配接口；durable work 的资源标识就是同一 D1，不新造 outbox 表、Queue 或 DO。缺绑定、别名 handle、错独立资源记录及缺 evidence 时拒绝。名称不是物理绑定或权限证据；真正生产审查根尚未安装。
- 同文件的纯配置提案核对已有 Worker/account/D1/ASSETS/RoutineFire/cron 声明，保留其他现有配置，只提议两个源 R2 绑定。当前有通用 `site-creator-r2`、额外 Queue 或配置漂移时拒绝。函数不写文件、不部署、不增启用开关，独立恢复目标没有生产绑定。
- `cloud/learning/model-ledger.ts` 将读写 envelope 对齐冻结 `0009` 所要求的 `version=1`，保留完整 start/result 的严格字段、sourceFingerprint、资源/主人绑定、用量、CAS 和幂等 hash。未改 SQL。旧不受支持的 payload shape 仍拒绝，不能将 v1 字段号误当作放宽旧数据校验。
- `tests/stage8-learning-model-ledger.mjs` 用真实冻结迁移全部 statements 代替无 CHECK 的手写学习表，夹具 session 满足真实列/JSON/FK 约束。原成功、失败、CAS、响应丢失、重试、费用与来源断言保留，新增 SQLite/Miniflare D1 均拒绝 v2 envelope 的约束检查；未 skip。

修前真实 schema 的 begin 在 SQLite 与 Miniflare D1 均返回 UNAVAILABLE（2/2 诊断失败）；原始该次工具输出未加入归档，不将诊断包装成冻结 SHA 验收。此缺陷表明原完整 CI 的测试建表未覆盖该 CHECK，不推翻 CI 对其确切 SHA/配置实际执行通过的事实。

## 绑定提交的局部证据

`docs/evidence/stage9-resources/index.json` 保存本轮只读源码/配置及实际安装依赖快照与原始输出。验收源码为 `b94c16391ff28ea78d11026ce3163b9c5b490304`，Node `v24.19.0`；不能用旧 CI 的 `v24.21.0` 替代。17 个局部测试通过，fail/skip/cancel 为 0；类型、受影响文件 lint 与格式检查的真实 child exitCode 都为 0，signal/spawnError 均为 null；源码、配置、依赖和 native 工具 hash 前后稳定。

第一个临时证据收集器在 child close 后才等待已发生的流 finish，退出 13、缺完整退出记录，未验收。修正收集器的监听时序后，第二次完整保存四组局部检查的退出及原始日志；归档 index 明确为 attempt 2。没有把首轮单独的测试 footer 充作整个收集器成功，也没有因此启动远端 CI。

## 独立实现者与集成边界

主对话独占上述 named bindings、旧学习账本接缝、共享 Worker 入口、任何 migration proposal 和最终证据/发布包。备份实现者仅拥有新增 `cloud/production-backup-projection.ts`、`tests/stage9-production-backup-projection.mjs` 及其说明，不改旧权限、迁移或入口；其冻结交付为 67fc44cac1dbf52fff2a86002a062d3aba604419 → 9b1f3667685f8653420d00dfc4cd5562780251ea，已按顺序 cherry-pick；后续由 root 修正最终列表缺口并补实际账本写入的交叉验证。

投影必须根据明确 legacy-0005 或完整 Stage 8 profile 识别真实表/列，保留原始行和 canonical SHA。原件/净副本 refs、暂存对象缺 payload hash、未完成的旧任务/批改/同步与两个模型 JSON 账本均要覆盖；captured/unknown 不擅自认定完成。缺独立 ASSETS 版本/字节 manifest 与恢复证明只能诊断 incomplete，不能接入 coordinator 签 complete backup。未知表/状态、混合部分迁移、缺匹配 tombstone 的历史对象引用均拒绝，不省略数据。

定向代码核对发现 RoutineFire 当前类没有 storage/SQL/alarm，只转发 HTTP；claim/冷却/完成状态在来源 D1 的 `cloud_sync`。这只属于 `6264621` 的代码事实，不能推定真实 DO 历史存储为空，亦不能保证外部系统已恢复。

## 下一步顺序与仍缺的证据

A 包已批准，用户把操作上限改为 US$3，实际创建交给既有 Mac Safari 任务；本 root 不重复创建。必须先按最新操作清单核实免费额度及认证范围。随后在授权动作时确认具体最小权限；创建后记录实际 UUID、私有状态及费用观察，再形成确切绑定候选，不预先配置凭据。

真实完整备份/独立恢复还需旧 ASSETS 原始字节与版本、真实数据库 catalog/大小、对象清单及安全加密 key 供给；真实装配需独立 production/admission/model 审查根及原生身份/权限证据；受保护上传发布需实际版本字节读回。当前发布命令仍关闭，不存在可由名字或环境开关自启的生产路径。平台已经阻止的独立权限任务不得另开任务、换环境或换名称复做。外部阻塞解除后才按具体范围编排真实操作，不将本轮合成结果替代它们。
