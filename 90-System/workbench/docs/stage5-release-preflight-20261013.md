<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 第五路发布与回退预检：固定候选仍受阻

固定来源为 PR9 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45`，云端工作树为 `/workspace/unnc-stage5-release-preflight`。用户已授权 1.0 发布及沿用原配置 API 密钥，并告知今天自行开通 R2；本路仅核查与准备，协调器 `01a12fd6-bfb0-76a7-bb96-4a396b7860dc` 独占最终集成、迁移和发布。已读根 AGENTS.md 与晨间交接；本环境 `.agents` 没有可读 skill，未发现嵌套 AGENTS/SKILL。工具不支持重命名对话。

## 首要阻断与协调器接手位置

| 阻断 | 固定源码证据 | 需要协调器完成 |
| --- | --- | --- |
| B1 生产未构造 Stage2/3 runtime，新 v2 接口保持 503；live provider 被明确拒绝 | [Worker](../cloud/worker.ts:19)、[runtime](../cloud/stage2-runtime.ts:73)、[未装配响应](../cloud/stage2-runtime.ts:235)、[live 拒绝](../cloud/stage2-runtime.ts:160) | 独立 production assembly，注入真实身份、材料、私人学习、storage、queue/model ports；开环境 flag 不能代替装配 |
| B2 维护及两阶段回退仅支持 isolated-development；未绑定检查直接跳过 | [维护](../cloud/access/release-maintenance.ts:173)、[open checks](../cloud/access/release-maintenance.ts:214)、[回退权限](../cloud/access/owner-rollback.ts:111)、[loopback 限制](../cloud/stage2-runtime.ts:103) | 审阅真正生产 admission/fence 和独立离线回退权限。0011 之前的维护 bootstrap 不能依赖未绑定的 no-op 守卫 |
| B3 0006–0011 全部为未注册提案，缺当前生产 schema/精确身份元数据签收 | [生产迁移器](../scripts/migrate-cloud.mjs:109)、[0005](../scripts/migrate-cloud.mjs:448)、[提案预检](../scripts/stage5-release-plan.mjs:22) | 由唯一 migration owner 登记有序包及前置 schema 检查；manifest 已补齐现有 Stage5 plan 未列的 0007/0008 哈希 |
| B4 备份 proof 仅 synthetic D1，缺生产 D1+私有对象+队列工作/配置的联合恢复 | [artifact](../lib/access/release-maintenance.ts:96)、[restore port](../cloud/access/release-maintenance.ts:971)、[synthetic scope](../cloud/access/release-maintenance.ts:1121) | 完整实际备份、受控独立恢复、D1→对象引用/bytes/hash 与 queue/outbox 一致性；安全 metadata/counts 不代替完整恢复 |
| B5 R2/Queues 未绑定；draft enqueue 缺适配；保留发布拒绝 binding 改动 | [hosting](../.openai/hosting.json:2)、[构建 binding](../vite.config.ts:48)、[draft enqueue](../cloud/stage2-modules.ts:144)、[发布断言](../scripts/production-release-state.mjs:474) | 确定私有 bucket、producer/consumer、parse+draft enqueueWork；另审具体 binding 改动路径，保留旧保护。R2 开通不等于 bucket/binding 验收 |
| B6 固定候选只有格式 CI，回归分支条件不覆盖；browser runner 漏 Stage3/4，发布还需最终 main SHA | [workflow](../../../.github/workflows/workbench-regression.yml:5)、[browser 清单](../scripts/browser-regression.mjs:7)、[main SHA gate](../scripts/remote-code-release.mjs:194) | 补最终装配的对应验收与缺失浏览器闭环，冻结最终 main SHA 后构建，不将 PR head/旧生产结果转记新源码 |

现有 `--code-only --retain-production-assets` 在 [publish-cloud](../scripts/publish-cloud.mjs:279) 直接进入保留发布，绕过旧 `migrateBeforeDeploy`；它不会启用新迁移。代码版本回切只恢复 Worker 流量，不恢复 schema、owner 或新资源，不能替代 Stage5 两阶段回退。

## CI 与分支保护的实际证据

2026-10-13 UTC 通过现有 GitHub 只读连接核对 PR9：open/draft、head 精确为固定 SHA。`actions/runs?head_sha=<fixed>&per_page=100` 的所有事件实际 `total_count=1`，唯一 [38315143640](https://github.com/provestx/unnc-year1/actions/runs/38315143640) 成功；job `115029873505` 只有 `npm ci --ignore-scripts --no-audit --no-fund` 与 `npm run format:check`。没有当前候选 Node、TypeScript、构建、Stage3/4 浏览器全组合 CI 记录；手动 dispatch 到 PR9 分支也会被 regression job 白名单跳过。

`branches/main` 成功回读 SHA `9b21e0342daac60f6488144ad5e7def076c2206c`、`protected:false`。保护详情端点返回 App administration 不足的 403；rulesets 返回套餐限制 403。详细 required-check 配置不可读，不将 403 当成“没有任何保护”，也不改权限、升级套餐或设置来补查。CLI API Forbidden 后使用现有连接成功补查，未发生自动审批拒绝。

## 已满足的证据及限度

- package/lock 为 `1.0.0`，CHANGELOG/展示版为 `1.0`；构建从实际 HEAD 取完整 SHA 并拒绝 GITHUB_SHA 不一致，Worker/前端共用版本虚拟模块。wire 保持 `unnc-stage2-v1` / revision6。
- `/materials` 与统一 APP_PAGES、三个 STATIC_FILES 清单一致；Worker 在静态服务前经过应用鉴权，保留资产代理只允许 public 白名单 GET/HEAD。此处是源码与小型版本/route 核查，没有生成或读取生产资产正文。
- publish-site 仅 workflow_dispatch，串行发布、共享租约与释放接线已存在。旧 v0.5.13 自动发布分支有固定 before SHA/commit-message 条件，不能称为新 1.0 发布通道。
- 合成装配已有同 DB epoch 检查，storage/model/queue 在实际派发边界检查；两阶段回退先独立提交精确 enrollment 撤销，再以独立 offline authority 恢复名字/profile 存在性、删除匹配 binding。第二阶段失败保留失权及 closed，退休 revision 不可重新登记，不自动 open。
- 既有完整备份确实恢复到第二个独立本地 D1 并重读 schema/全部应用行/FK。R 原维护 raw log 14 pass 的独立 child exit 缺口原样保留；后续 c462 单项备份恢复 1/1、child status0 只证明该单项。T 回退修正只复验失败 1 项、HTTP 修正只复验失败 2 项，不拼成当前全套通过。历史 v0.5.13 586 Node/178 browser 不转记 1.0。

## 非破坏性 dry-run 交付

[review manifest](evidence/stage5-release-preflight-20261013.json) 保存 40 个明确指定的源码/配置 SHA256、六份迁移提案的准确 bytes 哈希、GitHub 元数据快照、B1–B6、所需 binding 与恢复顺序。它是 review snapshot，**不是生产 rollout/owner manifest，也不能签发 opaque authority 或 backup proof**。

在 workbench 执行：

```sh
node scripts/stage5-release-preflight-readonly.mjs --source 6b55bfe7ed7a3a352ebebf31a478291d53f6da45
```

[独立脚本](../scripts/stage5-release-preflight-readonly.mjs) 只读取允许清单文件及本地 `git show`，核对固定 bytes、版本与阻断集合。无网络、DB/application imports、凭据发现、资源发现或写入路径；未知参数/SHA、漏项、sha 漂移、symlink 或把 releaseReady 改为 true 均拒绝。准确匹配时输出 `metadataVerified:true, releaseReady:false`，退出码 **75 表示发布依然受阻**；输入或证据错误退出码 2。远端快照不会刷新，未来源码/资源变化必须重新审阅，不能改旧 manifest 以自动清门禁。

现有 [production-release-state](../scripts/production-release-state.mjs:363) 虽标只读，实际读取完整 `workbench_snapshot.payload`；[production-task-preflight](../scripts/production-task-preflight.mjs:9) 还取任务正文/payload/base/patch。它们不适合本路无真实正文的边界。另 `prepareReleaseBackupProvider` 会写独立恢复库，`createReleaseBackupPreflight` 会 INSERT 证据；已有 dryRun 只在这些真实准备已完成后才只读。本路没有调用上述生产入口。协调器需另建元数据投影读取，不把摘要输出误作未读正文。

本路定向验证 `node --test tests/preflight/stage5-release-preflight-readonly.mjs` 为 8/8、进程退出码 0，无 skip/cancel；正向 CLI 子进程实际 status75/signal=null，未知执行参数 status2。测试同时拒绝未知 SHA、伪造 ready、漏 blocker、伪造 digest、非白名单凭据路径与缺来源，40 份被核对文件前后 bytes 不变。Node syntax check 与两份新增 JS 的 Prettier3.9.10 检查通过。测试放独立 `tests/preflight/`，不改变既有全量 runner。证据及两份脚本 SHA256 保存在 review manifest 的 `localVerification`；这些结果仅证明离线预检边界。

## 最短发布依赖顺序

1. 协调器补生产 runtime/fence/backup/queue/config 装配，冻结来源并补对应最终验收。
2. 以元数据投影确认真实 schema、稳定身份、Worker/bucket/queue 配置；具体新增安全变更在 action-time 确认。
3. 用已审阅运维准入先冻结旧/新写入口及派发，处理 in-flight 工作，取得一致完整备份及独立恢复证明。
4. 在获准窗口安全 bootstrap closed durable maintenance，再执行唯一负责人审阅的有序迁移/身份包，固定 manifest/backup/deployment 坐标。
5. 构建最终 main SHA，stage 未切流候选，核对保留资产与批准的新增 binding；在 closed 下验证代码回切及两阶段身份恢复。
6. 协调器切流并做获准的受控登录/资源/新旧入口探针；不变量全部通过才 open，冲突/中断/未知保持 closed。

本路不再询问 1.0 发布、已定账户目标、预算金额或 30 天回收规则。若需**新增持久凭据/扩权、精确 durable owner enrollment/任免或独立运维能力、新建 Queue/资源及计费/权限设置变更**，仍须用户对具体对象和动作作 action-time 确认；普通发布授权与原 key 沿用不覆盖这些新增安全变更。实际生产完整备份及恢复处理需由另审运维 adapter 在其获准范围执行，不在本路读取或归档真实 bytes。

所有跨模块项仅作提案；本路新增独立脚本/文档/manifest，不改既有契约、SQL、预算、路由、依赖或 workflow，不重跑维护/预算全套，Mac 可保持离线。
