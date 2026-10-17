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

## 发布后真实结果

最终整合PR107已合并为`fd282599f5be1cf92757c739e9762867a17c9e3e`，与来源head `da626aefefd7c9b4fe4ae6744dfdeab9983c0c9c`的tree精确一致。[发布39043256971](https://github.com/provestx/unnc-year1/actions/runs/39043256971)成功，完整D1导出、Time Travel、私有恢复产物、静态资产retain和D1租约释放均完成，公开版本回读匹配。详见`post-release.json`。

同一无个人信息合成材料和题目实测：资料列表12391→6364ms；打开练习的必要POST及会话响应头57283→35010ms；保存作答54673→33492ms。初始题和资格读取各从2次降至1次，掌握度和历史在主控件解锁后并行；这些是浏览器实测，不代表付费链路通过。

第一笔新批改89.101秒后HTTP503，立即停止后续付费验收。[精确回执只读证明39045229764](https://github.com/provestx/unnc-year1/actions/runs/39045229764)确认：该请求失败于响应校验阶段，账务已明确结算¥0.007034，未产生回执；旧两笔UNKNOWN的¥2预占保持。源码复核排除此调用的后置receipt身份计时器假说，具体输出校验项仍需本次已有安全日志。未重放旧操作、自动退额或把失败当成耗时改善。
