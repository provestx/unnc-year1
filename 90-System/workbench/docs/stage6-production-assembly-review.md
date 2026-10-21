<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 6：生产装配离线审查包

本批把需要审阅的代码、迁移顺序和资源缺口变成可核对的交付。它没有生产 DB 连接、SQL 执行器、部署入口、凭据发现、资源创建或模型发送能力。用户已批准 1.0 发布方向；实际资源绑定、权限/owner 任免和生产迁移仍须针对具体行动审阅确认。R2 由用户自行开通。最终生产验收尚未完成。

## 固定源码与有序登记

[scripts/stage6-production-package.mjs](../scripts/stage6-production-package.mjs) 按确切提交 SHA 比较白名单文件的当前字节与 Git 字节，核对已评审 0005 基线及六份提案的固定 SHA256。调用方式：

```sh
node scripts/stage6-production-package.mjs --source <完整且已评审的40位提交SHA>
```

核对成功输出 `sourceFilesVerified:true` 和审查包，进程返回 **75**，表示审查资料吻合且发布仍被阻止；错误或来源漂移返回 **2**。不得把 75 改写为部署成功。输入只包含编译期文件白名单，不读取 `.env`、Secret 或真实业务资料；它不调用旧生产检查器，不自动刷新 PR16 的固定历史预检。

| 顺序 | 依赖 | 提案 | 审查范围 |
| --- | --- | --- | --- |
| 0006 | 0005 的生产应用状态待另行核实；本包只验 SQL 字节 | `stage2-drafts/0006-stage2-identity-audit.sql` | 独立显示名、能力与 owner、旧范围映射、正文读取审计 |
| 0007 | 0006 | `stage2-drafts/0007-stage2-materials.sql` | 稳定课程/课件版本、原件、上传收据、初始题、旧 ID |
| 0008 | 0007 | `stage2-drafts/0008-stage2-intake-sharing.sql` | 暂存状态、事务回执、任务关联、模型调用记录、贡献者 |
| 0009 | 0008 | `stage3-drafts/0009-private-learning.sql` | 私人练习、掌握度、不可变事务、题集证明、模型调用记录 |
| 0010 | 0009 | `stage3-drafts/0010-owner-material-lifecycle.sql` | 旧主人绑定、撤销/恢复、资料回收 |
| 0011 | 0010 | `stage3-drafts/0011-release-maintenance.sql` | 维护状态、不可变回执与备份证据、退休绑定防护 |

这是 `offline-review-only` 的有序登记。每一项仍是 `registeredWithProductionMigrator:false`、`executable:false`，旧 `scripts/migrate-cloud.mjs` 未改动。后续 DDL 包含非幂等建表/trigger；实际注册时必须设计迁移账本、逐步验证和中断恢复，不能循环重放全部提案，也不能仅凭 `CREATE IF NOT EXISTS` 认定现有结构正确。本包不插入 owner、能力、显示名、账号或业务记录。

## 只读生产元数据接口

[cloud/release/production-metadata.ts](../cloud/release/production-metadata.ts) 接受调用方明确提供的 DB 对象及来源信息，不自行查找生产、凭据或网络配置。诊断允许应用表结构/索引/FK 的元数据、结构摘要、逐表数量及 `provest` / `provestx` / `destinyrr` 三名候选的 ID/用户名/角色。它不读取快照 payload、文件正文、作答、token/password hash、显示名资料、能力正文或 owner 映射内容，也不输出原始 DDL 或数据库错误详情。

未知或部分结构、候选歧义、错误 UUID/角色、预期 ID 不符、查询失败或结构漂移均拒绝；缺新提案表应返回 `present:false,count:null` 与待迁移状态。诊断摘要必须与另行人工审核的 schema registry 对照；不得把当前观测摘要自动注册为已批准结构。即使吻合仍是 `diagnosticOnly:true`、`releaseReady:false`，不签发平台 owner、迁移、维护或发布权限。数量不是完整备份证据。

## 配置审查模板与阻塞项

[docs/templates/stage6-production-config.review.json](templates/stage6-production-config.review.json) 是审查模板，不能交给 Wrangler 作部署配置。资源引用和证据引用全部为空，生产执行和部署关闭，准入 closed，模型发送 disabled。填入绑定、伪造证据引用或改为开启会被本审查器拒绝；具体配置需在获准的后续批次产生并审阅，不能通过填模板跳过流程。

实际装配仍需要：准确生产 D1 与 native 账号核对；生产请求写入围栏与关闭状态的启动方案；包括 D1、私有原件/净副本存储和队列在内的完整保护/独立恢复；有序迁移账本；实际 Worker 构造 runtime；private R2 与持久队列 outbox/失败恢复；具体资源/权限行动审批；最终装配 SHA 的 CI、浏览器和回滚验证。现有维护配置的 `isolated-development` 限制不可用开关扩大为生产权限。保留旧生产资产的发布器对新增 binding 的拒绝也仍有效。

模型发送还有独立门槛：完整请求费用硬上界、账号 CNY 结算、共用日/累计/真实验收池、逐请求许可和可信 OCR/capture 账本绑定。合成离线 harness、价格条件算术或本审查包都不能满足这些门槛。

## 本批验证范围

新增元数据投影的隔离 D1 用例和审查包的故障用例，由集成负责人在源码冻结后记录准确 SHA、依赖、子进程状态、前后摘要与原始日志。本说明不预写通过数量，不替换 Stage 5 原始证据或 Stage 6 已冻结的 HTTP/启动证据。UI 失焦状态修复合入后另验一个维护浏览器接缝；旧整组没有源码变化时继续按原始 SHA 复用。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
