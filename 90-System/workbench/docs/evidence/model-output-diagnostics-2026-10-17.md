<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 上传响应校验诊断

- 生产基线：`31674416f5c604fbd2c53e5ce299575288df7cce`。
- Safari/Cloudflare 同一 invocation：2026-10-16 19:23:49.188 UTC `fetch_enter`，19:23:55.588 UTC `fetch_response` HTTP 200，随后 `response_validation / UNSAFE_OUTPUT / 422`。不在本文件保存 invocation ID、正文或截图。
- 精确只读 D1 诊断：[run 38957707165](https://github.com/provestx/unnc-year1/actions/runs/38957707165)。PDF 已解析一页；execution unknown、failurePhase response_validation、billing reported、usage 存在；实际已结算 ¥0.014694，没有 capture、receipt 或识别草稿。
- 已确认通过外层 JSON、usage 及结算检查；现有记录不能恢复 PDF 的具体后续校验原因。不能把没有 capture 当成未发送，也不能把这次故障归于旧后台 30 秒限制或 Claude 节点。
- 确定修复仅为提示词契约：image、slide、document 的分类证据、任务证据、回忆题来源必须带正确 unit。校验器继续拒绝缺失或错误单位；旧 PDF 省略 page 单位仍兼容。这不证明本次 PDF 或真实 AI 已恢复。
- 新诊断仅包含固定阶段、原因码，以及明确允许的 schema 路径和 issue 类型；不记录原字段名、值、正文或 Zod 原始消息；公共错误响应不增加诊断字段。异常仍按原路径抛出，usage、证据、安全、隔离和不确定预占规则不变。
- 本地针对验证：`model-output-diagnostics`、`stage6-model-response-bounds`、`stage2-intake-ai`、`phase15-production-deepseek` 共 73/73，通过旧拒绝规则、来源单位、日志无正文、公共错误字段、已结算后拒绝与同操作重放不再发送检查；日志 `/tmp/unnc-safe-output-targeted-tests.log`。TypeScript 与定向 ESLint 通过。最终集成对应其实际源码另记；未新增真实 AI、生产日志 API 或数据写入。
- 最终固定枚举过滤后的源码测试 **96/96** 通过（含实际本地 D1 production ports 23 项），零 skip；日志 `/tmp/unnc-safe-output-final-tests.log` SHA256 `862f7ade38e136914ff69e7dbc211b4974fffd13d2a42995f6349f1053e4ec20`。独立审查核对9文件哈希与补丁，无P1/P2；类型、lint、格式与diff检查通过。
- 集成已发布练习页与容量 PR64 后，TypeScript、空 STUDY_ROOT cloud 构建通过；发布来源/原生容量/安全诊断定向 **45/45** 通过，零 skip。实际固定来源为 PR65 / `codex/1.1-safe-output-diagnostics`；中间 PR64 不可单独借用发布入口。保留 main/head/tree、每个构建文件、备份、维护、retain 与租约检查。GitHub CI 按用户要求跳过，没有称为全量回归。
