<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 契约 v1 兼容修订 2：文件格式与原子任务接缝

用户范围包含文字 PDF、PPTX、DOCX 和截图。初版仅冻结 PDF 是接口缺口，不能据此缩小产品范围。本修订保持 `CONTRACT_VERSION=unnc-stage2-v1`，增加 `CONTRACT_REVISION=2` 和可选元数据，不修改现有路由、账号能力、Operation/Confirmation 基本形状或 PDF 的旧请求。由唯一集成负责人发布精确新 SHA 后交 B 在自己的文件内实现；不是已经启用全部格式。

## 格式和来源单位

统一导出 uploadMediaSchema/UPLOAD_MEDIA_TYPES、sourceUnitSchema、intakeDocumentSchema。白名单严格为：

| 文件 | 服务端验证后的 mediaType | 来源单位 | Count |
|---|---|---|---|
| 文字 PDF | application/pdf | page | 真实页数，最多 2000 |
| PPTX | application/vnd.openxmlformats-officedocument.presentationml.presentation | slide | 真实 relationship 排序的幻灯片数 |
| DOCX | application/vnd.openxmlformats-officedocument.wordprocessingml.document | document | 当前解析为一个完整文档单元，值 1；不伪称渲染页码 |
| PNG/JPEG 截图 | image/png 或 image/jpeg | image | 一个图像单元，值 1；结构通过不等于 OCR/净化通过 |

请求字段不增加客户端 MIME/owner/hash 声明；后缀、声明 Content-Type 和实际 magic/OOXML 结构共同核对，以服务端实际字节为准。其它 Office 旧格式、宏文档、WEBP/GIF/TIFF、加密或损坏、外部关系/脚本、解压炸弹继续拒绝。支持截图意味着进入明确验证/识别流程，不能默认为只支持 PDF，也不能把未识别像素编成文字证据。

MaterialVersion.mediaType 扩为该白名单，新增可选 sourceUnit；IntakeStatus 新增可选 document `{mediaType,sourceUnit,unitCount}`。未完成解析时 unitCount=null，解析后为真实来源单元数。SourceEvidence 和初始题 sources 新增可选 unit；DraftProviderPort/DraftValidationPort 的输入新增可选 document，extractedPages 项可带 unit。

兼容旧 PDF：缺 document/sourceUnit/unit 只能解释为 PDF page，旧 DTO 原样有效；新非 PDF 必须由服务端写入对应 metadata/unit，B 的严格 status、version、AI validator 和 UI 同步接收。字段名 page/pageCount 沿用为来源单元的稳定序号/数量，展示必须依单位显示“第 N 页/第 N 张幻灯片/文档 1/图像 1”。DOCX 一单元不生成虚构分页，截图不可生成虚构 slide/page 引用。

验证不止 shape：单位、编号、excerpt 必须逐字匹配同一服务端解析结果；模型不能选择源类型。OCR adapter 默认 disabled 时返回明确未识别/不可用状态，draft=null，不能显示或入库伪造 AI 草稿。PDF 扫描页缺可靠文本同理。只允许经审核的 OCR/解析适配器提供真实文本，没有付费调用授权或模型预算默许。

净页、初始题和分享继续绑定确切版本及 committed 上传回执。Office/截图解析成功不等于可以共享：缺独立净化、输出字节有效性、来源/题集 hash 证明时 blocked/unavailable，不回退私人原件。canonicalSha256 统一指全部净单元 verified 后、按编号排序的 `{page,sha256}` 数组 canonical JSON SHA-256；不是完整拼接 PDF/Office 的字节 hash，也不作为近重复自动归并资格。

## 原子任务接缝：精确 A/B 修正项

A `b37d16a` 已提供 gate/winningGate/committedCondition，plan.statements 内含正文、证据和静默零行的 SQL 回滚断言。新增 TaskAtomicConfirmationPort 作为原 TaskConfirmationPort 的兼容扩展，命名与 A 实际导出一致；没有虚构 batchAssertions()，也不增加客户端 SQL 或 HTTP 路由。

B `1fb854cb` 的同批确认目前没有调用 A gate，且要求 UUID taskIds，与 A `site_<operation UUID>_<draft UUID>` 不兼容。新共享 taskIdSchema 允许稳定 `[A-Za-z0-9_-]{1,120}` task IDs；draftTaskId、operationId、accountId、intake/version/receipt 仍严格 UUID。不得把所有 ID 的 UUID 检查一起放宽。

统一顺序：B 的 owner/intake/state/revision/attempt/draft/retention 前置条件 → A 原生 task gate（含任务状态 CAS）→ version FK 目标 → A 原始 plan.statements/批内断言 → B 上传回执/原件 formal ref/贡献/intake/完整确认回执及其批内断言 → 双方完整回读。任一步条件零行/外键/审计/回执不一致导致失败且无半入库。

B 可给 repository 提供显式 taskGate(plan, serverPrerequisite) 组装钩子，由集成方绑定 A.gate；taskChecks 绑定 A.committedCondition 的真实 SQL 失败断言，不能空检查或 JS 事后统计。不要复制/序列化 A 原生 plan 后再调用 verify（WeakMap 拒绝伪 plan）。多个并发提交重放用原完整回执，不把失败者的新 plan.taskIds 当获胜回执。

task links 由 A plan 写入并验证 `(owner_id,task_id,material_version_id,draft_task_id,evidence_json)`；B 不再插入一份仅三个字段的同任务链接。最终 schema 的版本主表可采用 B version_id，但 link 的 material_version_id 对该主键 FK；此 SQL 命名校准由集成负责人处理，不改变 HTTP materialVersionId。

## 交回 B 的定向任务

1. 在 B 的 DocumentParser/ParsedDocument/IntakeRecord、service/status/validator/UI 接入现有 parseDocument 的五格式白名单、来源单位和真实文本。补 public upload→状态/草稿→人工确认的每种格式反例，保持 PDF 回归；不要仅把独立 helper 测试称为公共上传支持。
2. 移除 service/version 的 PDF literal 硬编码，使用共享 schema；原件返回对应安全 Content-Type 和 attachment，私有下载与管理员审计分开。Office/截图未经证明继续阻止净副本/初始题共享。
3. 对齐上述任务 plan/gate/checks 与 taskIdSchema，去掉重复 task-link 三字段写入，保留所有原子/幂等/并发断言。不修改 A 文件或共享 migration，回交精确 SHA 和查询字段差异。
4. 模型工作必须贯通同一 AbortSignal/期限与恢复语义，超时不自动重发未知账单；独立报告 parser outbox、消费者装配、model job、ledger/预约/usage 的完成层级。真实付费/provider/OCR 配置仍未授权，不能用 disabled/mock 称完整可用产品。

A 无需改已有任务实现来配合格式扩展，需复核其审计 binary MIME 能力：PPTX/DOCX/截图网站正文可以由 B BodyReader 返回安全 extracted JSON/text 后专用审计，不能绕过 A 的格式/图片门禁或原件 fallback。若需要新增审计 raw Office/image 类型，先提交具体差异，由负责人通知父对话/A/B 后统一修订。

公共队列消费者、真实后台模型执行、有限预算审批、真实净化与题源证明、Worker CPU/内存及最终浏览器仍是未完成接线/验收项。父对话应将本精确修订 SHA 和上述清单转给 B，并通知 A；现阶段不合并 main、不生产迁移/部署、不设置凭据或真实权限。
