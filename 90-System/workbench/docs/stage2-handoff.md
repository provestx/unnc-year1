<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 开发候选 · 可转发的两路开工交接

当前契约为 [修订 4](stage2-contract-revision4.md)，包含可信管理员目标精确查询及独立审查恢复修复；产品 1.0/包 1.0.0，线上 v0.5.13 不变。

共同要求：从父对话给出的 `codex/stage2-contracts` 精确 SHA 建独立开发分支，先完整读根 `AGENTS.md`、`90-System/notes/gemini-self-review-checklist.md`、`docs/stage2-contracts.md`、`lib/stage2-contracts.ts`，确认基线、真实代码根目录 `90-System/workbench/`、自有分支、可写清单和验证计划。当前用户明确授权直接开发两路；冲突以本轮授权为准，不重问已授权事项。

后续先读 [兼容修订 4](stage2-contract-revision4.md) 和 [1.0 验证报告](stage2-1.0-validation.md)，按父对话发送的新精确 SHA 应用共享契约；不要继续把 PDF-only 或旧规范化表夹具当实现依据。A/B 源任务已结束，B 后续文件由用户明确授权转给唯一集成负责人；新并行任务须重新分配自有分支及可写路径。

仅实现分配模块、合成测试、draft PR；不生产迁移/上线，不改真实账号、权限、provest/destiny 数据，不配置凭据、不调用付费模型/新增付费资源。只用 DeepSeek 端口，默认 disabled、测试 synthetic。网站不做 Notion 模块；普通账号作答评分云端写入限制继续。

**实现 A（建议分支 `codex/stage2-access`）**：负责可信 UUID/capability、平台 owner 任免、数据 owner 与旧主人映射适配、大小写显示、密码重置对新特权角色的全链保护、本人网站任务 CAS/幂等、专用管理正文审计；实现 IdentityPort、TaskConfirmationPort、AdminAuditPort。A 不替 B 写课件/上传；TaskConfirmationPort.prepare 只返回无副作用参数化计划，由 B 单事务编排，不能先 tasks/save 再 confirm。先交端口实现及反例测试供 B 集成。

**实现 B（建议分支 `codex/stage2-materials`）**：负责稳定课程/学年学期 ID 与别名、确切课件版本/服务端 hash/上传收据/原件净副本、暂存解析草稿用户确认恢复回收、DeepSeek strict schema/来源/安全验证、按确切版本资格与可靠初始题、唯一贡献事务和按钮栏金色标注；实现 IntakePort、MaterialPort、DraftProviderPort、DraftValidationPort、BodyReaderPort。先用共享合成 identity/provider 和自有模拟 task/audit adapter，待 A 端口到位替换。22 页 0 annotations 不是净化通过证据；扁平笔记先可行性，失败页不共享原件、不臆造正文，已有初始题优先复用。

**双方只读共享入口/迁移**：所有 `cloud/migrations/**`、schema、迁移/发布脚本、handler/worker、page/courses/workbench-views、共享类型/契约、全局配置/package/lock/CHANGELOG/workflows 均由唯一集成负责人修改。详细可写路径见主契约表，新增字段/索引需求写到自己的 docs，不生成共享 SQL。迁移保留 0006 身份审计、0007 课程课件、0008 暂存共享；双方报告设计输入，集成负责人统一生成与校验。

交回精确 SHA、修改文件、端口使用样例、运行命令/结果、依赖与配置、未验证点和 draft PR。删接口先追踪调用/mock/断言，不删断言、不 skip。跨模块合并后由唯一集成负责人做安全、并发与恢复验收；不得把 mock 或旧生产 CI 当新功能验收。
