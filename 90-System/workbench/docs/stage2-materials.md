<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

以下保留 B 源提交的独立交付证据。接管后的五格式入口、实际 A gate、后台 modelJob/AbortSignal/费用未知恢复、直接 fflate 声明、恢复修复和本地 workerd 以 [修订 4](stage2-contract-revision4.md)、[1.0 验证报告](stage2-1.0-validation.md) 和当前源码为准；后文“待集成”和传递依赖说明是交付当时状态，不能当作当前联合验收结论。

# Stage 2 B：课件、暂存、解析与模型交接

本分支 `codex/stage2-materials` 从冻结基线 `b936329f0238c7a6f011c9bcb36f6c73151353ae` 开发，目标为 `codex/stage2-contracts` 的草稿 PR。只新增 B 自有模块、合成测试及本文；未修改共享契约、入口、配置、package/lock 或迁移。公共路由和迁移由唯一集成负责人装配。生产代码、真实账户、权限和数据未写入，没有模型实付调用、资源开通或凭据操作。

## 先处理这些集成边界

1. 冻结 `IntakePort`、`MaterialVersion` 和 UI 只接受 PDF。PPTX/DOCX/PNG/JPEG 的独立检查、文本提取/OCR 端口已实现并测试，但不能据此宣布网站已支持它们。DOCX 返回一个 document 单元，不能冒充真实页码。共享契约需另行明确 mediaType、slide/document/page 来源单位、图片来源证据和 MIME 门禁。
2. `TaskConfirmationPort.prepare()` 的 SQL CAS 更新零行不会自动回滚 D1 batch。B 要求 A 提供 `taskChecks(plan)`，在同一 batch 内用能抛 SQL 错误的后置检查验证任务确已保存。非零任务且缺少检查时拒绝确认；事后 `verify()` 只是补充回读。见下方样例。
3. 默认每个净化页面都 blocked，初始题 unavailable。`prepareClean` 必须接独立、可信的净化及证明适配器；不能把模型自称 verified、零 annotations、少量绘制对象或简单删除图形当证明。无法分离笔记的页不给净页，也不回退原件。真实扁平笔记净化、净页 PDF 有效性和效果尚未验收。
4. 解析有持久 outbox 和带 revision/attempt 的队列端口；模型草稿目前是请求内工作锁及恢复，并非离线自动完成的队列任务。模型默认 disabled。上线前仍需装配真实后台消费者、错误恢复、取消传播和费用预约端口；冻结状态响应尚无独立 model job 投影。
5. 新课程提议可保持未知，已有课程按 UUID/学年/学期人工选择。新课程确认创建、课件系列与新版人工归并、相似文件比较正文尚无冻结请求或持久化契约；本分支仅提供安全元数据候选和比较 UI。相似/同名永不自动合并或授权。

## 已实现的模块

| 路径 | 职责 |
| --- | --- |
| `cloud/intake/service.ts` | `IntakePort`；真实字节 hash、上传配额、解析、草稿、用户确认、取消/恢复、7 天临时回收与过期工作恢复 |
| `cloud/intake/repository.ts` | D1 参数化存储、版本去重、原件/收据/贡献者、操作幂等、对象写入意图、原子确认及批内断言 |
| `cloud/intake/adapters.ts` | 包装调用方提供的 R2/Queue binding；不创建资源、不生成公共链接 |
| `cloud/intake/deepseek.ts`、`ledger.ts` | 默认 disabled 的 DeepSeek 端口、有限费用审批门禁、尝试元数据与未知费用记录 |
| `lib/intake/parsing.ts` | 现有 pdfjs legacy；有界 ZIP/OOXML；PNG/JPEG 结构验证及默认 disabled 的截图识别端口 |
| `lib/intake/validation.ts`、`status.ts` | 严格 schema、课程一致性、逐页字面证据、期限来源、危险输出拒绝、私有状态校验 |
| `cloud/materials/service.ts` | `MaterialPort`、`BodyReaderPort`；确切收据资格、本人原件、净页及可靠初始题；管理读取供 A 审计装配 |
| `lib/materials/courses.ts`、`cleaning.ts`、`candidates.ts` | 稳定课程/显式别名及旧源映射；独立底稿净化证明；仅元数据的版本候选 |
| `app/intake/*`、`lib/intake/client.ts` | 独立上传/编辑/确认面板；确认丢响应时保存同一请求重试，只有匹配 saved 收据才回调成功 |
| `app/materials/*` | 绑定稳定 UUID 的金色贡献标注、人工比较候选组件 |

不同用户相同课程及相同服务端原件 hash 复用一个版本，各有私有 original 和提交收据。不同字节、不同课程始终分别建版本。版本 ID 从课程 UUID+原件 SHA 派生；净副本 revision 随首次准备生成，防止并发失败者删除胜者的净页。贡献者由首次成功确认事务确定，保留可信显示名原大小写，不按上传时间或客户端字段抢占。

原件 key 为 `original/<owner UUID>/<original UUID>`；净页为 `clean/<version UUID>/<encoded revision>/<page>/<SHA>`。所有对象写入先持久记录意图，数据库或删除失败不会丢失回收线索。只清理未获正式引用的临时对象；正式原件和版本保留，正式回收站入口留给集成方。`reclaim()` 和 `recoverExpiredWork()` 默认 dry-run，真实执行必须由受控后台显式传 `false`。

资格由服务端已验证且已 committed、未 revoked 的本人收据决定，同时核原件 owner/intake/hash/长度和确切版本。admin 不能绕过本人原件端点；管理正文通过 A 的专用审计端点读 `bodyReader`。`describe()` 仅元数据，`read()` 在异步存储返回后再次核 owner/revision/hash。净页检查当前 manifest、版本 revision、引用路径和字节 hash，blocked/missing/tampered 不取原件代替。

## 端口装配样例

下面展示依赖关系，`aTasks`、可信身份、审核源和 binding 均由集成方提供；本分支没有生产初始化器。

```ts
import { IntakeRepository } from "../cloud/intake/repository";
import { R2PrivateStorage, QueueParseDispatcher } from "../cloud/intake/adapters";
import { IntakeService } from "../cloud/intake/service";
import { createDeepSeekDraftProvider } from "../cloud/intake/deepseek";
import { createPdfDocumentParser } from "../lib/intake/parsing";
import { draftValidator } from "../lib/intake/validation";
import { MaterialService } from "../cloud/materials/service";

const repository = new IntakeRepository(existingD1Binding);
const storage = new R2PrivateStorage(approvedPrivateBucketBinding);
const intake = new IntakeService({
  repository,
  storage,
  parser: createPdfDocumentParser(),
  provider: createDeepSeekDraftProvider(), // disabled，不能自动补 mock/live
  validator: draftValidator,
  tasks: aTasks,
  taskChecks: (plan) => aTasks.batchAssertions(plan),
  dispatcher: new QueueParseDispatcher(approvedParseQueueBinding),
  // prepareClean / initialCandidates / initialEvidence 可不传，默认拒绝共享/出题。
});
const materials = new MaterialService(repository, storage, {
  auditOwner: trustedMaterialAuditOwnerLookup,
  // questionEvidence: 已审核题集完整 hash + 净页 hash + excerpt hash 证明适配器
});
```

绑定名仅为样例变量，不是新 wrangler 配置。公共 `/api/local/v2/*` 的鉴权、CSRF、Origin、路由及稳定错误响应由集成入口处理；服务内部另外核可信 UUID/capability/本人归属。`IntakePanel` 必须传可信 principal、确切课程目录、CSRF token 和 `onCommitted`，通过 `onProtectionChange` 接父页离开保护。不会将私有文件或草稿写 URL/localStorage。

队列消费者用 `intake.process({ intakeId, revision, attempt })`，不得接客户端提供的解析结果。`repository.pendingJobs()` 提供未出队 staged/validating 项；状态和异步结果使用 revision+attempt CAS。解析失败/取消后 resume 重新验证真实 bytes，旧草稿和旧收据清空；过期、已 committed 或 reclaimed 不能恢复。模型未知结果不自动重发；取消及过期恢复能挡住晚到结果，但不证明远端已停止计费。

任务方案必须返回 UUID taskIds、ownerId、operationId、与完整确认请求匹配的 requestHash。检查可采用以下形式，每条都在同一 D1 batch 中；不得只在 JS 里检查 batch 后的零行结果。

```sql
SELECT CASE WHEN <对应任务或任务操作的准确持久化后置条件>
  THEN 1 ELSE json('stage2-task-confirmation-failed') END;
```

不能使用只统计调用次数的空检查。原子确认同时保存版本、收据、A 的本人任务、任务链接、唯一贡献者和幂等响应；任一断言失败全部回滚。确认成功回读必须匹配 operation/hash/intake/version/receipt/taskIDs。并发同一 operation 只能返回已保存的同一收据，不能验失败者临时准备的新 taskIds；只有获胜 batch 对其 plan 作额外 `verify()`。

管理读取必须在 A durable audit 提交成功后调用 `bodyReader.read(target)`；`auditOwner` 必须提供明确可信课程材料 owner，缺失时无法描述管理净页目标。B 不自行授予业务管理员、不实现管理员任免，也不改作答/评分旧限制。

## 给迁移负责人的精确输入

下表是当前 repository 查询使用的列名，不是可直接上生产的迁移。唯一负责人统一设计 0007/0008、外键和升级映射，B 未生成共享 SQL。合成 DDL 仅在 `tests/stage2-intake-storage-helper.mjs` 的独立临时库中。

| 表 | 必需列/唯一约束 |
| --- | --- |
| `course_catalog` | `course_id` 主键；`payload` 为严格 CourseIdentity；稳定 UUID/代码/学年/学期/显式别名 |
| `material_intakes` | `intake_id` 主键、`owner_id,state,revision,attempt,retention_until,payload,confirm_gate` |
| `material_intake_operations` | `actor_id,route,operation_id,request_hash,state,receipt,intake_id`；主键 `(actor_id,route,operation_id)`；`intake_id` 用于取消/超时结算 pending 草稿操作 |
| `material_intake_artifacts` | `artifact_id` 主键、可空 `intake_id`、`owner_id,private_ref,retention_until,state`、可空 `formal_ref`；put 前先写 pending 意图，formal 后不可回收 |
| `material_versions` | `version_id` 主键、`material_id,course_id,server_hash,revision,payload`；唯一 `(course_id,server_hash)` |
| `material_initial_questions` | `version_id,revision,payload`；主键 `(version_id,revision)`；候选必须由可信 source/excerpt 证明批准 |
| `material_originals` | `original_id` 主键、`owner_id,intake_id,revision,payload`；payload 包含私有 key、服务端 hash 与 owner |
| `material_upload_receipts` | `receipt_id` 主键、`owner_id,intake_id,original_id`、可空 `version_id,committed_at,revoked_at`、`payload`；`original_id` 显式列用于正式引用保护 |
| `material_model_calls` | `attempt_id` 主键、`intake_id,state,payload`；只尝试/费用/usage 元数据，不存 prompt/原文/key |
| `material_contributors` | `version_id` 主键、`account_id,receipt_id,committed_at,display_name`；可信显示名快照，不 casefold 显示 |
| `material_task_links` | `owner_id,task_id,version_id`；主键 `(owner_id,task_id,version_id)`，对接 A 任务保存方案 |

`workbench_snapshot` 只在合成 A 适配器使用；B 正式仓库不假定任务表布局。`payload` 为对应 typed DTO JSON，intake 包含 `status,ownerId,filename,original,byteLength,pages,parsedRevision,draft,touchedAt,uploadedAt,parseAttempts,workDeadline`；`uploadedAt` 不随重试改变。版本 payload 为 `{version,title,manifest,initial}`。如统一迁移采用归一化字段，集成方应同步此 repository，不保持两套权威。

需要 owner 外键及 intake/original/receipt/version 一致性、课程 FK、同版本贡献唯一；pending artifact 可在 intake 尚未创建时存在，不能给 `intake_id` 非空强约束。建议索引：`intakes(owner_id,state)`、`(state,retention_until)`；operations `intake_id`；artifacts `(intake_id,formal_ref)` 与 `(state,retention_until)`；receipts `(owner_id,version_id,committed_at,revoked_at)`、`original_id`。模型 workDeadline 和上传日配额目前查 JSON，规模增大可加有索引的独立列，需保持同一 CAS 更新一致。

manifest revision 必须等于 version revision，页码完整且不重复。`canonicalSha256` 当前定义为按页号排序的 `{page,sha256}` 数组的规范 JSON hash，只有全页 ready 才写入；它不是拼接后完整 PDF 的字节 hash。若总装需要完整 PDF hash，应另定义字段或调整契约，不能混用。

可靠初始题优先 `existing_verified`，其次 `generated_verified`；都要严格整套 schema 和完整题集 hash、当前净页 SHA、具体来源 excerpt hash。未连接证明时 unavailable。`initialCandidates(version)` 是服务端审核映射钩子，可把已核对旧题源映射到确切版本；同名/同课程不能推导对应关系，也不会自动扫描静态库或调用模型生成。

## 有界执行与费用门禁

上传真实字节单件 20 MiB；本人同时最多 5 个活跃暂存、UTC 当日累计 100 MiB，取消也保留当日累计记录。配额在原子 create 中再次断言以挡并发。它们是技术保护值，不构成 AI 消费授权，产品额度可由集成方收紧后复验。

PDF parser 最多 2000 页/100 万字符/30 秒；service 接受逐页 5 万、总 25 万字符；模型输入最多 6 万来源字符、200 个课程、256 KB 请求和响应、8192 output tokens，不截断后假装完整。过长文档失败等待人工缩小，整本扫描 PDF 不纳首版。ZIP 最大 4096 项/单项 8 MiB/总解压 64 MiB/100 倍，实际 inflate、CRC、路径、外部关系、字段/DTD/实体和 XML 深度独立校验。PPTX 按真实 slide relationship 顺序；Office 图片、公式、布局保真未证明。PNG/JPEG 只做结构/尺寸门禁，结构通过不表示已 OCR 或净化。

DeepSeek 固定官方 chat endpoint、`deepseek-flash`、`thinking:{type:"disabled"}`、`response_format:{type:"json_object"}`、`stream:false`。Files API 未接入；没有把 PDF/Office 当图片文件 API 的合法输入。截图 helper 仅生成有界内联图像，冻结 text-only classify 未使用它。未改现网旧精细追问 grader，因此不能把新 adapter 参数当现网延迟修复或实测提速。

`approved_live` 需要调用方显式提供 key、有限费用 reservation 的 `approvalGuard`、持久 `DraftAttemptLedger`；即使传 key 也不自动启用。预算金额、用户日费用上限和实付校准尚未授权/实现，必须在外部 guard 落地，不能采用永远批准的生产 mock。begin 在发送前；usage 只取供应商返回，失败/timeout/缺 usage 为 unknown，不记零、不自动重试；ledger 不含敏感正文。

provider timeout 默认 150 秒，service work timeout 上限 120 秒；现有 CAS 阻晚到结果但未贯通 AbortSignal，可能先恢复本地锁而供应商仍执行。真实模型集成必须统一期限/取消及后台租约，未知费用预约应继续占用直到账务复核，不能恢复锁后无限重发。当前没有实付延迟或成本测量，合成 fetch 时长只检验控制流。

## 验证与剩余验收

云环境 Node `v24.19.0`、npm `11.9.0`；按冻结 lock 一次安装现有依赖，未更新依赖文件。pdfjs/fflate 来自现有锁，fflate 当前为传递依赖；如集成方决定直接声明，应统一修改 package/lock。Mac 全程不需要。

```sh
node --test tests/stage2-contracts.mjs tests/stage2-intake-ai.mjs tests/stage2-intake-client.mjs tests/stage2-intake-parsing.mjs tests/stage2-intake-lifecycle.mjs tests/stage2-intake-miniflare.mjs tests/stage2-intake-adapters.mjs tests/stage2-materials-access.mjs tests/stage2-materials-candidates.mjs tests/stage2-materials-courses.mjs
node --test tests/browser/stage2-intake-ui.mjs
npm exec tsc -- --noEmit --incremental false
npm exec eslint -- app/intake app/materials cloud/intake cloud/materials lib/intake lib/materials tests/stage2-intake-*.mjs tests/stage2-materials-*.mjs tests/browser/stage2-intake-ui.mjs
npm exec prettier -- --check app/intake app/materials cloud/intake cloud/materials lib/intake lib/materials docs/stage2-materials.md tests/stage2-intake-*.mjs tests/stage2-materials-*.mjs tests/browser/stage2-intake-ui.mjs
git diff --check
```

主组合已通过 155 项断言，浏览器 5 项通过，无 skip；TypeScript、定向 ESLint 和格式检查通过。helper 文件不单独计为业务断言。

证据分层：schema/私有权限/文件恶意反例/模型请求门禁使用合成样本；真实现有 pdfjs 解析生成 PDF、HTTPS 参考注释不 fetch；SQLite 验证失败后回滚；4 项实际 Miniflare 验证 Workers 增量 hash、本地 D1 batch 零行 CAS 断言回滚、并发版本/贡献者及同 operation 收据；Chromium 使用真实 React 和合成 HTTP 接口。它们不等于已装配的生产 Worker 验收。

尚需集成负责人验收：A 实际任务计划和批内断言、真实身份/CSRF/管理正文审计、公共 v2 浏览器流程、现有生产功能回归；目标 Worker 中完整 pdfjs 的 CPU/内存/依赖可运行性（超时协作取消不是硬 CPU 隔离）；真实私有对象/队列失败恢复；独立源净化和输出 PDF/图片有效性；旧初始题审核映射；Office/截图契约与真实来源单位；有限预算与供应商实测。默认安全拒绝的功能不能被标记为已产品化完成。

阶段判断只可收窄到“独立代码和本地合成/本地 D1/UI 基础已完成”。真实净化可行性、OCR 来源可信度、Worker CPU 及异步模型费用恢复是影响后续工期的主要未知；不据此承诺一天集成或整站上线。
