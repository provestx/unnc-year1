<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 8 集成交接

唯一集成负责人拥有共享迁移、Worker 入口、maintenance 围栏、生产 authority/admission、Stage2 runtime/modules 以及跨模块接缝。三个实现分支已停止源码写入，最终接入由 `codex/stage2-contracts` 汇总；没有多头 migration、入口或真实账号操作。

| 路径 | 已交付职责 | 说明和冻结证据 |
| --- | --- | --- |
| `production-authority.ts`、`production-admission.ts`、`production-assembly.ts`、`stage2-runtime.ts`、`worker.ts`、`scripts/production-migration-ledger.mjs` | 真实模块显式装配、同 DB 全写围栏、独立初始化/开关操作、准确收据冷启动、构建 SHA 核对、D1 outbox、六个固定 migration ID 的原子 journal/恢复 | `stage8-production-assembly.md`；`evidence/stage8-integration/index.json` |
| `production-backup.ts`、`production-backup-adapters.ts` | 完整 D1/BLOB/R2/持久 outbox capture、对象元数据、有限分页、受保护 fixed-ref artifact、实际密文回读/解密和独立目标恢复 | `stage8-production-backup.md`；`evidence/stage8-production-backup/protected/index.json` |
| `model-request-proof.ts`、`model-execution.ts`、`model-domain-bridges.ts`、`learning/model-ledger.ts` | 完整 serialized request/hash/quote/一次 permit、实际领域输入、同一 CNY 平台池和两账本、未知账单保守保留、strict output/settlement、独立根与原生装配 witness | `stage8-production-model-wiring.md`；`stage8-learning-model-ledger.md`；`evidence/stage8-learning-model-ledger/manifest.json` |
| `scripts/reviewed-release-loader.mjs`、`scripts/reviewed-release-file-ports.mjs` | 独立受审根、真实源码/config/lock/toolchain/模块与上传版本 byte proof、安全文件读端、漂移拒绝、现 verifier 接入 | `stage8-reviewed-release-file-ports.md`；`evidence/stage8-reviewed-release-file-ports/index.json` |

本地统一验证绑定干净源码 `a878672a8fffd3e18412187ad2f3781750dcf01b`：13 个完整受影响文件、210/210 测试，fail/skip/cancel 为 0；TypeScript、完整 lint/format 和实际 Worker build 均 child exit 0、signal/spawnError null。前后 SHA、源码、配置、lock、实际依赖和 native binary hash 一致；实际构建有 68 个文件 hash。原日志、精确参数/时间和 hash 见统一 index。之后仅合入文档/证据；该本地 Worker 仍属于上述测试 SHA，最终候选完整 CI 应重新构建自己的 commit，不冒充上传或生产字节证据。

共享迁移清单仍为冻结 `0006`–`0011`，本轮不改 SQL；新增内部 migration journal 由独立 runner 明确管理，不修改旧严格迁移器。备份和模型适配器不注册迁移、资源、凭据、收费入口或 HTTP 权限开关。CI 两个并行 job 保留全部 Node 和 29 个浏览器文件，独立保存 provenance，再由汇总 job 要求两者成功；旧生产发布尾部保持原样。

## 剩余生产事实与工程安装

1. 独立生产审查根/入口 package 尚未安装，真实 D1 schema/绑定、原生可信 UUID/权限版本、原件与净副本 R2 及准确后台路径尚无本轮实际证明。初始化、迁移和开放只能来自绑定新候选来源与资源的具体受审操作。
2. 备份真实资源/key 供给、完整引用 projector、关闭 epoch 围栏、受保护持久目标与独立恢复资源尚未连接；真实 Worker 内存边界未验收。已有本地 persisted proof不授予 production aggregate 或权限准入。
3. 权限审计任务 `01a13366-a4ac-7078-b6df-3b2a6dd230c8` 被平台阻止，本轮未重试、改写或换环境绕过。有限装配测试不能代替它，production permissionAudit 记录保持缺失。父对话于 2026-10-14 直接读取原线程，确认 latestTurn 为 failed，原 error 为：

   > This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request. If you’re doing authorized security work that requires more cyber permissive safeguards, apply for Daybreak access via https://platform.openai.com/settings/organization/status-and-access before retrying.

   只记录原拒绝事实及其给出的官方入口；不按其中 rephrase 重试，不移除检查，不推断普通业务只读或离线实现均被禁止，也不保证本账号可申请或获批。
4. 模型完整可计费输入上界、实际账户 CNY/最低收费/舍入/结算证据与私有内容发送资格未取得；实际 root、transport、结算读端未安装。已批准的日/累计/验收预算不需要重问，但真实付费验收仍须具体有界操作包。
5. 发布实际独立 catalog、构建证据 producer、真实资源装配和确切 uploaded version 读取尚未提供。此前 CI artifact仅有元数据，ZIP 内容没有取得，不能声称验证过。

原件准备超时的一次诊断用相同旧候选完成，未复现且原因未确认；不作为已证明的强制发布阻塞，也没有继续追加诊断。Mac 离线不影响本轮源码、合成测试和 CI。
