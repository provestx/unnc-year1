<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# A 交付集成与 schema 校准（历史证据）

本文保留 A 单路校准、B 尚未交付时的记录。当前两路已合入开发分支，最新契约为 [修订 4](stage2-contract-revision4.md)，1.0 代码归档及联合/恢复/目录证据见 [1.0 验证报告](stage2-1.0-validation.md)；下文阶段计数和未挂入口说明不代表当前状态。

集成起点 `1e1a7d834a4ac4993fbe8f0c046756ff7f626336`，A 精确源 `b37d16ab7b14d4654eff69b8e484e0972f613ef7`（[Draft PR #10](https://github.com/provestx/unnc-year1/pull/10)，base codex/stage2-contracts）。A 的交接、全部实现与断言原样合入开发分支；集成者未改 A 文件、冻结契约或 B 文件。本记录覆盖 A 校准阶段，B 实际 SHA 尚未到达。

## 实际字段与适配校准

只修改尚未注册迁移器的 stage2-drafts，仍不执行生产 SQL、不回填任何真实用户：

- 0006 增加 `account_grant_state`；profile 采用 A 的两列注册写法；grants 四列与当前授权版本一致，平台任免能力只来自 platform_owner，不能由 grants 行授予。
- legacy owner map 使用历史存储 scope `admin|personal`，补可信 writer_source 与 valid_from/valid_until。它们不是新写入的 dataOwner，新账号始终是自己的 UUID；旧数据读取仍需逐记录来源/窗口匹配。
- admin audit 对齐 A 的 14 字段及 body_read/administrator_assignment/password_reset、approved/denied/succeeded/failed。匿名拒绝允许 null 元数据；不加正文/token/key 字段。
- access operations 补 created_at；0008 task links 补 draft_task_id/evidence_json，并保留对真实 material_versions 的即时外键。总计现在 20 个新增空表、2 个显式索引；B 字段和最终 gate 仍待其实际 SQL 核对，不能当最终批准 schema。

`cloud/stage2-access-assembly.ts` 注册真实 A IdentityPort、GrantManager、TaskConfirmationPort、AdminAuditPort 和可信 body-reader registry。普通入口统一映射 A 的安全错误；admin/body 专门调用 A 的 handleAdminBodyRequest，确保前置拒绝也有审计。没有注册 B 或 synthetic 默认实现，缺 B 接口返回 503。

实际读取上限与 A 对齐：一般 JSON 64 KiB，完整确认 2 MiB，multipart 总请求 21 MiB、实际 PDF 20 MiB。本人投影使用可信 UUID 的 snapshot，并原地 overlaySiteTasks 后返回完整 Data，不读 personal/global cache。STAGE2_ACCESS_ENABLED 未明确 true 时新装配入口和投影保持 unavailable。

handler/worker 和 UI **仍未挂接**。AdminAssignmentView 的可信 selectedTarget、课程投影及材料正文 reader 需要最终公共装配；当前契约没有管理员目标目录接口，若最终 UI 需要新增查询路由，会先向父对话/A/B 提出契约差异。

## 密码重置旧库兼容结论

A 的密码重置在开关关闭时也检查新保护/审计表。因此关闭 flag 不能替代 schema 配套：**本集成选择完整 schema 先到位的路径，A 代码不得裸部署旧库**。本地反例证明缺表返回 503，旧凭据/账号仍保留；完整校准 schema 下普通账户可查询，owner/新 admin 受保护，任免事务永久撤销旧票据。

未来是否生产迁移/发布需另获授权；本轮未配置 flag、凭据、真实 owner/mapping/grants，也没有生产数据访问或付费调用。

## 实测与限制

- 新 `tests/stage2-a-integration.mjs` 使用实际 A 代码和校准 DDL：9/9。3 项通过真正本地 Miniflare D1，其余 SQLite/HTTP 装配边界；B 的确认写入明确是合成 fixture，尚未声称完整 A+B 联通。
- positive 同一 batch 先创建真实 material_versions FK 目标，再执行 A 的任务状态、正文和 evidence links，最后形成上传回执/贡献；本人投影可读取，其他 UUID 看不到。
- task CAS 被 RAISE(IGNORE)、上传回执 UPDATE 被 RAISE(IGNORE) 时，实际 SQLite 与 D1 都整批回滚版本、任务、链接、贡献、task gate；回执保持未提交、intake 保持待确认。回执失败通过真实复合 FK 阻止半贡献，不只检查 batch success。
- 专用管理路径验证 denied metadata-only 审计、正常批准/结果审计、审计存储故障时实际正文 SELECT 为 0；错误响应没有 SQL 故障正文或私有标记。
- 首轮投影适配误以为 overlaySiteTasks 返回 Data，类型和正向测试失败后改为 await 原地叠加再返回；最终测试保留通过，未删断言或 skip。

实际命令（应用目录）：

1. `node --test --test-concurrency=2 tests/stage2-schema.mjs tests/stage2-router.mjs tests/stage2-contracts.mjs tests/stage2-a-integration.mjs`：37/37，0 fail/skip。
2. 在投影修正后补充任免票据撤销/保护反例，运行 `node --test --test-concurrency=2 tests/stage2-a-integration.mjs tests/stage2-access-identity.mjs tests/stage2-access-identity-d1.mjs tests/stage2-access-tasks.mjs tests/stage2-access-audit.mjs tests/stage2-access-audit-worker.mjs tests/password-reset-core.mjs tests/password-reset-migration.mjs`：153/153，0 fail/skip，40.59 秒。
3. 仓库 `tsc --noEmit`、本次集成代码 ESLint/Prettier、diff check 通过。A 源文件内容与 b37d16a 一致，其旧浏览器/build 证据按精确源 SHA 保留；未把旧结果宣称为本次公共入口/UI 验收。

环境 Node v24.19.0、npm 11.9.0；lockfile 不变，SHA-256 `8f57a691897962cba57cc06a3329dc7fe47a7c897073f75f2e869c907bb5be3c`。Miniflare D1 compatibilityDate 2026-05-15、d1Persist=false、loopback、outbound 禁止，SQLite 为 :memory:，全部合成数据。最终集成提交 SHA 见交付消息。

后续：收 B 的精确 SHA/SQL/gate、核合并所有权，统一 final schema 与确认编排，再挂公共路由、本人 GET 数据投影、正文 reader 与 UI；最后做全量 Worker/浏览器和安全恢复验收。仍不合并 main 或部署。
