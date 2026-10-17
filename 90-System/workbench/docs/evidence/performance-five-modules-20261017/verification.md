<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 五模块性能修复验证

基线为 `a761b5e76f1cd27af81fd0ead97cf7432357b2fe`，产品整合提交为 `e163379f87a9829ad880014c727e670e1143c065`。具体计数、验证范围及真实D1只读证据见 `result.json`。

本批按用户明确指令仅做本地定向验证，不运行GitHub CI或Claude审查；发布仍经GitHub工作流，保留来源树核验、备份、资产retain和D1租约。只部署最终整合树，依赖PR不单独发布。

关键可复现检查：

- `node --test tests/learning-list-performance.mjs`：metadata列表、候选、完整来源隔离。
- `node --test tests/recall-only-generation.mjs tests/private-question-regeneration.mjs tests/configured-question-regeneration.mjs`：专用模板与只读核对。
- `node --test tests/material-question-client-performance.mjs tests/learning-background-refresh.mjs`：共享读取、主锁与迟到结果。
- `node --test tests/stage2-access-tasks.mjs tests/automatic-upload-runner.mjs tests/processing-queue-reads.mjs`：批量读回、明确待办确认、队列隔离。
- `node --test tests/budget-window-performance.mjs tests/stage4-legacy-daily-usage.mjs tests/phase15-production-model-ports.mjs`：固定到期、账务、实际发送前检查。
- TypeScript、受影响文件ESLint/Prettier和最终构建全部通过。

本地结果不能替代生产耗时实测。后台上传仍使用既有分钟调度和单执行租约；本次没有提高模型并发或新增waitUntil付费调用。临时额度在北京时间2026-10-18 08:00自动失效，历史费用与UNKNOWN预占保留；恢复正常限额时余额可能为零。
