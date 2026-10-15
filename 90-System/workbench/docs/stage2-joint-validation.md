<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 第 2 阶段联合开发验收记录（79dfdefa 历史证据）

本文保留 79dfdefa 代码树的执行记录。当前 1.0 / revision 4 代码归档为 `4d163fae1325d8c17827b1b143b18d94ada5f65c`，恢复修复、可信任免目标入口、本地 workerd、真实样本及暂停清单见 [1.0 验证报告](stage2-1.0-validation.md)。以下“当前”、revision 3 和“尚需”均指当时状态；后文 owner 目标发现和本地 Worker 解析已由新记录更新，生产绑定/OCR/付费模型仍未验证。

验收代码 SHA：`79dfdefa7ef1b547890b1bb9b0f0c7d70d78b314`，分支 `codex/stage2-contracts`，日期 2026-10-12。本文件为该代码树的后续文档提交；未改变运行代码、依赖或配置。Draft PR：[9](https://github.com/provestx/unnc-year1/pull/9)。可运行检查点 `40568b5e2723184b19d63a93727fc8267597ae6b` 的[格式 CI 38265550609](https://github.com/provestx/unnc-year1/actions/runs/38265550609) 已成功；此前 `a998ee66` 的六文件 Prettier 失败已经修复。

验收代码 SHA 的[格式 CI 38267038610](https://github.com/provestx/unnc-year1/actions/runs/38267038610) 也已成功。最终 lock 的离线 `npm ci --cache /tmp/unnc-stage2-npm-cache --offline --workspaces=false --include=dev --include=optional --no-audit --no-fund` 成功安装 792 包；没有依赖版本漂移。

## 复现配置与证据

工作目录 `90-System/workbench`；Node `v24.19.0`、npm `11.9.0`；package-lock SHA256 `6b6bcba0267bda2a7e3e38e9c2827d904a911fb3ec709e2f02670c2f573f9569`。只把现有 `fflate 0.7.4` 从传递依赖直接声明，没有改变解析器/其他依赖版本。SQLite 内存数据库 foreign_keys=ON；Miniflare `4.20260515.0`、compatibilityDate `2026-05-15`、D1 无持久化、loopback、outboundService 禁止外部请求。Playwright `1.64.0` 使用系统 `/usr/bin/chromium`（Chromium `151.0.7922.173`），`--no-sandbox`；配套浏览器下载域名返回 403，因此没有把配套 Chromium 版本当此次证据。

| 检查 | 命令与结果 | 证据范围 |
|---|---|---|
| 当前 Stage 2 Node | `node --test tests/stage2-*.mjs`，373/373，通过、0 skip | strict 契约/格式/模型安全、实际 A 权限/重置/审计/任务、B 生命周期/共享、隔离 SQLite/D1、18 项联合公共路由/队列/恢复测试。runner 包含 helper 文件容器，不把总数称为业务断言数 |
| 五组 Stage 2 浏览器 | `CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/stage2-*.mjs`，runner 10/10，通过、0 skip | 3 个 A 脚本容器（每个含多案例）、5 条 B 模拟接口 UI 流程、2 条真实 React workspace + 公共 handler + A/B + D1/SQLite 闭环。只后两条为实际联合后端 UI 证据 |
| 类型/格式 | `npx tsc --noEmit --incremental false`；`npm run format:check`；`git diff --check`，通过 | 当前代码与完整格式集合 |
| Lint | 全量 `npm run lint` 0 错误、5 warning；最终新增/受影响文件定向 eslint 0 错误/0 warning | 全量 warning 位于旧 courses/workbench views 和 worker default export，不隐去 warning |
| Worker 构建 | `CLOUDFLARE_DEPLOY=1 CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false npm run build`，通过 | 当前主入口/UI 可构建；动态注册的 parser 在真实 Worker 中的 CPU/内存和 worker 子模块仍需另外验收 |
| 旧账号/重置/任务/导航回归复用 | 在 `40568b5e2723184b19d63a93727fc8267597ae6b` 运行 `node --test tests/stage2-*.mjs tests/workbench-state.mjs tests/multiuser-accounts.mjs tests/password-reset*.mjs tests/task-details.mjs tests/site-tasks.mjs`，564/564、0 skip | 同 lock/config/runtime；其中 Stage 2 在最终 SHA 已重新跑 373 项。40568 后没有修改旧账号/重置/site-tasks/导航实现，不把有重复的测试总数相加 |

原生产 SHA `0253f5106e8957aedf013c3d57788352908371a2` 及其 586 Node/178 浏览器证据来自父任务交接，未用来证明本功能。当前完整生产回归浏览器 16 组未全跑，本阶段只跑上述 Stage 2 五组。

## 联合结论

实际同一 identity 实例与 A 原生任务计划进入 B 的同一个 D1.batch。忽略任务写入、收据更新、零行 CAS、审计写失败均失败关闭；版本、任务正文、链接、贡献、收据不会部分提交。不同用户同时确认相同字节只创建一个版本与首位有效贡献者；本人任务正文与任务投影隔离。相同 operation/hash 返回不可变回执；相同 operation 改内容返回 409。若 B 首次回执读取早于竞态胜者、A prepare 已见到胜者任务，则只读取并返回同一操作的成功回执，不再写入。

公共上传接入真实 PDF.js/有界 Office parser；PDF/page、PPTX/slide、DOCX/document 来源单位已验证，DOCX 不虚构分页。PNG/JPEG 结构通过不表示已 OCR；默认截图识别拒绝，未产生草稿/收据。模型草稿从 queued/running 到 complete/failed 可观察；未通过 schema/来源/安全验证的输出不显示不入库。

取消中止合作适配器，同 isolate 及时收到 AbortSignal；revision/attempt/op fence 阻止旧队列和晚返回覆盖新状态。丢失 parse/draft 投递由持久 outbox 重投；失效消息 ack，运行故障 retry 60 秒。费用账本在取消/过期恢复时保留原批准/预算预留，状态 unknown，不记零费、不重发；晚到且匹配的供应商结果只能幂等结算一次。验证使用合成账本数据，没有真实供应商调用。

无可靠独立源的净页保持 blocked。显式合成来源证明验证：可靠既有初始题优先、题集 hash/净页 hash/来源 excerpt 严格匹配；后来审核入表的既有题也可读取。未上传当前版本者不能读取净页/初始题，已上传者的原件仍各自私有；净页被篡改、失败页引用原件或 manifest 不一致时拒绝，没有原件 fallback。两条实际浏览器流程验证 CSRF、草稿编辑确认、本人任务重读、账号切换，以及预览按钮栏金色稳定贡献者和禁用未验证净页。

## 可转发交接与当前边界

- 共用入口：`lib/stage2-contracts.ts`（v1、revision 3）；`docs/stage2-contract-revision3.md`；三个 `cloud/migrations/stage2-drafts/0006..0008`。SQL 保持隔离、20 个新表，旧迁移与旧数据不改。只有唯一集成负责人写契约、迁移、公共入口和全局依赖。
- A 源 `b37d16ab7b14d4654eff69b8e484e0972f613ef7`；B 源 `1fb854cb2c8e62dc95e471b2c95f0a9746a09be3`。B 原云环境暂停后，用户已明确把 B 文件交给集成负责人，当前无第二个写入者。以后 A/账号模块与 B/资料模块任务均须独立分支，按父对话给出的最新精确 SHA 起步，迁移/入口只提设计输入。
- 启动：`node scripts/stage2-preview.mjs`，终端给 loopback 地址；页内下载合成 PDF、上传、编辑、确认，再切换合成账号。`STAGE2_PREVIEW_MODE=disabled` 检查模型关闭状态。所有 D1/对象均一次性合成，关闭进程即清理。
- 生产迁移/上线/main 合并、真实 owner/administrator 分配、provest/destiny 数据、凭据与付费调用均未执行。生产没有自动注册 runtime；无 flag/显式绑定时 v2 503。A 密码重置保护需要新表，不能单独裸部署到旧 schema。
- 仍需另阶段验证：真实 Worker parser CPU/内存、生产私有对象/队列绑定及故障恢复；真实扁平笔记净化的独立源/可行性；可靠 OCR 和人工审核题集映射；有限预算及付费 DeepSeek 测量。缺证明的能力继续拒绝，不称为已完成生产产品。
- owner 任免 API 和 A 管理 UI 已独立验证，但冻结契约没有安全的账号目录/目标身份发现接口，当前主页面没有任免入口；不能让用户输入猜测身份，后续须由集成负责人发布明确的身份解析接口或可信服务器目标目录。没有真实账号被授予权限。
