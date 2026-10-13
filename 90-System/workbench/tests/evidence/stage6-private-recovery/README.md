<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# L-FLOW-01 私人作答冲突恢复

基线 `e6015ea2a759be32b0612e08e11d4f349ea7d616`；实现与测试固定源码 `1a6f072e19a76c8ce6c943d44376022a1e8131a8`。独立分支 `codex/stage6-private-answer-recovery`，draft PR 目标 `codex/stage2-contracts`。运行改动仅 `lib/learning/client.ts`、`app/learning/PrivateLearningPanel.tsx`；新增两个局部测试及本目录证据。公共 DTO、backend、SQL、root 入口、保护回调契约均未改。

已读取 `b599459999100a10846cb9f1a6a943946f7406d1` 的 `stage6-p1-release-repair.md`，`ab71d13d2c0ef546de2de3b352e3cc1b2b2b2839` 的 `stage6-flow-audit.md`/私人学习报告，以及 `7f31dd6614305c83f1a3eaa032f7e01f82e0b27f` 的 `stage7-ai-cost-audit.md`。本路两运行文件在 4670 审计候选与 e601 基线间逐字节一致；复用旧权限、容量和模型边界证据，不重跑整组审计。根 AGENTS 已读，仓库无 `.agents/skills`、环境 `.agents` 为空；当前工具不支持对话重命名，已说明。

## 行为

同账号另一请求先推进 revision 后，旧页保存得到明确 409。原来队列永久保留旧 revision，原操作重试一直 409，保存/输入/历史持续锁定。现在只有严格 HTTP error envelope 验证后的 answer POST `409 REVISION_CONFLICT / retryable:false` 才进入冲突恢复。公开客户端错误或网络异常即使携带同名字段，也不能冒充已验证的响应。

冲突保留原作答和题目绑定；“刷新当前练习并保留作答”只读取原 session，不再次 POST 旧操作。可信的当前本人 session 回读成功后更新 revision/state/readOnly。用户核对记录并点击保存，才生成新 operationId。刷新失败仍保留冲突/草稿，允许再次只读刷新；不自动覆盖并发作答。原题不存在的响应不会把草稿重绑到其他题。归档状态明确提示先恢复，恢复练习也保留草稿。

未知提交、无效回执和有效 receipt 后回读失败仍保留精确原 operation/body。曾收到有效 receipt 后，即使重放被返回 revision 409，也不能改认成未提交。只对 answer 的确定拒绝增加恢复接口；grade、archive 等其他 mutation 的语义保留。历史列表刷新失败会明确显示记录已保存，迟到的初始 history 不覆盖较新的列表。

## 原复现与失败记录

`original-stale-repro.mjs.txt` 来自既有审计复现，仅替换本次 checkout 的两个绝对导入/根目录路径；只选择 stale 用例，没有执行容量诊断。直接绑定 e601 原运行文件，真实公共 HTTP handler/client/SQLite 确认 3 次相同 409、原 operation 入库 0、pending 持续 true，最新 session 可读。此用例通过证明缺陷存在，不计修复通过。

新增恢复测试在修改运行文件前的 SQLite/D1 两个选择用例均失败：0 pass/2 fail、child 1，失败点为缺少冲突恢复状态。原 stdout/stderr 保留。该初始新测试在后续格式与覆盖补充前未单独捕获源快照；不声称现在的测试字节与那次初跑相同。原审计复现及固定基线足以重新复现锁定。

浏览器支持运行及更正详见 `support-result.json`。第一轮 2/4 通过，两个竞争写入请求在测试准备阶段因 context.request 缺同源 Origin 得到 403；原测试字节已按 provenance hash 保存，后改为浏览器同源 fetch。第二轮 3 pass/1 cancelled，迟到响应用例 120s 超时；第三轮 3 pass/1 cancelled，首项 120s 超时。这两次没有 checkpoint，具体 await 未确认，不作业务缺陷归因。第四轮 2 pass/2 fail，明确记录 Playwright initialHistory.finished() 的 10s 等待超时。单首项诊断 1/1，第五轮更正后 4/4；改用有界 ResourceTiming 完成信号，确切 held Request 绑定旧响应，正式测试再等待较新的读取完成后释放旧响应。全部原源码与日志保留；这些 dirty 支持运行不计正式验收。更正仅测试准备/等待时序，没有改变服务端 CSRF 或授权校验。

## 固定源码验证

`formal-result.json` 保存正式运行的 HEAD、clean、相关源码、锁、安装依赖清单 hash、子进程命令、直接 status/signal/error 和 stdout/stderr hash；`formal-before.json` 与 `formal-after.json` 完全一致。独立 checkout 按基线锁运行 npm ci，792 包成功，锁未变化。Node24.19/npm11.9、Miniflare4.20260515.0、Wrangler4.92.0、Chromium151.0.7922.173。

| 检查 | 结果与范围 |
| --- | --- |
| 新客户端/HTTP/数据库回归 | 7/7；SQLite 与一次性真实本地 D1 的 stale 拒绝→可信刷新→新操作唯一提交，GET 错误/无效回读/原题变化、receipt 后回读409、公开错误冒充、并发刷新和 abort 迟到响应 |
| 既有客户端四项定向回归 | 4/4；same-origin/CSRF/hash、丢响应原操作重试、无效回执保持、合法更高 revision 回读。没有运行身份隔离用例 |
| 新 React/浏览器/本地 D1 接缝 | 4/4；同账号另一同源请求推进 revision，保草稿、GET-only 恢复、双击一次保存、归档→恢复保草稿、receipt 回读失败原操作重放、辅助列表失败、确切旧 history 迟到 |
| 非增量 TypeScript、四个变更文件 ESLint、局部 Prettier | 三个独立 child 0 |

测试 fail/skip/cancel 均0，六个正式 child 均 status0/signal=null。浏览器外部 URL 全部阻断，学习 model mode disabled/sendCount0。浏览器使用当前 React 代码的局部 esbuild 预览，没有执行整站 framework build，不能称完整生产构建或远端 CI 通过。竞争请求模拟第二写入方，并非物理多设备/操作系统标签切换验收；readOnly UI 提示未单独新增浏览器用例。

## 集成接口与未测

新增 `LearningMutationQueue.hasConflict` 与 `recoverConflict(): Promise<LearningSession>`；`hasPending` 在冲突恢复成功前仍 true，`retry()` 在明确冲突时返回 `CONFLICT_REQUIRES_REFRESH`。当前 panel 已接这些接口，保留原 public props 和 onProtectionChange 签名。`LearningClientError.status/retryable` 为可选客户端错误元数据，没有改变 backend error DTO。

可运行：

```sh
node --test --test-reporter=tap tests/stage6-private-recovery.mjs
node --test --test-reporter=tap tests/browser/stage6-private-recovery.mjs
node --test --test-reporter=tap --test-name-pattern='lost mutation reply|unbound receipts|a receipt is followed|learning HTTP requests' tests/stage3-learning-client.mjs
```

浏览器选择器的最终纳入由协调器处理，本路未改 CI/root 入口。L-FLOW-02 的 1MiB/长会话容量契约保持交协调器处理，没有增加响应上界、删答案或声称容量已恢复。未做完整全库/权限审计、完整远端 CI、生产、真实模型、计费或 Mac 验收；平台阻断的身份隔离审计没有重试或换入口。真实模型出站与发布保持关闭，没有 main 合并或部署。

原日志按字节保存，含工具输出行尾空白；整份交付的 git diff --check 返回2，告警仅在按字节保留的原日志；排除 .log 后检查返回0。非日志交付文件单独检查，不为排版改写原始失败。
