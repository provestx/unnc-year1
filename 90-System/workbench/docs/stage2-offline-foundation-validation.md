<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 三个基础修补与最新预算 · 2026-10-13

实际代码提交 `3e3170db695bd21fa1d0d31fdf84337ee7326612` 完成预算持久预留、回收 claim 和私有对象长度检查；后续 `7c07584ea07ef8df1668df4d770363a256f33384` 落实最新人民币平台三层上限。本记录的后续文档提交不改运行代码。分支 `codex/stage2-contracts`，PR9 仍为 draft。没有生产迁移、发布、真实账号/权限/凭据写入、新资源或真实模型调用。

## 实际改动

- `cloud/intake/budget.ts`：显式策略、私有 `workbench_snapshot` CAS 预留，不新增迁移。CNY 必须使用唯一 `platform-ai-budget` 策略/键；数据范围可按调用者限制，但不能分用户另造额度。按北京时间自然日校验每日 ¥10、累计 ¥100、验收 ¥20，验收包含在累计内；累计不跨日重置。旧 ¥50/¥10 建议失效，20 次请求不是用户要求。缺策略/存储、过期、金额/次数/来源/输出超限或策略变更均拒绝。
- 预留使用安全整数与精确大整数累计；并发由 D1 CAS 控制。丢写回执不重复预留；unknown/未结算项同时保留累计、验收及跨日当前日占用。reported 保留批准的每次费用上界，不凭 token 数自行猜价格或退费；只有账本确认 not_sent 可释放费用，仍保留尝试数记录。账本失败或结果变化不能制造退款。上界需要可信计价依据，真实价/数据/凭据/live 装配未完成前不启用。
- `cloud/intake/deepseek.ts`：服务端生成的 attemptId 和 operationId 在预留前绑定；验收/常规阶段来自服务器选项，不能由模型或浏览器指定。仍使用现有严格 JSON 请求/校验，装配根继续拒绝 approved_live；预算组件本身不批准外发数据，也不自动配置真实策略。
- `cloud/intake/repository.ts`、`service.ts`：回收候选 SELECT 后，删除前原子 claim 并复核原件/有效收据/净页引用/处理中租约。create 先赢则保留原件，claim 先赢则迟到 create 整体回滚；删除失败保留可重试意图。确认事务也检查净页仍是当前临时 artifact 或已发布版本引用，避免迟到确认发布已被 claim 的净页；任务、版本、贡献、收据不会部分提交。
- `cloud/intake/adapters.ts`：固定读取前声明长度，检查整数/上限、实际字节与声明一致，再返回独立副本。异常元数据或中途替换长度拒绝。虚报大小的 arrayBuffer 仍会先分配再检查，本修补不冒称提供流式硬内存隔离。

现有队列 outbox/取消/陈旧消息、OCR strict synthetic/disabled、净页/题集/资格证据链复用，不创建新 OCR/净化算法/死信资源。实际普通用户学习权限、登录/显示名改动及私有原件优先展示尚由后续模块实现，不因基础修补通过而被宣称完成。

## 命令、SHA 与证据

[证据清单及源文件/日志 hash](evidence/stage2-offline-foundation.json) 包含全部实际命令与日志。Node `v24.19.0`、npm `11.9.0`；同 f9 锁定依赖/配置，复用 node_modules，未重复 npm ci。无相关依赖/全局配置变化。

| 实际执行树 | 检查 | 结果与覆盖 |
|---|---|---|
| 干净 detached `3e3170d…`，前后干净 | 六文件定向 Node，`--test-concurrency=2` | 97 pass / 0 skip；预算 CAS/丢回执/unknown/退款异常，SQLite+D1 两种回收竞态及净页发布 fence，R2 真实长度/快照，既有模型安全、生命周期、联合确认/outbox/P1 |
| 同一干净 3e | 实际 React/A+B/D1 浏览器恢复/owner 文件 | 2 pass / 0 skip；新确认检查未破坏取消恢复、首次确认、目标查询/任免 |
| HEAD=3e 的开发树，最终预算源码随后归档 7c | 三文件 Node 增量 | 53 pass / 0 skip；包含最终单一 CNY 池、不同数据范围共用额度、北京时间跨日、累计与验收包含、禁止另开用户钱包、未知费用跨日占用，以及核心异常。不是干净 7c 全套复验 |
| 干净 `7c07584…` | 最终 Worker/server/client/SSR build | exit 0；构建参数禁 Cloudflare fetch/metrics；原有 chunk 大小、plugin timings、代理提示和动态 route 静态分类提示保留 |
| 干净 7c | `tsc --noEmit --incremental false` | exit 0；未更改全局 target。初次 BigInt 字面量类型错误已改为运行时支持的构造形式 |

受影响 ESLint 与 Prettier 检查通过；完整 Stage2/生产集合未重跑。97/53/2 与旧历史记录存在覆盖重叠，不相加。最新预算模块未接入现网旧批改接口，因此不能称线上所有 AI 已受新预算限制；全部 AI 阶段接同一池是后续集成门禁。

环境短暂断连后，原目录最小只读检查成功，3e 与三份未提交预算修改均保留；已有命令完成结果读回成功，没有因断连重新开发或重跑成功项。最终代码已推送 7c，原干净 3e 检出保留用于证据追溯。

## Cloudflare 明早判断的依据

主对话 Mac 官方面板只读确认 Workers Free、每日 10 万请求/CPU 10 ms；D1 `unncstudy-personal` 约 462.85 kB；R2 未开通；Queues 列表空、显示每日 1 万免费操作。这些是主对话交接，本环境不重复查询或开资源。

现有 [真实样本元数据](evidence/stage2-worker-real-samples-1.0.json) 仍绑定原执行 HEAD=d06/dirty=true，没有重跑：CALC PDF 1,635,948 bytes、46 页，本地进程 CPU 差分 550 ms；ECON PDF 740,019 bytes、22 页，280 ms；成功 PPTX 346,205 bytes、13 slide，210 ms。总进程峰值 RSS 198,623,232 bytes，V8 old-space 128 MiB、RSS watchdog 256 MiB；两个 Office 被策略拒绝。解析源码自 4d 未改，这些测量仅复用作可行性输入。

不能把本地累计进程 CPU/RSS 当成生产请求 CPU/isolate 内存。10 ms 适配尚未证明；尤其当前 HTTP 上传会执行结构检查，不能仅说“后面用 queue”就认为没有重 CPU。先评估 HTTP 轻量暂存/检查与异步解析拆分、目标 queue 触发的实际 CPU 限制、打包和单 isolate 内存；真实等价验证缺口保留，不为获取结论部署。Workers 付费也不提高官方 128 MiB 内存限制，升级不是内存问题的自动解法。

**当前不能有依据地认定必须升级 Workers，也不能承诺 Free 承载全部解析。** 明确的存储门禁是 R2 尚未开通：生产动态私有文件需要 R2 或另获批准的替代。R2 订阅 checkout 与 Workers 计划升级是两件事；有免费存储额度不等于可以未经批准开通计费。今晚不充值、升级、建资源或改绑定。

## 下一步边界

后续拆分见 [全注册用户私人学习接口交接](stage3-private-learning-handoff.md)。账号规范名/显示名及私有课件展示已有独立任务，不重复实现。真正剩余门禁是可信计价与安全凭据/live 装配、上传前明确外发告知并逐文件确认、实际账号/legacy owner 核验和经批准迁移、真实干净源及共享权利、生产存储/队列及 CPU/内存可用性。预算数额和目标显示/登录名原则已批准，不重问。
