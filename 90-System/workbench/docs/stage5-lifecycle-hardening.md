<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 材料生命周期低层可靠性修补

本批只修改 `cloud/materials/lifecycle.ts`、在 `tests/stage3-material-lifecycle.mjs` 末尾追加故障用例及本说明，不修改公共入口、迁移、账号或模型配置。普通 HTTP 客户端不能注入应用时钟或安装数据库触发器；以下是服务端时钟与数据库异常下的可靠性修补，没有发现普通客户端可利用路径。

撤回时读取 SQLite/D1 的真实 UTC 时钟，使用 `min(appNow, databaseNow)` 作为撤回时间，并在实际批事务末端断言该时间不晚于数据库执行时刻。保留期限仍为该时间加 30 天，因此不会晚于实际数据库提交时刻加 30 天。应用快 30 天不会把保留窗口延长到 60 天；应用慢只会使期限更早到期。正常同步时仅可能保守提前几毫秒，不声称撤回时间等于精确数据库提交时间。选择这个上界守卫，避免为了合成注入时钟重构既有夹具。恢复仍允许应用时钟更早拒绝，并在批事务前、末端使用数据库真实时间核验排他的 30 天截止；费用、外发、永久清理规则未改变。

操作 INSERT 后，在同一批事务的末端核验准确 `owner_id/operation_id/route/request_hash/version_id/revision/receipt/evidence`。触发器 `RAISE(IGNORE)` 忽略 INSERT 或改动证据时，失败 checkpoint 产生 SQL 异常，回滚收据、生命周期及操作记录。提交后回读仍用于确认保存，不能代替这条事务内保证。

新增两个独立命名用例，分别使用真实 SQLite 与一次性 Miniflare D1；只使用可信合成账号及私有字节，不调用外部模型。每个用例核对应用时钟快 30 天后生成的截止不晚于真实数据库时刻加 30 天，再恢复正常应用时钟；注入忽略操作 INSERT 的真实触发器，验证整批状态未改变，删除触发器后用完全相同原操作 ID 和请求重试恢复，并确认幂等重放。没有模拟等待 31 天，没有覆盖数据库真实时钟。

原有 13 个用例正文逐字保留。实现源码已改变，原 13 项的既有成功记录只能作为历史证据，不能冒称本次固定 SHA 全部通过。本批停止写入后，由集成负责人固定提交 SHA，再仅运行新增用例：

```sh
node --test --test-concurrency=2 --test-name-pattern='stage5 lifecycle hardening' tests/stage3-material-lifecycle.mjs
```

固定 clean 源码 `d8afec5f2d18b82110b5493171b3b5184192889f` 实际执行上述命令：仅新增2项，2 pass/0 fail/0 skip/0 cancel，实际 exit0，5.281秒。前后源码/锁/安装依赖一致；原13项未重跑。原始日志 SHA256=`0a1eb0aaed1a2e6d739bbac442e10654d73671d92a61a41d669f00df76d680c9`，来源及完整归档见[集成报告](stage5-release-preparation-validation.md)和[机器证据](evidence/stage5-release-preparation.json)。未执行生产迁移、账号/权限写入、部署、真实模型调用或永久删除。
