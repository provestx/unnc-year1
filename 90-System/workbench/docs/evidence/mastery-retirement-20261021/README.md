<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 掌握度退役：合成验证证据

基线 `5a8b1541804ad77045ea3659dee42a51c83c316e`，隔离云端工作树，Node v24。完整删除清单与边界见 [退役说明](../../mastery-retirement-20261021.md)。本目录没有线上验收或部署证明。

| 记录 | 结果与范围 |
|---|---|
| core-node.log | 225/225：recall-modes/history/multiuser-history/workbench-state/tasks-and-archives/native-guided-learning/stage3-learning-client/repository/service/learning-background-refresh/mastery-retirement |
| integration-d1-http.log | 357/357：strict-model-output(含D1)、stage3/4 HTTP、stage6 maintenance HTTP、stage9 legacy bootstrap、audit-backend/usage/navigation、task-details；CLOUDFLARE_CF_FETCH_ENABLED=false、遥测关闭 |
| accounts-snapshots.log | 65/65：multiuser-accounts/preview-account/native-course-snapshot-display。身份限制追加前运行；模拟身份，不是生产账号 |
| performance-d1.log | 25/25：learning-list-performance；SQLite及实际本地Miniflare D1。追问一次候选SQL和一次同来源元数据解析 |
| retirement-recovery-final.log | 84/84：后台刷新、repository/service与退役专属6项，含旧数据字节不变、旧回执、无指标表访问、付费结果模拟冲突恢复和旧错误恢复不复活 |
| last-targeted.log | 60/60：regression-selectors/mastery-retirement/recall-modes/audit-docs/workbench-state，覆盖当前runner三项新增且保留原顺序 |
| leave-prompts.log | 14/14：共享草稿离开保护完整保留，仅模式标识改名；没有删除原断言 |
| types.log / format.log / lint.log | 类型和格式成功，ESLint 0 error、32 warning；未宣称零警告 |
| build.log | 最终Worker构建成功；空合成STUDY_ROOT，无发布命令 |
| browser-recall-navigation.log / completion.log | 普通作答、自动保存、恢复、20题导航、320/390/1280宽度；本地HTTP模拟，真实AI为0 |
| browser-report.log、report/ | 批改报告320/390/1280，读取绑定、缓存／失败／空值，mutation=0 |
| browser-retirement-before-identity-restriction.log、legacy-synthetic-before-restriction/ | 历史合成admin入口；课程／回忆／历史390/1280无旧指标、无旧API、无横向溢出，旧书签308。保留原身份原证据 |
| browser-retirement-provest.log、provest-owner/ | 用户追加检测身份限制后，用独立合成provest登录，服务端platform_owner；相同三页390/1280检查通过。此owner结果不充作普通用户隔离证明 |
| baseline-known-failure.log | 基线独立worktree的production-runtime为11/12：旧签名维护恢复预期200实际503，与候选先前检查相同。没有为此改动维护权限或放宽断言 |

所有用户、答案、来源、会话与费用均为合成；D1／SQLite／R2都在可丢弃本地环境。没有真实生产账号登录、数据库清理、迁移、部署、Notion写入或真实付费模型调用。网络严格输出测试最终记录externalAttempts=0、externalCompleted=0。

上述分组有交集，不能相加成唯一测试总数；本次未完成全仓回归或GitHub CI。原一次全仓并发命令没有取得结束结果，未计入通过。基线失败不是本次新失败，也未据此宣称发布门禁全绿。

manifest.json记录基线、依赖锁哈希及最终源文件摘要。检查在提交前工作树执行；Markdown、日志、截图的保存不会改变该源码摘要。并行UI分支的通过结果不属于本目录。

日志的可读副本仅规范化行末空白；同名 `.log.gz` 保存规范化前的原始字节，事实与结果未改写。
