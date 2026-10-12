<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 兼容修订 3 与唯一集成装配

`CONTRACT_VERSION=unnc-stage2-v1` 保留，`CONTRACT_REVISION=3`。在修订 2 的五种格式及 A 原生 task gate 基础上增加后台草稿的可观察状态。本文件和 `lib/stage2-contracts.ts`、`cloud/migrations/stage2-drafts/` 是当前接口及隔离草案的共同依据；初版表计划中的规范化列不再是实现 SQL。

## 精确接口增量

- `IntakeStatus.modelJob?`：`operationId` UUID、`state=queued|running|complete|failed|unknown|cancelled`、`revision`、`attempt`。queued 由解析成功的事务记录，running 在调用前通过 CAS 落库，最终草稿只有 strict schema、长度枚举、内容安全、来源证据验证全部通过才显示。
- `Stage2WorkJob`：parse 只带 intakeId/revision/attempt；draft 加 kind=draft 和 operationId。队列不携带正文、原件存储键或账号凭据。旧三字段 parse 消息仍可读取；未知字段拒绝。后台从 intake 的可信 owner UUID 重新读取当前权限。
- `DraftProviderPort.classify` 增加服务端 `signal?`、`operationId?`、修订 2 的 document/unit。HTTP 路由与请求形状无增删。CSRF 统一沿用 A 的 `X-Workbench-CSRF`；JSON 普通 64 KiB、确认 2 MiB、multipart 21 MiB，实际文件最多 20 MiB。
- 后台处理 CAS 绑定 revision/attempt/op；取消中止同 isolate 的解析/模型适配器，跨 isolate 的晚返回不能覆盖新状态。失败后恢复重新校验字节/hash/格式；unknown 不自动重发、不释放预算、不假定零费用。可人工确认已验证来源，模型输出未验证不显示不入库。

## 当前隔离 schema（20 个新表）

0006 的 A 身份/授权/审计七表保持独立：account_profiles、account_grant_state、account_capability_grants、platform_owner、account_legacy_owner_map、account_admin_audit、account_access_operations。显示名大小写保留，NOCASE 唯一，原 5–15 ASCII 约束保留；旧 auth_users 结构与角色列不替换。

0007 七表：course_catalog、course_aliases、material_versions、material_originals、material_upload_receipts、material_legacy_ids、material_initial_questions。course/version/original/receipt 的 JSON payload 是 DTO 权威；索引身份列必须由 CHECK 与 payload 一致。课程学年连续；version 唯一(course_id,server_hash)。原件身份复合键(original_id,owner_id,intake_id)；收据外键绑定该复合键，version/committed_at 同时为空或同时非空。初始题按版本/修订记录可靠来源；旧 ID 不猜主人。

0008 六表：material_intakes、material_intake_artifacts、material_intake_operations、material_task_links、material_model_calls、material_contributors。intake 的 owner/state/revision/attempt/retention 索引列必须匹配 JSON。task link 沿 A 原生 `material_version_id/draft_task_id/evidence_json`。版本 JSON 中的 CleanManifest 是唯一页状态，不再另外建 material_clean_pages；所有共享读先验证 manifest、页状态、净页哈希，失败页没有原件 fallback。contributor 每版本一行，通过(receipt_id,account_id,version_id)外键绑定有效收据。model_calls 保留 pending/complete/unknown 及原始批准/预算预留元数据，恢复不创造费用结论。

这些 SQL 仅供一次性 SQLite/Miniflare；未注册生产 migrator。旧 0001–0005 无修改。A 密码重置保护依赖 0006 表，即使 feature flag 关闭也不能把 A 单独部署到旧 schema。

## 装配与可运行预览

`cloud/stage2-access-assembly.ts` 只创建同一可信 identity/task/audit 实例；`cloud/stage2-modules.ts` 装配实际 A+B，确认单个 D1.batch 包含 B 的 CAS、A task gate、版本 FK、原生 task plan、收据、贡献者、B 幂等回执和读回断言。不得复制 plan 或分两次写 tasks/confirm。

`cloud/stage2-runtime.ts` 是显式注册器，默认没有 runtime，公共 v2 返回 503；默认模型 disabled。synthetic 仅允许 isolated-local 与明确 loopback origin；approved_live 在装配入口拒绝。worker queue 消费旧/新消息；无效或过期消息 ack，故障 retry；reconcile 默认仅恢复检查与 outbox 补投，回收写操作需显式选择。

装配允许显式服务端 `materialAdapters.prepareClean/initialCandidates/initialEvidence` 信任端口；默认均无证明。只有来自审核独立源的净页证明和确切题集/hash/页证据才能发布。读取优先查 material_initial_questions 的可靠既有候选，再查已记录的 initial；不存在时不生成题。预览的课件按钮栏只链接 verified 净页，初始题未 ready 则禁用，贡献者使用确认回执中的稳定 UUID。

在 `90-System/workbench` 安装现有 lock 后运行 `node scripts/stage2-preview.mjs`，终端打印 loopback 地址。一次性 D1、Alice/Bob 合成 UUID、内存私有原件、真实 PDF/Office parser、合成 DeepSeek 草稿、实际 React Stage2Workspace 与实际公共 handler。下载页内合成 PDF 后上传，可修改草稿并确认，另一个合成账号看不到本人待办。`STAGE2_PREVIEW_MODE=disabled` 验证模型关闭状态。无真实账号、凭据、模型外呼或持久 D1。关闭进程即清理预览。

## 所有权与剩余边界

A 源提交 `b37d16ab7b14d4654eff69b8e484e0972f613ef7`、B 源提交 `1fb854cb2c8e62dc95e471b2c95f0a9746a09be3` 已进入开发集成分支。B 原云环境暂停后用户明确把 B 文件所有权转给唯一集成负责人；当前没有第二个写入者。以后恢复并行任务必须从父对话指定的最新精确 SHA 建独立分支，迁移、契约、handler/worker/page/package 仍只由集成负责人写。

截图上传已校验真实 PNG/JPEG，默认 OCR disabled，所以不会伪造文字/草稿。DOCX 按 document 单位、PPTX 按 slide、PDF 按 page。没有可信独立源的净化页保持 blocked；22 页零 annotations 不能证明扁平笔记移除。可靠既有初始题读取优先，个人作答/评分/待办始终私有。生产资源绑定、迁移、上线、真实身份角色任免与付费模型批准仍不属于此阶段的执行授权。
