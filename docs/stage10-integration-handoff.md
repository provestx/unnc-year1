<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 10 工程集成与剩余准入条件

最新完整结果：`7793ad4c7c5da386b3eda1d78172c15426ef0ccf` 的 [38499913153](https://github.com/provestx/unnc-year1/actions/runs/38499913153) 全部回归 success，122 文件 Node 2061 pass，29 浏览器文件选择/实际执行/唯一均 29，生产两 job skipped。此后只归档根目录文档/证据，不声明新文档 HEAD 重新构建已经受测。精确范围及产物读取边界见 [stage11-ci-acceptance.md](stage11-ci-acceptance.md)。下文保留本阶段各轮真实边界。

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

## 本地冻结验收

最终工程 SHA `eb3667016f3fa9fccd62202e0a48be02185b6800`，Node `v24.19.0`。聚合故障与冷启动测试 8/8 通过，fail / cancel / skip 为 0；完整非 incremental 类型、受影响文件 lint / format 的实际 child exitCode 都为 0，signal / spawnError 为 null，源码/配置/实际安装依赖/native binary 前后稳定。summary SHA256 `9406a1dfd25d31cf59ede0d98c36594fde8e494771474071a8c10504e6115023`。

初次集成运行 `efaa84ea6ab5c0bd744a57bc1b51a5c1cdf21b47` 的整体 208-case 结果为 201 pass / 7 fail；不能称整体通过。根因是新夹具缺少 private/no-store 元数据、空目标首次任务捕获误套正式列约束，以及两个新测试夹具/错误码接线；全部历史 raw 保留，未删旧断言或 skip。该 8-case 聚合文件全部排除复用，最终重新跑完。其余 200 cases 的代码/测试/配置/实际依赖 hash 与最终 SHA 相同，按 `docs/evidence/stage10-integration/reuse.json` 绑定复用；静态 lint 原 producer 存在一个 unused type warning，exitCode 0，不隐藏为无 warning。

委派 producer 新 41-case 与 reader/broker 新 72-case 原始证据分别在 `docs/evidence/stage10-assets-delegated/index.json`（51 members，index SHA256 `e6a547efef06258ee0ffae2a042fe350ecc8479cabc7250fb6a686efa183917e`）和 `docs/evidence/stage10-command-delegated/index.json`（4 members，index SHA256 `fd8388363b7e40f317d864fc3d99ea34213b5874b3a1d590609025172a3e374c`）。root 本地原始证据 43 members 的 index SHA256 `31abdf28bb75d83a77fc4306c63f44d0794f1f0ab68cbfccf7ecc65f7ae3f71d`。原提交/最终源码字节与各自实际 SHA 分开记录，未把委派通过当作 root 整体通过。

当前 shell `gh run list` 查询 Actions 返回 Forbidden，未修改凭据；现有 GitHub 连接只读查询成功。下一次开发分支 push 仅触发回归 CI，生产保护尾段条件与 hash 未改。云端完整 CI 结果需绑定实际 checkout 后另补，以上不声称完整 CI 已通过。

## 首次完整 CI 与后续工程缺口

`62add53fdb456a910517faf42bee2b3bffdd53aa` 已推送，draft [PR #27](https://github.com/provestx/unnc-year1/pull/27) 指向 `codex/stage2-contracts`；[38497615338](https://github.com/provestx/unnc-year1/actions/runs/38497615338) 实际 checkout / event SHA 相同。文档 3、runtime 207、122-file Node 2061 全部通过，类型/lint/格式/构建通过（lint 31 warnings / 0 errors）。浏览器 29 选择、21 执行、前 20 文件通过，第 21 joint-preview 2-case 中颜色读取 1 fail；后 8 未执行，生产 job 均 skipped，整体 CI 失败。原日志与已执行范围在 `docs/evidence/stage10-first-ci/index.json`；ZIP 下载引用本执行环境 HTTP403，未把未读 artifact 内容当作确认数据。

真实 R2 候选绑定尚不能执行审批：当前命令明确只支持 select-existing-version；新增 bindings 的独立审批增量及未部署候选上传流程仍缺工程接入，现有同 binding 校验继续有效。已知固定 Worker / 桶 / restore UUID 不能代替权限范围及上传回执方案。真实备份/恢复还缺 authoritative ASSETS inventory、全写路径 native 一致性、真实 key / 存储 providers，实际数据量、真实数据保留及费用尚不能准确估计。现在不请求这些生产操作批准；A 包 US$3 / 空资源七天范围不扩展。

CI 颜色失败已受控定位到 descriptor 重挂时旧 badge 脱离 DOM 的同一空值机制；保留 private eligibility/questions 的产品重置，仅修浏览器测试当前节点读取，并增加真实 metadata 暂存/释放覆盖。原文件在 source `2a0ade947b93d93f9c3a5e074e30d5325169f67b` 完整 2/2 通过；所有原断言、20s / 默认30s等待与之后 Bob 隔离均保留。稳定的 source / 全安装依赖 / Node / Chromium ELF 与六个实际生成文件记录在 `docs/evidence/stage11-badge-fixed/index.json`。完整新 CI 仍需下一 push 的真实 checkout 验收，首次失败状态不抹除。
