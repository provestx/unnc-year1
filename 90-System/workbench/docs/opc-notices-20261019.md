<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# PPTX 包内关系与普通识别提示

基线为 PR141 合并后的 main `842d1cdefd91995fc261682328c0259bbaf4c0cf`，独立分支 `codex/fix-opc-notices-20261019`。保留 PR141 的识别成功待核对、原因展示及 UNKNOWN 处理，本批不发布。

## 已确认的问题与修复

用户真实 PPTX 在 `2ae0e4b0` 上传阶段返回 422 UNSAFE_OUTPUT；所提供的关系路径证据以 `/ppt/`、`/docProps/` 开头。原解析器拒绝所有前导斜杠。使用相同路径结构的合成包，基线复现 UNSAFE_OUTPUT；修复后根路径与相对路径均在 ZIP 包内解析，嵌套关系使用正确的包根目录。[Microsoft OPC 文档](https://learn.microsoft.com/en-us/dotnet/api/system.io.packaging.package.createrelationship)明确说明内部目标可以是以单个 `/` 开头的包内路径。外部 TargetMode、scheme、`//` authority、反斜杠、编码路径、query/fragment、越界、缺失 part、宏/OLE/ActiveX 和资源上限的拒绝保持。未执行附件或联网读取。

普通资料无待办、原文未写学年学期不是识别失败。本批新增两个可选结构化 notices：`no_tasks`、`course_metadata_from_selection`，客户端用固定中文说明展示，不靠匹配英文警告文案放行。`warnings` 仍是需要人工核对的自由文本，OCR 未核对、类型不明确、旧版任意警告均继续阻断自动归档。

只为 medium 增加一个有界例外：明确声明 `confidenceReason=missing_course_metadata`、模型 courseId 精确匹配用户所选课程，且学年或学期至少一项为 null。仍逐项要求真实分类证据、无课程建议/矛盾、无待办、无警告；服务端现有完成回执、operation/attempt/revision、来源、账号和最终原子提交检查不变。原始 medium 和 null 保留，不伪造 high，也不把课程学年写成材料明确提供的事实。

新字段可选且无默认填充，旧稿原内容与 canonical/hash 保留；旧自由文本不会自动改写为普通提示，已有待核对资料仍需人工确认。模型请求模板同时说明两类字段，新行为尚未通过真实供应商输出验收；无额外模型请求。

## 验证与边界

解析修复先在精确 PR140 基线上验证 Node 31/31、真实 workerd 6/6，随后移到 PR141 基线整合。自动识别、确认、状态与 UI 使用 SQLite/临时原生 D1、合成模型和浏览器夹具验证；最终本地及 CI 数量在 PR 交接记录列出，不声称完整回归。

浏览器预检发现旧夹具仍预期 PDF 按 catalog action 整文件拒绝，已按 PR132 被动读取策略验证原件/八页图片单次上传及零外部请求；无效资料等待与失回执后的只读归档呈现也按当前界面校准。另修正无上传权限且携带 intakeId 的面板应显示拒绝提示而非永久加载；服务端身份和权限规则不变。

原 artifact-tool PPTX 字节尚未传入此云环境，不能声称该原文件已解析通过；需上线后由主线程重验。PNG 的 UNKNOWN、原件、操作及费用状态保持，不重新识别、不退额、不清理用户数据。本批无迁移、预算/账号/维护调整或生产写入。
