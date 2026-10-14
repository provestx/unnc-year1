<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 10 工程集成与剩余准入条件

本轮从 `6112ee8641eda611e5ef026ef419f69e1419c50a` 接续，仅补齐离线工程；当前仍无生产准入。必要开发分支 push / CI 已恢复授权，真实绑定、真实备份恢复、密钥权限、付费调用及新增费用仍需各自具体动作批准。独立权限安全审计任务 `01a13366-a4ac-7078-b6df-3b2a6dd230c8` 仍阻塞，未重试、替代或绕过。

## 接口与职责

- `cloud/production-legacy-assets-producer.ts`：实现者独立分支仅此 producer、专属测试与说明。固定版本 ASSETS 完整 inventory/byte graph → 固定 AES-GCM 制品 → 解密制品恢复独立 `assets/` namespace → 两侧完整列表/逐字节读回。持久 CAS operation、fixed-ref owner 和完成 watermark 约束重试；complete 目标缺失或损坏拒绝修补。`withSession(port, session)` 接收全部声明资源，整段 callback 需由真实 native provider 排除其他写者。
- `cloud/production-backup.ts`：root 独占。新增 `recover(expectedSummary)` 只读路径，实际重开固定密文制品、捕获源与目标完整图并重算摘要后才 mint 新私有证明。摘要本身无能力。`onPrepared(expected)` 是首次目标写入前的 server-owned 持久准备回调；准备摘要也只是待核对声明。
- `cloud/production-backup-aggregate.ts`：root 独占。自己构造真实 D1 adapter/projector；actual source capture 同时形成 snapshot witness 和 ASSETS proof，并核对预读 hash。主备份与伴随 ASSETS 的 epoch / snapshot / 资源 namespace 由这些已绑定端口连接。target D1 / original / clean、两个 protected repositories、独立 journal / native fence / aggregate CAS 全部在同一声明 scope。
- `scripts/reviewed-version-content-reader.mjs` 与 `scripts/reviewed-publish-command.mjs`：命令实现者只拥有两新模块、专属测试与说明；root 独占 `publish-cloud.mjs`、工作流与集成。reader 固定官方 Wrangler 4.92.0 实现所用 `/content/v2?version=<UUID>`，严格检查实际 multipart，不回退 latest。broker 使用私有注册句柄，独立行动审批根、固定目标、冻结 baseline、真实 reviewed build verifier；命令行和 env 不能安装 provider。

当前生产 registry 为空。保留资料 CLI 先进入 broker，默认在配置、基线 env JSON、私有正文、租约和凭据操作前失败；旧 `UNNC_RETAINED_VERSION_ID / UNNC_RETAINED_BASELINE` 保留资料发布分支已删除。已有关闭入口断言保留；旧非 retained 发布行为不借本轮启用。

## 聚合状态与恢复

独立持久记录先 CAS 保存 `unnc-production-backup-prepared-v1 / core-prepared`，读回后才能写目标；完成实际 source/target/artifact 与 ASSETS 核验后，以准备记录 hash 为 CAS 前置条件保存 `unnc-production-backup-aggregate-v1`。提交后再次核对所有证明与记录，才返回私有 aggregate proof；两种记录均 `grantsProductionAdmission:false`。

最终 CAS 前断开但目标完整：同 operation / scope / epoch 冷启动实际核验后可推进 complete，不重新 seal 或覆盖目标。CAS 丢回执：读取同 scope native 持久 receipt 与同 record，拒绝盲目重写。部分 D1/R2 restore 或目标损坏：保持失败证据并拒绝覆盖；需要针对确切临时资源、原 namespace / operation 的恢复或新独立目标方案，不能换 operation 接管固定 ref。

构造时捕获端口函数、物理 handles、namespace、epoch 方法和 limits；D1 与其 durable-outbox 共用实际 handle。控制记录不能落入任一被捕获数据范围，shared R2 必须显式互不重叠 prefixes。真实 full-scope native exclusion provider 仍缺失，不能用版本标签或返回 true 代替。

## 验收口径与生产阻塞

新测试使用冻结真实 SQL、临时 SQLite / D1 / R2 与临时不可导出 key；它们是本轮工程证据，不能冒充独立权限审计或真实生产备份证据。委派证据与最终 root 集成证据分别绑定实际 source SHA、配置、安装依赖、native / Node 二进制及真实 child exit/signal。

CI 仅把 `codex/stage9-production-plan` 加入原有两个回归 job 白名单；受保护生产发布尾段 SHA256 保持 `6a7e9706e3e2f85ad834ecd9c588c71de68196f38ef847628feed5ef646fce80`。不以历史 Stage 8 / 9 CI 替代本轮变更验收。

继续阻塞生产：独立权限安全审计、真实 exact-version ASSETS inventory/bytes provider、全资源 native exclusion / guarded mutation provider、真实 protected crypto 与独立持久存储配置、实际备份恢复核验及独立 build / action approval 根。A 包 US$3 空资源批准不覆盖这些动作。当前未改变生产迁移、绑定、流量、真实账号/权限或 provest / destiny 数据，也未调用付费模型。
