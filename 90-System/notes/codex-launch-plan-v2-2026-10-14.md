# UNNC Study 1.0 上线规划 v2：在 stage9 现有代码上收尾（交给 Codex）

编写：Claude，2026-10-14（北京时间）。本文是工程规划，不是上线批准，不含任何密钥。
本文**取代** `90-System/notes/codex-launch-plan-2026-10-14.md`（v1：在 main 上精简重做）。用户的新决定：**在 Codex 已有的 stage9 代码上继续，不全部返工。**
执行者：Codex（唯一执行者）。Claude 不再写代码。

---

## 0. 一句话目标

把 `codex/stage9-production-plan`（PR27）里**已经做好、并在隔离环境演示通过的 1.0 产品功能**，用最短的路径送上生产：

> 登录 → 上传课件 → DeepSeek 真实给出课程分类和待办草稿 → 用户修改并确认 → 资料和待办保存 → 在生产环境用真实账号、真实模型跑通一次。

不再新增保护框架。已经写好的备份、旧资源备份、发布中转等模块**保留在分支里、不删除**，但不放在这次上线的必经路径上（第 2 节 C 类）。

---

## 1. 现状（2026-10-14 Claude 只读核实）

### 1.1 已经能用的（这两天的成果没有白做）
- `docs/phase13-visible-flow.md`：在隔离 D1 和真实 React 页面上，完整走通了“选择文件 → 修改草稿 → 确认资料和待办 → 回读”。私人原件标识、金色贡献者标识都有。模型是模拟的。
- 产品主干代码已经齐全：上传与解析、草稿、确认事务、私人原件、资料生命周期、私人练习、可信账号 UUID、owner／admin 任免、管理审计、账号名规则。
- 1.0 迁移草案 `0006`–`0011` 已写好（共 35 张表），还有迁移账本 `scripts/production-migration-ledger.mjs`。
- 新增 R2 绑定的审批增量 `scripts/reviewed-resource-binding-delta.mjs` 已写好（7b55698），正好用于这次上线。
- DeepSeek 官方人民币价格已核实（`docs/deepseek-cny-offline-bound.md`）：`deepseek-flash` 输入 ¥2/百万 token，输出 ¥8/百万 token。
- 完整 CI：`65f995a` 的 run 38519372005，Node 2220/2220、浏览器 29/29 全部通过。

### 1.2 卡住上线的（全部是“上线关卡”，不是产品功能）
`cloud/production-authority.ts` 的 `loadProductionAssemblyAuthority()` 要求 7 份证据全部齐全，才放行生产装配：
`schema`、`nativeIdentity`、`privateResources`、`backgroundRecovery`、`completeBackupRestore`、`permissionAudit`、`sourceValidation`。其中：
- `completeBackupRestore` 一项，带出了约 12,000 行的备份、旧 ASSETS 字节备份、原生互斥、发布中转等模块，而且还需要外部事实（旧版本完整上传清单），短期拿不到。
- `permissionAudit` 一项：独立审计任务被 OpenAI 平台以网络安全风险为由拒绝，这份记录一直缺着。
- `deepseek.ts` 的 `approved_live` 模式被写死为拒绝。原因是要求“完整请求的硬费用上界”必须用官方 tokenizer 证明，这一点一直没证明出来。
- `810d698`（真实 DeepSeek 传输和生产装配接线）**没有推送**，GitHub 上查不到。

### 1.3 其他事实
| 项 | 值 |
|---|---|
| 生产 | main 上的 v0.5.13；Worker `unncstudy-workbench`；D1 `unncstudy-personal`（`9ff1205b-a4b4-4462-8b10-1c04bdb70fe6`）；绑定只有 ASSETS、DB、ROUTINE_FIRE |
| 已建好的空资源 | R2：`unncstudy-private-originals`、`unncstudy-private-clean`、`unncstudy-restore-verification-20261013`；恢复用 D1：`unncstudy-restore-verification-20261013`（`c8f74c6b-2225-4904-bb61-95cefe8f5e21`） |
| main 与 stage9 的分叉 | 合并基点 `f8615ec`（10-12）。此后 main **没有改过**工作台代码、工作流、AGENTS.md，只有日常学习资料提交，合并不会冲突 |
| 后台处理 | 生产装配用 `durable_outbox`，只在 `reconcile()` 里处理，而 cron 只在 `30,50 14 * * *`、`10 15 * * *`（北京时间 22:30／22:50／23:10）运行。**照现在的接法，白天上传的课件要等到晚上才会出草稿**（见 D3） |
| 账号 | provest（UUID `1d85b241-…`）与 destinyrr（`0fdc475e-…`）都是 user 角色；没有 provestx；旧管理主体是 `legacy:admin` |

---

## 2. 代码分三类

### A 类：上线主干（保留，只做必要修补）
`lib/stage2-contracts.ts`、`cloud/intake/*`、`lib/intake/*`、`app/intake/*`、`cloud/materials/*`、`lib/materials/*`、`app/materials/*`、`cloud/learning/*`、`app/learning/*`、`cloud/access/*`（`owner-rollback.ts`、`release-maintenance.ts` 见 B 类）、`cloud/stage2-router.ts`、`stage2-modules.ts`、`stage2-runtime.ts`、`stage2-access-assembly.ts`、`app/stage2-workspace.tsx`、`cloud/model-execution.ts`、`model-pricing.ts`、`model-response.ts`、`model-egress.ts`、`model-domain-bridges.ts`、`cloud/pricing-offline/*`、迁移草案 `0006`–`0011`，以及这些模块现有的测试和 `harness/ai-acceptance/`。

### B 类：上线关卡（保留，按第 3 节的决定缩小所需证据）
`cloud/production-authority.ts`、`production-admission.ts`、`production-assembly.ts`、`production-resource-bindings.ts`、`cloud/access/release-maintenance.ts`、`scripts/production-migration-ledger.mjs`、`scripts/reviewed-resource-binding-delta.mjs`、`scripts/production-release-state.mjs`、`scripts/publish-cloud.mjs`、`.github/workflows/*`。

### C 类：冻结（不删除、不改、不在上线路径上、不再投入时间）
`cloud/production-backup.ts`、`production-backup-adapters.ts`、`production-backup-aggregate.ts`、`production-backup-projection.ts`、`production-backup-guard.ts`、`production-backup-d1-verifier.ts`、`production-legacy-assets-producer.ts`、`production-legacy-assets-providers.ts`、`production-legacy-assets-reader.ts`、`scripts/reviewed-publish-command.mjs`、`scripts/reviewed-version-content-reader.mjs`，以及 `cloud/access/owner-rollback.ts`（身份回滚另用 D1 书签）。
处理方式：保留文件和它们自己的测试（测试照常在 CI 里跑），只是把它们从 `worker.ts`、`production-assembly.ts`、`publish-cloud.mjs` 的**必经路径上解开**。以后如果需要全量备份，再接回来。

---

## 3. 已定的 4 个决定

**用户决定（2026-10-14 17:02 北京时间）：D1、D2、D3 采用下面的推荐项；D4 改为“文本和图片识别都开放”，见 D4 的“已定”一项。** Codex 不用再问，直接按此执行。下面保留每项的原始说明，方便理解为什么这样定。

**D1　备份与恢复证据（替代 `completeBackupRestore` 的全量框架）**
- 推荐：上线前做三件事，并把结果作为这一项证据：
  1. 取得 D1 Time Travel 书签；
  2. 用 `wrangler d1 export` 把生产 D1 完整导出成 SQL；
  3. 把导出导入已经建好的恢复用 D1，逐表核对行数和内容哈希。
- 两个 R2 桶上线时是空的，不需要备份。ASSETS 不做字节备份，靠保留旧 Worker 版本回滚。这个限制要**如实写进记录**，不能写成“已有全量备份”。
- 理由：迁移只新增表，最大的风险就是 D1；这三步能真正演练恢复，而且能在一小时内做完。

**D2　权限审计（`permissionAudit`）**
- 选项 a（推荐）：由 Claude 对权限相关代码做一次真实的只读审查，范围是 `cloud/access/*`、`stage2-router.ts`、`stage2-access-assembly.ts`、`accounts.ts`，以及 1.0 新增接口的 owner／admin／user／preview 判定。产出真实的发现清单，Codex 修复后再复核。记录里写明审查者（Claude）、范围、源码 SHA、发现和处理结果。这是一次**换了审查者的真实审查**，记录不能写成“原独立审计任务已通过”。
- 选项 b：用户书面豁免。记录里的 `method` 字段写 `waiver`，界面和文档不得称为“审计通过”。
- 选项 c：等 OpenAI 的 Daybreak 资格申请结果，上线时间无法预估。
- 无论选哪一项，都**不得伪造记录**，也不得用改写措辞的方式重新提交原来被拒绝的任务。

**D3　后台处理时机**
- 推荐：上传成功后，在同一个请求里用 `ctx.waitUntil()` 立即处理这条解析和草稿任务；晚间 cron 的 `reconcile()` 只作为兜底，补处理漏掉的任务。不新增 Queue、DO 或 cron。
- 备选：新增一条更频繁的 cron（比如 `*/5 * * * *`）。这会改动生产 cron，需要用户单独批准。

**D4　模型费用上界的证明方式**
- 推荐：上线只开放**文本**请求，不开放图片和 OCR。输入 token 上界取“整个请求体的 UTF-8 字节数 + 每条消息固定开销”。DeepSeek V4 用的是字节级 BPE，每个 token 至少对应 1 个字节，所以 token 数不会超过字节数。输出上界取显式设置的 `max_tokens`。
- 单次费用上界 =（输入上界 × ¥2 + max_tokens × ¥8）／ 1,000,000。这个上界偏保守但是成立，不需要先把 tokenizer 下载下来做证明。
- 先请用户确认这个推导可以接受。Codex 在文档里写清依据；如果官方文档有反例（例如特殊 token 不占字节），就把固定开销加大。
- **已定（用户要求）：上线时文本和图片识别都开放。** 做法：
  - 图片只接受 PNG 和 JPEG。不接 GIF、WebP，也不用 DeepSeek Files API（未设过期的文件会被永久保留）。
  - 图片用 base64 直接内联在请求里，沿用 `deepseek.ts` 里已有的 `screenshotContent()` 校验：每个请求最多 8 张、合计不超过 8 MB、检查魔数。
  - 费用上界：输入上界 = 文本部分的 UTF-8 字节数 + 图片张数 × (1024 + 64) + 每条消息固定开销。官方视觉文档写明每张图最多 1024 token；另加的 64 是给图片占位符和封装留的保守余量。这个余量是【推断】，Codex 要在 launch-log 里说明依据；首次真实调用后，用 `usage.prompt_tokens` 核对，实际值超出上界就立即停用图片识别，并报告用户。
  - 图片识别的范围：
    - 用户直接上传的截图和照片（PNG／JPEG）；
    - 没有文字层的 PDF（扫描件）。PDF 在浏览器端用现有的 pdfjs 渲染成图片，最多前 8 页，再随请求发送。Worker 里不做渲染。
  - 上传页要如实说明：图片和扫描件的内容会发送给 DeepSeek 识别；不要上传含他人信息、成绩或证件的图片。不得宣称“不训练”或“零留存”。
  - 识别结果和文字草稿一样，必须由用户核对、确认后才保存。识别质量要在 S7 用合成截图实测，不能根据“模型支持视觉”就默认识别可靠。

（身份目标用户已经确认过：`legacy:admin` 成为唯一 owner，登录名 `provest`，显示 `Provest`；原 provest 账号保留 UUID 和数据，登录名改为 `provestx`，显示 `Provestx`；destinyrr 保留 UUID 和登录名，显示 `⁺destinyRR₊`。执行时只需要用户批准具体的 SQL，见 S7。）

---

**用户决定（2026-10-14 22:2x 北京时间）：1.0 包含普通账号练习保存与 AI 批改（方案 B）。**
- 每个账号每天最多 100 题；全站仍共用每天 ¥10、累计 ¥100 的人民币额度，但必须给上传识别单独保留一部分（建议每天 ¥10 中至少 ¥3），练习批改不得占用这部分。
- 这会修改 AGENTS.md 工具与资料分工第 10 条（原“仅 admin 答题结果可上云”）。Codex 先提交完整拟改条文，由用户本人确认后，按基本规则第 13 条先做快照再修改。普通账号的练习结果只保存在网站，不进入本地入账、同步队列或 Notion。
- S4 范围随之扩大：Codex 先交完整范围和硬上限申请，用户批准后再开工；Claude 的权限审查覆盖扩大后的范围。
- S3 追加 300 行（累计 641，硬上限）；构建用云端现有的 Node 24，不另装 Node。

## 4. 工作规则

### 4.1 效率
1. **只做上线路径。** 每改一处先问：没有它，“登录 → 上传 → 真实草稿 → 修改确认 → 保存”能不能在生产跑通？能，就不做。
2. **不再写证据归档。** 最近一天新增的 102,774 行里，有 78,313 行（76%）是 `docs/evidence/` 等证据和文档。以后每完成一步，只在 `docs/1.0-launch-log.md` 追加一段，不超过 30 行：做了什么、提交 SHA、命令和结果、CI 链接、哪些没有验证。原始日志、tar 包、manifest 一律不提交。
3. **代码预算（非测试代码，净增行数）**：S1 ≤ 400 行，S2 ≤ 300 行，S3 ≤ 200 行，S4 ≤ 150 行。超出先停下，向用户说明原因。
   - **用户已调整（2026-10-14）**：S2 ≤ 650 行（含扫描 PDF；先 450，18:5x 用户决定 1.0 就要扫描 PDF 后提高到 650），S3 ≤ 350 行（含首次关闭围栏）。同一步骤超出不到 25%、且不涉及权限／围栏／生产／规则的，可以直接继续并在日志写明；S2 的 650 行是硬上限，不适用这 25%。
4. **测试只跟着改动走**：改了哪个模块，就在它已有的测试文件里补用例，不为 C 类模块新增测试。完整 CI 只在 S5 冻结候选时跑一次。CI 失败要查清根因，“重跑变绿”不算修好。
5. **每一步做完立即 push。** 810d698 没推送就丢失了访问，不能再发生。
6. **汇报格式**见第 7 节。不写百分比，不说“马上上线”。

### 4.2 不做清单
- 不删除、不重写 A／C 类模块；不新增备份、审批、中转、registry 之类的框架。
- 不推送 main、不触发发布、不改生产绑定／Secret／cron／D1，除非用户对那一项当次明确批准（S6 的确认包）。
- 不读取、不打印、不提交任何密钥或令牌；不在聊天里向用户索要。
- 不伪造任何证据记录；不用模拟结果冒充真实 DeepSeek 调用或真实生产验收。
- 平台以安全为由拒绝的任务，不改写措辞重试、不拆分绕过。
- 上线范围外的功能不开放：净副本（`prepareClean`）、对外共享净副本、初始题自动生成。没有可靠的干净来源之前，界面保持现在的禁用状态。
- 不写 Notion、Google 日历或学习资料目录；`AGENTS.md` 只按 S4 的流程修改。

---

## 5. 步骤

### S0　找回、合并、对齐（时间盒 1 小时）
1. **推送 810d698**（在你的原工作区）：
   ```bash
   git status                  # 有未提交改动：先 commit，不要 stash/reset/checkout 覆盖
   git log --oneline -5        # 确认 810d698 及其后的提交
   git push origin HEAD:refs/heads/codex/stage9-recover-810d698
   ```
   核对它的父链包含 `65f995a`，然后把它快进合入 `codex/stage9-production-plan`（这时两个分支应该是同一条线；不能快进就用 merge，不 force）。
   如果推送失败：`git bundle create stage9-recover.bundle 65f995a..HEAD`，交给用户。**找不回来也不停工**，S2 里的真实传输按第 2 节的接口重写（约 100 行）。
2. **合入 main**：`git merge origin/main`（只会带来学习资料提交）。push 后确认 CI 照常运行。
3. **只读核对生产**：`/api/public/app-version` 的版本和提交；`wrangler secret list` 只看名字（`GRADER_API_KEY` 存在）；当前 Worker 版本 ID 记进 launch-log。
4. 第 3 节的 4 个决定已经定了，不用再问用户。

### S1　生产装配接线（≤400 行）
目标：生产 Worker 在启动时**真正注册**生产装配，并按用户在 D1–D2 中定下的证据放行。
1. 证据来源：新增一个**入库的上线记录** `90-System/workbench/release/1.0-launch-record.json`，构建时打包进 Worker，由一个小的 `ProductionReviewRoot` 实现读取。记录的内容就是 `reviewSchema` 要求的字段，加上 7 份证据各自的 `{kind, digest, approvalId, sourceRevision, manifestHash, method, summary}`。每份证据的 digest 必须对应一份真实存在、已入库的简短报告（比如 `release/evidence/schema.md`）。
2. 修改 `production-authority.ts`：
   - `evidence` 每项增加 `method` 字段：`schema` 和 `sourceValidation` 只接受 `verified`；`completeBackupRestore` 接受 `d1-export-restore`（D1 方案）；`permissionAudit` 接受 `review` 或 `waiver`（D2 方案）。
   - **不能删除**任何一项检查，只是把它对应的证据类型改成实际可得的那一种。
3. `production-assembly.ts`、`worker.ts`：在 `ACCOUNTS_ENABLED`、`STAGE2_ACCESS_ENABLED` 都为 true，且 `MATERIAL_ORIGINALS`、`MATERIAL_CLEAN` 两个绑定都存在时，调用 `registerReviewedProductionAssembly()`；条件不满足就保持关闭。关闭时旧功能照常运行（v0.5.13 的全部功能不受影响）。如果 810d698 里已经有 `production-bootstrap.ts` 和对应的接线，直接复用。
4. 把 C 类模块从这条路径上解开（保留文件）。
5. 测试：在已有的 `tests/stage8-production-assembly.mjs` 等文件里补用例：
   - 记录缺一项 → 关闭；
   - `method` 不符 → 关闭；
   - 记录里的 sourceRevision 与构建 SHA 不符 → 关闭；
   - 绑定缺失 → 关闭；
   - 全部正确 → 打开，而且旧功能的回归不变。

### S2　DeepSeek 真实接入与后台时机（≤300 行）
1. `cloud/intake/deepseek.ts`：开放 `approved_live`，文本和图片都开放（按 D4 的“已定”做法）。把截图适配器（`ScreenshotAdapter`）从 `disabled` 和 `synthetic` 改为可以真实调用；扫描版 PDF 由浏览器渲染前 8 页，作为图片上传，服务端照常校验魔数、张数和大小。传输优先用 810d698 的 `production-deepseek.ts`；找不回来就重写，要求：固定 endpoint `https://api.deepseek.com/chat/completions`；密钥只从 `GRADER_API_KEY` 读取；`AbortSignal` 超时；响应体大小上限（复用 `readModelResponse`）；不记录正文和密钥。
2. 模型名用 `deepseek-flash`，与已核实的价格目录一致。第一次真实调用后，核对响应里的 `model` 字段，并写进 launch-log。
3. 预算：按 D4 的上界在发送前预占，用 `usage` 的真实 token 数结算；没有 usage 时按上界保留。沿用现有的人民币平台池（每日 ¥10、累计 ¥100）和两本账本，不新建账本。
4. 结算：交接文档里说的“可信 R2 回执”如果在 810d698 里是必需的，就改成用响应里的 usage 直接结算，并在文档里说明为什么。不要等 DeepSeek 账户侧的结算回执。
5. 后台（D3）：上传事务提交后，`ctx.waitUntil(runtime.process(job))` 立即处理；失败的任务留在 outbox 里，由晚间 `reconcile()` 补处理。补测试：处理成功、处理时模型失败、重复处理的幂等。
6. 测试：沿用 `harness/ai-acceptance/` 和已有的 deepseek 测试，用桩 fetch 覆盖：
   - 正常返回；
   - 返回 400／401／429／5xx；
   - 返回结果被截断；
   - 返回非 JSON；
   - 预算用尽时**不发送请求**；
   - 当次请求的上界超出单次上限时拒绝；
   - 图片：PNG／JPEG 正常；GIF／WebP 被拒；伪造魔数被拒；第 9 张或总量超过 8 MB 被拒；按张数计入的上界算对；`usage.prompt_tokens` 超过上界时停用图片识别；
   - 扫描版 PDF：浏览器端渲染出的图片张数不超过 8，带文字层的 PDF 不走图片路径。

### S3　迁移与绑定（≤200 行）
1. 把 `0006`–`0011` 从 `stage2-drafts`、`stage3-drafts` 移到正式迁移目录，接入 `production-migration-ledger.mjs`。`publish-cloud.mjs` 的 `migrateBeforeDeploy()` 在 0005 之后按顺序执行。保留现有的哈希批准写法。
2. **在恢复用 D1 上演练**（D1 方案的第 2、3 步，同时也是迁移演练）：
   - 导入生产导出；
   - 跑 0006–0011；
   - 核对旧表行数和内容哈希都没变；
   - 计算新的 schemaHash，写进上线记录。
3. 绑定：用 `reviewed-resource-binding-delta.mjs` 生成只新增两项的增量：
   - `MATERIAL_ORIGINALS → unncstudy-private-originals`；
   - `MATERIAL_CLEAN → unncstudy-private-clean`。
   `production-release-state.mjs` 只放行这个增量，其余绑定必须完全一致。新增变量 `STAGE2_ACCESS_ENABLED=true`；`STAGE2_MAINTENANCE_ENABLED` 按 `release-maintenance` 的设计决定初始值（建议初始为“关闭”，S7 再打开）。
4. `publish-site.yml` 增加一个 `workflow_dispatch` 布尔输入 `approve_1_0_bindings`，只有它为 true 时才传入增量批准。首次上线后，这两个绑定就成了线上现状。

### S4　权限审查与文档（≤150 行修复）
1. 按 D2 执行。选 a 时：Codex 把审查范围（文件清单和源码 SHA）发给用户，由用户转交 Claude。拿到发现清单后逐条修复或说明，再请 Claude 复核一次。最终报告入库为 `release/evidence/permission-review.md`。
2. 文档：
   - `CHANGELOG.md` 的 `## 1.0` 改为发布日期，删掉过时的“模型默认禁用”说法；
   - `README.md` 的 `workbench-status` 在上线前保持 `candidate:"1.0"`，上线后改为 `published:"1.0", candidate:null`。
3. `AGENTS.md`：“工具与资料分工”第 8 条写着“不新增文件上传或解析功能”，第 10 条写着“只有 admin 网页答题结果可以上云”，都和 1.0 的普通用户上传有冲突。**先把拟改文字发给用户确认**，再按基本规则第 13 条，先把原文件原样复制到 `90-System/Versions/AGENTS/AGENTS-YYYY-MM-DD.md`，然后修改。已有快照一律不动（`tests/audit-docs.mjs` 有哈希校验）。
   - 第 10 条里“除非用户明确指出解除，否则不得解除”的限制，**必须由用户明确表态**。Codex 不能替用户解释成“已经解除”。

### S5　冻结候选（时间盒 3 小时）
1. 本地跑受影响的测试文件、`tsc --noEmit`、lint、format、build。
2. push 后看完整 CI（`workbench-regression.yml`），把 run 链接和 SHA 写进 launch-log。
3. 本地隔离预览（`scripts/stage2-preview.mjs`）走一遍上传流程。模型用桩，页面上必须显示“模拟模型”，不能误导。

### S6　上线确认包（发给用户，逐项批准）
一条消息里逐项列出，等用户逐项回复：
1. 候选 SHA、CI 链接，以及合并 PR27 到 main 的方式（PR27 目前的 base 是 `codex/stage2-contracts`，要改为 main，或者另开一个指向 main 的 PR）。
2. 生产变化清单：
   - D1 新增 35 张表（0006–0011，只新增）；
   - Worker 新增两个 R2 绑定和 `STAGE2_ACCESS_ENABLED`；
   - 不改 Secret、cron、DO、域名（如果 D3 选了新 cron，单独列出）。
3. 备份恢复演练结果（D1 方案）和回滚方案：
   - Worker 回滚到旧版本 ID；
   - D1 用 Time Travel 回到书签；
   - 说明清楚：Worker 回滚不会回滚 D1，回滚 D1 会丢失上线后写入的数据。
4. 身份变更的具体 SQL（见 S7 第 4 步），一条一条列出，保留所有 UUID。
5. 真实验收计划和预计费用（几次文本请求和 2 次图片请求；按上界估算每次都远低于 ¥0.1，计入 ¥20 验收预算）。
5a. 停写窗口的具体时间，以及要暂停、恢复的三个定时任务（S7 第 1 步）。
6. 权限审查报告（D2）。
7. AGENTS.md 拟改文字（S4）。

### S7　上线顺序（用户批准后，一步一回读）
1. **停写窗口**：用“受控操作窗口”代替 PR27 说明里缺的“原生写者控制器”。避开 07:30 和 22:30–23:10 这两个时段；窗口开始前暂停三个云端定时任务：“每日启动检查”、“云端同步”（`trig_01Wu7eFS64Wx1tkN6jWKMLj9`）、Codex 备份（`CODEX_BACKUP_ENABLED`），窗口结束后恢复。窗口内不运行 `pull-reviews`，也不在网站上作答。然后取 D1 书签，再做一次全量导出（与演练用的是同一个脚本）。
2. 发布：工作流勾选 `approve_1_0_bindings`。迁移回读、绑定回读、版本回读三项必须全部成功。生产装配此时为**关闭**（维护状态），旧功能可用。
3. 回读确认：新表存在；旧表行数没变；`/api/public/app-version` 显示新提交。
4. 身份：按已批准的 SQL 执行，逐条回读：
   - owner 绑定到 `legacy:admin`，登录名 `provest`；
   - 原 provest 账号改登录名为 `provestx`；
   - 显示名按第 3 节的约定设置。
   用户本人登录 `provest` 和 `provestx` 各确认一次。
5. 打开生产装配（release-maintenance 的初始化／开放），回读状态。
6. 真实验收（见下）。
7. 全部通过 → 更新 README 状态 → 告诉用户“已上线”，附上证据；任一项失败 → 先关闭装配（旧功能不受影响），记录原因，再决定修复还是回滚。

**真实验收清单**（用合成文件，不含私人内容）：
1. 用 `provestx` 登录，上传一页合成 PDF（内容例如“ECONF001 synthetic notice, Problem Set 0 due 2026-10-30 23:59”）。几十秒内应出现真实 DeepSeek 草稿（不是要等到晚上），并核对：课程识别为 ECON；截止为 2026-10-30 23:59，依据为原文。
2. 修改草稿的标题后确认 → 资料和待办保存 → 刷新后仍在。
3. 再次上传同一文件 → 提示重复，不产生新的模型调用（核对账本只有 1 条）。
3a. 图片识别：上传一张合成截图（PNG，内容例如“CALC synthetic quiz 1, deadline 2026-11-02 18:00”），再上传一份只有图片、没有文字层的合成扫描 PDF（2 页）。两者都要得到真实草稿，并人工核对识别出的课程、标题和截止是否与图上的文字一致。核对账本里的 `prompt_tokens` 没有超过上界。
4. 账本：记录的实际 token 数大于 0，费用与上界的估算一致。
5. 隔离：用 destinyrr 或 preview 账号登录，看不到 provestx 的原件、草稿和待办；直接调用接口返回 403 或 404。
6. 管理：用 `provest`（owner）登录，管理功能可见，能看到审计记录；普通账号看不到管理入口。
7. 旧功能抽查：admin 的回忆练习页面、任务中心、练习记录都能正常打开（只打开，不提交作答）。
8. 收尾：把验收用的待办勾选完成；把验收资料按产品现有的删除或回收流程处理。

---

## 6. 上线后的队列（每项一个小 PR，开工前请用户确认范围）
1. 网站上传与本地正式资料（Git 课程目录）的衔接：启动检查时报告“网站已确认、尚未归档的上传”。
2. 扫描件超过 8 页时分批识别（1.0 只处理前 8 页，界面要提示“只识别了前 8 页”）。
3. 净副本、对外共享、初始题复用：需要可靠的干净来源，用户提供之后再做。
4. 失焦或重新聚焦时不重复显示整页加载（如果 1.0 还没完全解决）。
5. 需要时，把 C 类的全量备份模块接回来（独立 PR，单独评估）。

---

## 7. 遇到困难怎么办

| 情况 | 做法 |
|---|---|
| 找不回 810d698 | 不停工。按 S2 第 1 步重写传输（约 100 行）；装配接线按 S1 写。在 launch-log 里注明。 |
| 图片识别结果不准 | 先用合成截图在桩测试里核对请求格式（图片确实发出、顺序正确），再调提示词。真实识别仍然不可靠 → 报告用户，附上样例；不要悄悄关闭图片入口。 |
| 生产装配仍然打不开 | 用测试复现到具体哪一项检查拒绝了，修那一项。不要为了打开而删除检查、放宽成 true，或者往记录里填假的证据。 |
| DeepSeek 返回 400 | 检查参数（`thinking`、`response_format`、`max_tokens` 上限），一次只改一个参数验证。返回 401／403 就停止，请用户检查 Secret。 |
| 草稿质量差 | 先在桩测试里用合成文本复现，再调提示词和服务端校验。不换成更贵的模型，不加多轮对话。两次调整都没改善 → 报告用户，附上样例。 |
| 迁移演练时旧表行数或哈希变了 | 立即停止，不进入 S6。查明是哪条 SQL 造成的；修正后从导入导出开始重新演练。 |
| 发布时 Cloudflare 报权限错误 | 停止。告诉用户令牌缺少哪项权限（例如 R2 读取或 Workers 编辑）。不换用别的令牌。 |
| 发布后发现问题 | 先关闭生产装配（旧功能不受影响）。只有旧功能也坏了，才回滚 Worker 版本。D1 回滚需要用户单独批准。 |
| CI 失败 | 先在本地复现，修根因。与本次改动无关（main 上也失败）就写明原因。偶发问题最多重跑一次确认，重跑变绿也要写明“根因未查明”。不删测试，不削弱断言。 |
| 体量超过 4.1 的预算 | 停下，说明多出来的是什么、能不能移到第 6 节，请用户决定。 |
| 平台安全拒绝 | 记录原文，报告用户，不改写措辞重试，不拆分任务绕过。 |
| D1 租约被占用（退出码 75） | 按工作流已有的重试逻辑等待；不释放别人的租约。 |
| 与 AGENTS.md 冲突 | 停下，把冲突的条款和拟改文字发给用户，不自行修改规则。 |

---

## 8. 每次汇报的固定格式

```text
步骤：S? 名称
提交：<SHA>（分支，已 push：是/否）
完成：…
验证：<命令> → <结果>（对应 SHA；CI 链接）
未验证：…
需要你：…（无则写“无”）
下一步：…
```

## 9. 用户需要确认或操作的事项

| 时点 | 事项 |
|---|---|
| S0 | 如果 Codex 推送 810d698 失败：把 bundle 文件交给 Claude 或另行保存 |
| 已完成 | 第 3 节的 D1–D4 四个决定（17:02 已定，D4 含图片识别） |
| S4 | D2 选 a 时：把审查范围转交 Claude，再把报告转回给 Codex；确认 AGENTS.md 第 8、10 条的拟改文字 |
| S6 | 逐项批准确认包：合并、发布、绑定、迁移、身份 SQL、真实验收 |
| S7 | 本人登录 `provest`、`provestx` 各确认一次 |
| 之后 | 第 6 节每一项开工前确认范围 |
