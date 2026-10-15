<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

后续当前开发整合见[账号/课件/私人学习联合报告](stage3-development-integration-validation.md)与[契约修订 5](stage2-contract-revision5.md)：PR #12/#13/#14 已合入开发分支，固定运行 SHA `0d186668ed8589a24e370c43e1114bd0a2aa1882`。本页保留原批次证据；以下原预算/资源建议不是当前授权状态，已批准金额与仍关闭的真实调用见[预算四门禁](stage2-budget-gates-validation.md)。

# 1.0 开发候选：验证、复现与暂停边界

最新运行时代码为 `1b28ea5a43ad9a1177f30b24239c778a1854350d`；跨午夜记账、所有旧模型入口默认拒绝、模拟隔离和未核验 CNY 价格关闭的分 SHA 证据见[预算门禁验证](stage2-budget-gates-validation.md)。原持久预算、回收 claim、对象长度及三层金额来源仍见[基础修补记录](stage2-offline-foundation-validation.md)。后续普通用户私人学习及已分配两路的边界见[集成交接](stage3-private-learning-handoff.md)。下文保留 4d/f9 先前候选证据和当时待批准状态；预算金额、账号登录/显示、上传告知、30 天回收站等原则以最新交接为准，不把旧建议当新批准。
首版记录：2026-10-12；最终补验记录：2026-10-13（北京时间）。当前运行代码归档 SHA 为 `4d163fae1325d8c17827b1b143b18d94ada5f65c`，分支 `codex/stage2-contracts`；最终定向补验在干净固定检出 `f9ee25ccf594e0628a94f10b0dfbe64231ecfd74` 完成，该提交与 4d163fae 的差异仅 11 份说明/证据文件。本报告及新增日志归档为后续仅文档提交。产品展示 **1.0**，package/lock 为 `1.0.0`，API 仍是 `unnc-stage2-v1`、revision 4。开发候选未发布，PR [#9](https://github.com/provestx/unnc-year1/pull/9) 保持 draft。线上验收基线仍为 `v0.5.13` / `0253f5106e8957aedf013c3d57788352908371a2`；main 文档基线是 `f8615ec98583776e36b5aaa560a0d6a5ab1d084d`。

本轮补齐了 P1 上传提交不明时的原件保护与清理 fence、P2 取消恢复后新草稿身份重建、可信 owner 的精确任免目标发现、1.0 构建/验收版本兼容及受限本地 workerd 解析。父对话回传的独立增量复核在精确 d06b5b1 上通过 P1 的 7 个 SQLite 场景与 P2 的 4 个客户端回归，未发现这两项范围内的新明确缺陷；核心修复 d06b5b1 到 4d163fae 未变，结论适用。复核者的 D1 启动未返回、已停止，不计独立 D1 通过，集成方 D1/浏览器证据仍保持来源标记。当前结果支持继续开发和隔离预览，未覆盖生产资源绑定、真实 OCR、独立净化、付费供应商或整站生产回归。

## 干净固定检出的最终增量验证

在独立 detached worktree `/workspace/unnc-year1-stage2-f9-verify` 固定检出 `f9ee25ccf594e0628a94f10b0dfbe64231ecfd74`。执行前后 `git status --porcelain` 均为空；相关运行模块、测试、fixtures 与 lock 的 SHA256 以及原始日志 hash 见 [最终增量证据清单](evidence/stage2-f9-final-checks.json)。工作目录均为该检出的 `90-System/workbench`。没有修改运行代码、删断言或 skip；没有重新跑全库或真实样本。

| 实际命令 | 结果 | 最终变更覆盖与原始日志 |
|---|---|---|
| `CLOUDFLARE_DEPLOY=1 CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false npm run build` | exit 0 | 最终 Worker/server/client/SSR 构建完成；[build 日志](evidence/stage2-f9-final-checks/build.txt) |
| `./node_modules/.bin/tsc --noEmit --incremental false` | exit 0 | 最终严格目标 schema、UI、parser 及恢复代码的类型检查；[types 日志](evidence/stage2-f9-final-checks/types.txt) 无诊断输出 |
| `node --test tests/stage2-intake-parsing.mjs tests/stage2-worker-parsing.mjs tests/stage2-admin-directory.mjs tests/stage2-review-recovery.mjs tests/stage2-intake-client.mjs` | 66 pass / 0 fail / 0 skip | Office 最后 metadata PI/namespace 与压缩标记，真实本地 workerd，SQLite/D1 精确目录与撤权，P1 丢提交响应/读回故障/清理 fence，P2 新身份和编辑保留；[定向 Node 日志](evidence/stage2-f9-final-checks/targeted-node.txt) |
| `CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/stage2-review-recovery.mjs` | 2 pass / 0 fail / 0 skip | 真实 React/公共 handler/A+B/D1：上传丢响应后原件保留、取消恢复、新 UUID 首次确认成功；合成 owner 精确查询和任免、普通账号无目录；[浏览器日志](evidence/stage2-f9-final-checks/recovery-owner-browser.txt) |
| `node --test /tmp/unnc-stage2-f9-target-response.mjs` | 1 父用例 + 8 反例，runner 9 pass / 0 fail / 0 skip | 真实 owner UI 拦截畸形响应：额外顶层/嵌套授权字段、错误版本、非法 UUID、owner 目标、空/缺 revision、legacy kind。清除之前可信目标、禁用任免、无任免 POST、合成 grants 未变；[原始脚本](evidence/stage2-f9-final-checks/target-response-check.mjs.txt)、[日志](evidence/stage2-f9-final-checks/strict-target-response-browser.txt) |

额外严格响应检查是临时脚本，不修改固定检出；原文含本次 worktree 的绝对路径。复现时将存档复制为 `.mjs`，仅把这两处固定检出路径改为自己的同 SHA 应用路径再运行。它通过真实 React/本地 D1 fixture，但响应反例由测试拦截，不冒称来自生产或独立审查者。

本轮依赖复用现有 node_modules（symlink），没有声称新做 npm ci。当前 lock hash 为 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`；实装 workerd `1.20260515.1`、PDF.js `6.4.299`、fflate `0.7.4`、TypeScript `5.9.3`、Vinext `1.0.0-beta.5`、Vite `8.0.13`，其余环境同下文配置。

构建仍提示代理环境存在（未打印代理值）、部分 chunk 大于 500 kB、plugin timings 和动态 route 静态分类未知；没有构建错误，不把这些提示写成已消除。build 日志存档仅去除行尾空白与末尾空行以通过 Git 空白检查，清单同时保留原始和归档 hash，其他日志原样保存。命令只生成本地 dist，未调用发布流程或生产库。此轮闭合了此前最后修改后缺少干净固定检出构建/类型/目标响应/解析/恢复 UI 证据的问题，未覆盖下文 OCR、真实净化、付费模型、生产绑定与云端资源限制，也未把历史 373/564 组改记为重新执行。

## 按执行代码树划分的历史证据

以下表格保留最终固定检出补验之前的记录：增量检查当时在 HEAD 为 `d06b5b185a69af35d9ee36bf195e1d0dafaac5c6` 的开发工作树中执行，相关源码随后保存为 `4d163fae1325d8c17827b1b143b18d94ada5f65c`。当时没有干净最终代码的完整功能集合复验，也没有逐文件源码指纹清单。保留执行基线、开发中修改和最终归档 SHA 的区别；上节最终定向补验另有干净检出及指纹记录。各组合互有重叠，不相加为测试总数。

| 组别与实际结果 | 执行 SHA / 源码范围 | 命令或证据 |
|---|---|---|
| 历史 Stage 2 Node：373 pass，0 skip | `79dfdefa7ef1b547890b1bb9b0f0c7d70d78b314`；不包含后续 P1/P2、目录和 workerd 修订 | `node --test tests/stage2-*.mjs`；[原联合记录](stage2-joint-validation.md) |
| 历史五组浏览器：runner 10 pass，0 skip | 同一 `79dfdefa…`；3 个 A 脚本容器、5 个 B 模拟 UI 案例、2 个实际 A+B 后端 UI 案例 | `CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/stage2-*.mjs`；不把容器数称为业务断言数 |
| 历史账号/重置/任务/导航组合：564 pass，0 skip | `40568b5e2723184b19d63a93727fc8267597ae6b`；只复用后续未修改的旧模块证据 | `node --test tests/stage2-*.mjs tests/workbench-state.mjs tests/multiuser-accounts.mjs tests/password-reset*.mjs tests/task-details.mjs tests/site-tasks.mjs` |
| P1/P2 定向 Node 组合：60 pass，0 skip | d06b5b1 开发工作树；service/repository/client 核心修复在 d06b5b1 与 4d163fae 间相同；恢复测试最后仅移除未使用变量 | `node --test tests/stage2-review-recovery.mjs tests/stage2-intake-client.mjs tests/stage2-intake-lifecycle.mjs` |
| 外部 P1/P2 增量复核：P1 SQLite 7 场景、P2 客户端 4 回归通过 | 父对话回传独立复核者在精确 `d06b5b185a69af35d9ee36bf195e1d0dafaac5c6` 的结果；核心修复到 4d163fae 未变 | 两项范围内未发现新明确缺陷；其 D1 启动未返回已停止，不计独立 D1 通过，也不把本表 130/9 项作为复核者重新执行的结果 |
| 受影响联合 Node 组合：130 pass，0 skip | d06b5b1 开发工作树；早于最后 Office metadata PI/namespace 和目录响应严格校验修订。未宣称全部 130 项重新跑过最终源码 | `node --test tests/stage2-review-recovery.mjs tests/stage2-intake-client.mjs tests/stage2-intake-lifecycle.mjs tests/stage2-intake-parsing.mjs tests/stage2-worker-parsing.mjs tests/stage2-admin-directory.mjs tests/stage2-router.mjs tests/stage2-contracts.mjs tests/stage2-joint-runtime.mjs` |
| 最后解析组合：29 pass，0 skip | d06b5b1 开发工作树，最后解析源码归档 4d163fae；覆盖最终 Office metadata 规则 | `node --test tests/stage2-worker-parsing.mjs tests/stage2-intake-parsing.mjs`；含 5 项真实本地 workerd 案例 |
| 最后浏览器组合：9 pass，0 skip | d06b5b1 开发工作树，相关最后 UI/恢复/目录源码归档 4d163fae；5 个模拟 UI + 2 个联合后端 + 2 个恢复/owner 后端案例 | `CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/stage2-review-recovery.mjs tests/browser/stage2-joint-preview.mjs tests/browser/stage2-intake-ui.mjs` |
| 1.0 版本门禁组合：146 pass，0 skip | d06b5b1 开发工作树，相关版本代码归档 4d163fae；网络使用 fake fetch | `node --test tests/audit-docs.mjs tests/public-release-verification.mjs tests/production-entry-verification.mjs tests/production-release-state.mjs tests/production-runtime.mjs tests/stage2-contracts.mjs`；未访问生产 |
| 增量类型、格式、受影响 lint | d06b5b1 开发工作树；TypeScript、完整格式、定向新文件 lint 通过。全量 lint 当时 0 errors / 6 warnings，最后移除恢复测试的一条未使用变量 warning；未重新宣称全量 5 warnings 检查已执行 | `npx tsc --noEmit --incremental false`、`npm run format:check`、定向 ESLint；日志保留在执行环境 `/tmp/unnc-stage2-followup-*.log` |
| 增量 Worker 构建通过 | d06b5b1 开发工作树，早于最后 Office PI/目录响应/UI 文案修改；是开发构建证据 | `CLOUDFLARE_DEPLOY=1 CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false WRANGLER_WRITE_LOGS=false npm run build`；未称为干净 4d163fae 的最终完整构建 |
| 4d163fae 格式 CI 成功 | 精确 `4d163fae1325d8c17827b1b143b18d94ada5f65c`，干净 GitHub checkout | [Workbench formatting / 38272668057](https://github.com/provestx/unnc-year1/actions/runs/38272668057)；只证明该 workflow 的格式范围 |

首版 f9ee25c 文档检查的受影响 Prettier、发布说明一致性及 `git diff --check` 均通过；`node --test tests/audit-docs.mjs` 为 3 pass / 0 skip。此次仅报告/日志收尾复用未改变的 README/版本证据，只检查新说明格式、链接和归档 hash，不重复该组或完整代码集合。生产旧 586 Node / 178 浏览器记录来自原交接，没有用于证明 1.0 功能。

工作目录为 `90-System/workbench`；Node `v24.19.0`、npm `11.9.0`。隔离 Miniflare `4.20260515.0`、compatibilityDate `2026-05-15`；D1 无持久化、SQLite foreign_keys=ON、仅 loopback、外呼禁用。Playwright `1.64.0` 使用系统 `/usr/bin/chromium`（`151.0.7922.173`），测试启动带 `--no-sandbox`；没有使用下载失败的配套 Chromium。

当前 package-lock SHA256 是 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。79dfdefa 的 lock SHA256 为 `6b6bcba0267bda2a7e3e38e9c2827d904a911fb3ec709e2f02670c2f573f9569`，离线 npm ci 当时成功安装 792 包。两份 lock 中除根应用版本外，各依赖的 version/resolved/integrity 条目相同；1.0 改动没有升级依赖。当前 lock 未另做一次干净安装，不把旧安装结果改写为新 lock 的执行记录。`fflate 0.7.4` 的直接声明已在 79dfdefa 存在。

## 真实解析与安全拒绝

只读样本原始元数据见 [JSON 归档](evidence/stage2-worker-real-samples-1.0.json)。其 `codeSha=d06b5b1…` 与 `dirtyWorkingTree=true` 原样保留；`archivedCodeSha=4d163fae…` 仅标识源码保存位置。脚本逐文件读前、读后校验 hash，没有修改样本，也没有返回抽取正文、图片或外部关系 URL。

| 真实文件（仓库相对路径） | 本地 workerd 结果 | 来源单位 / 文本量 | 证据限度 |
|---|---|---|---|
| `10-Semester-1/CALC/Week03/week03-lecture-01-functions.pdf` | 200 | 46 page / 13208 chars | 真实 PDF.js 解析；cleanliness=unverified |
| `10-Semester-1/ECON/Week03/week03-lecture-01-topic1-intro.pdf` | 200 | 22 page / 6906 chars | 真实 PDF.js 解析；未测新的 annotation 数量，未证明扁平笔记净化 |
| `10-Semester-1/RWAC/Week03/week03-other-01-lesson1-email-genre.pptx` | 200 | 13 slide / 1923 chars | 真实有界 ZIP/XML 解析；不证明图片、公式、排版保真或净化 |
| `10-Semester-1/RWAC/Week03/week03-lecture-01-lesson1-1-introduction-to-rwac.pptx` | 422 / UNSAFE_OUTPUT，非重试 | 无正文输出 | 只读 ZIP 元数据核查有 1 个 external relationship；安全策略拒绝，不自动改写或移除它 |
| `20-Admin/ITSTP/course-guide-itstp-autumn-2026.docx` | 422 / UNSAFE_OUTPUT，非重试 | 无正文输出 | 只读 ZIP 元数据核查有 1 个 `.bin`、3 个 external relationships、1 个 active field；没有成功的真实 DOCX 样本 |

DOCX 的成功证据是使用真实 parser 的合成文档，来源为一个 document 单元，不虚构分页。PNG/JPEG 有结构、尺寸与安全拒绝测试，截图 OCR 只有禁用/合成端口证据；没有真实 OCR 服务、识别准确率或独立图像净化证据。Office 门禁拒绝不等于认定源文件恶意，也不等于成功解析。

受限 harness 真正打包现有 PDF.js `WorkerMessageHandler` 并在本地 workerd 执行；没有用伪造抽取结果替代 parser。Office 标准 DEFLATE 压缩标记和未用于正文抽取的 customXml 元数据处理指令已修正；加密、保留标记、正文 namespace shadowing、stylesheet PI、外部关系及主动字段仍拒绝。29 项最终组合覆盖这些接受与拒绝边界。

Linux harness 使用 `/usr/bin/prlimit` 的累计进程 CPU 30 秒上限、V8 old-space 128 MiB、RSS 256 MiB / 10 ms watchdog 和 60 秒总体期限，所有外呼禁用。真实样本汇总 CPU 为 1550 ms，峰值 RSS 为 198623232 bytes（约 189.42 MiB），`resourceFailure=null`；逐文件耗时和 hash 留在 JSON。CPU 是 `/proc` 测量的本地进程值，不能当作云端单请求计费 CPU；V8 old-space 上限也不等于 Cloudflare 的整个 isolate 内存上限。RSS 超限终止及新 worker 独立恢复已注入测试；CPU 耗尽未注入。缺少云端计划、绑定、请求 CPU 和内存的生产验收。

## 恢复、权限与私人回退

P1 的真实 SQLite/D1 故障注入覆盖提交后 batch 抛错、读回也失败和清理后迟到提交。实现先核对持久 operation；提交不明时保留原件；只有 pending、未关联且无 intake/original/receipt 引用的 artifact 可被原子 claim 清理，迟到 create 被事务断言拒绝。幂等恢复会补投 parse outbox。D1 故障使用真实方法的转发包装，并断言丢响应注入实际发生。

P2 的客户端与真实 D1 浏览器流程覆盖取消、恢复、新 UUID 草稿及第一次确认成功。旧编辑放入独立只读 `retainedEdits`；新任务身份、来源 baseline、选择和 revision 重建。网络结果不明时保留原 confirmation operation/hash；409 之后显式重新核对，只有相同任务身份、证据和 attempt 才可继续用旧编辑。

修订 4 新增 `GET /api/local/v2/admins/target?username=<完整用户名>`：只接受可信平台 owner 的精确 NOCASE 查询，返回实际 UUID、保留大小写用户名及当前 grantRevision，禁止前缀目录、旧 admin、普通管理员和普通账号。注册仍为原 5–15 ASCII 约束，查询 1–32 仅兼容既有账号。主页面现在有可信目标查询和显式任免核对入口，任免不需要用户猜 UUID。浏览器只对合成账号做过任免；没有真实账号被授权。

同一可信身份及 A 原生任务 gate 进入 B 同一 D1.batch。收据、课件版本、本人任务、链接和唯一贡献者原子提交；未上传确切版本、无可靠来源、净页 hash/manifest 不符均拒绝共享。默认净页 blocked、初始题 unavailable；有可靠源时优先读取既有初始题。实际共享成功证据使用显式合成证明，未接真实扁平笔记净化器。

已确认本人原件入口需要登录与 owner 校验，界面展示 originalId 和服务端 hash；不能共享失败净页的原件。安全拒绝的 Office 只保留本地私人源文件及 path/hash/失败码，未签发上传资格或形成正式入库。后续可人工审核另存静态副本再测试，不自动移除主动内容，不保证原件已经净化。管理员网站正文读取必须通过带 purpose 的专用审计，不借本人下载绕过。

## 本机合成预览与所需文件

在用户本机已有的仓库开发分支及依赖中，从应用目录启动：

```sh
cd 90-System/workbench
node scripts/stage2-preview.mjs
```

终端打印 `http://127.0.0.1:<动态端口>`；只在启动它的机器打开。云端容器的这个地址不能直接给 Mac 访问。本机预览不依赖外部模型、生产 D1 或本地 Notion 配置；默认使用合成分类来源，可下载页内合成 PDF，依次上传、编辑、确认、重读本人任务并切换 Alice/Bob。缺净化证明时共享按钮仍禁用。按 Ctrl-C 清理一次性 D1/对象/打包文件；重启不是持久化恢复验收。

```sh
STAGE2_PREVIEW_MODE=disabled node scripts/stage2-preview.mjs
STAGE2_PREVIEW_OWNER=true node scripts/stage2-preview.mjs
```

第一条验证模型关闭提示；第二条额外创建合成 owner，精确查询合成用户名、核对 UUID/revision 并演示任免。两个开关均不配置真实凭据、不授予真实权限。不要用旧本机工作台启动入口替代这个一次性预览。

预览需完整 `app/`、`cloud/`、`lib/`、`build/version-plugin.mjs`、`scripts/stage2-preview.mjs`、`tests/fixtures/stage2-runtime-fixture.mjs` 及其引用 fixtures、旧 schema/0001–0005 和 `cloud/migrations/stage2-drafts/0006–0008`、现有 package/lock/node_modules；保留整个应用目录即可。Node 要满足 package 引擎 `>=22.13.0`，上述实测为 24.19.0；本机已安装依赖可直接用，无需重复安装。自动浏览器验证另需 Chromium；人工预览不需要 Playwright 浏览器安装。`stage2-worker-verify.mjs` 的 `/usr/bin/prlimit`、`/proc` harness 是 Linux 验证入口，不能宣称已在 Mac 执行。

## 最小后续资源与费用审批清单

以下为暂停条件及建议首轮范围，不是已批准预算，不创建服务。凭据只能由用户在安全配置中提供，不放在文档、聊天、Git 或日志。

| 后续事项 | 已有代码 / 建议最小验证范围 | 还需要明确批准或证明 |
|---|---|---|
| 真实 DeepSeek 文本分类 | 已有 `/chat/completions` adapter、`deepseek-flash`、thinking disabled、JSON object、无 stream。建议首轮仅 1 次合成文本请求、无自动重试、输出至多 1024 tokens、15 秒；这是待批准的收窄方案 | 指定已有账户和精确数据范围、单次及累计金额上限/调用次数、服务端密钥配置、有限 approvalGuard 与账本结算/unknown 复核；当前无预算批准，无实付价格、延迟或 usage 测量 |
| 真实截图 OCR | 当前 ScreenshotAdapter 只禁用/合成；可评估同一已有 DeepSeek 服务，无需先开新供应商。建议首轮 1 张合成 PNG/JPEG、至多 1 MiB、1 次请求、1024 输出 tokens、15 秒、无自动重试 | 先实现和审查可信 OCR 来源适配，再明确图像/隐私范围、准确率验收、调用次数及金额上限。内联图像 helper 的 8 张/8 MiB 技术上限不构成 OCR 开通 |
| 独立净化与初始题源 | 原件私有和 blocked 回退已经实现；先选一个经用户核对的独立干净来源及映射，以本地验证逐页证明/题集 hash | 可分离扁平笔记的真实可行性、输出有效性及人工审核；若需付费 OCR/模型或新增依赖/服务，另提供具体方案获准，不能拿零 annotations 作净化证明 |
| 生产 Worker / D1 | 可优先复用已有 `unncstudy-workbench` / `unncstudy-personal`；0006–0008 为未注册的 20 表草案 | 精确迁移 SHA/hash、旧表备份/回滚与数据保留检查、生产绑定/资源 CPU 限制及费用上限、迁移和部署的明确批准；真实 owner/映射 bootstrap 或任免还须独立批准 |
| 私有原件/净副本对象存储 | 可先评估复用已有私有 bucket；当前上限 20 MiB/文件、每人 5 个活跃 intake、每日 100 MiB，临时 7 天，正式原件不被临时回收删除 | 指定现有 bucket 是否适用或是否批准新建、绑定名/区域/私有策略、总量/出网/留存上限与费用；没有配置生产对象绑定 |
| parse/draft 队列 | 消息只传引用，已有 outbox/reconcile/fence；建议首轮并发 1、明确 CPU/重试上限、unknown 费用请求不自动重发 | 指定现有队列复用或新建批准、绑定/区域、调用/重试/死信/费用上限及故障恢复验收；没有开通生产队列 |

当前 adapter 技术上限为请求/响应各 256000 bytes、来源文本 60000 chars、输出 8192 tokens；service 工作期限最多 120 秒，provider 默认 150 秒且接受取消。首轮方案应显式收窄期限，不能把技术上限当费用批准。官方请求格式依据 [Chat completion](https://api-docs.deepseek.com/api/create-chat-completion/) 与 [JSON mode](https://api-docs.deepseek.com/guides/json_mode/)；文档匹配及 fake fetch 测试不证明真实供应商运行。

当前本地工作没有新增依赖需求，沿用已锁定的 PDF.js、fflate、Miniflare/workerd 和 Playwright。生产装配根仍拒绝 `approved_live`；缺 flag/显式 factory 时 v2 返回 503，没有自动从环境发现密钥或启用 mock。真实 OCR/模型/生产资源相关工作暂停于以上边界，其余本地证据已归档。未执行生产迁移、部署、main 合并、真实账号/权限/凭据操作或付费调用。

## 剩余工作：可继续开发与用户决定

无需凭据、费用或真实权限即可继续的具体开发包括：有限费用 approvalGuard/预算预约与 unknown 复核的配置化实现及合成账本测试；现有私有 object/queue 适配的本地故障、回收、出网拒绝和死信恢复；截图 OCR 端口与来源证明的合成输入输出校验；干净页/初始题证据链的离线 proof harness，以及合成资料下的 UI/无障碍改进。这些可以独立开发分支推进，仍保持模型禁用、原件私有、失败页 blocked，不需要先配置真实服务。

确实需要用户决定的事项是：真实 DeepSeek/OCR 的数据范围和调用/金额上限、已有账户与安全凭据配置；可用的独立干净源及实际净化/题源验收依据；生产 object/queue 的复用或新增、区域/绑定/留存/总量/费用选择；迁移和发布精确提交的批准，以及真实平台 owner/旧主人映射的证据和授权。技术实现不能替用户指定预算、认定文件已净化或授予真实角色。此轮只补齐候选验证证据，不开启这些依赖项。

## 共享迁移与后续职责

接口以 [修订 4](stage2-contract-revision4.md)、[共享契约/可写清单](stage2-contracts.md) 和当前源码为准。A 源 `b37d16ab7b14d4654eff69b8e484e0972f613ef7`、B 源 `1fb854cb2c8e62dc95e471b2c95f0a9746a09be3` 已合入开发分支；B 后续所有权已转给唯一集成负责人，新任务由父对话重新分配独立分支。共享契约、迁移、入口和全局依赖仅由集成负责人写入。

| 隔离 SQL 草案 | SHA256（4d163fae 代码树） |
|---|---|
| `0006-stage2-identity-audit.sql` | `9f54fa30684ac85c875339d17feed579d5fa4f47c87218c71d9b2010c41e8a1e` |
| `0007-stage2-materials.sql` | `f084c22380cc708ea61d71937c6acf114bb7d6829705e810f2353248dadefec5` |
| `0008-stage2-intake-sharing.sql` | `a264a29cf15d22dd3c85713e627a1d8d215951a1702a3a10c3505ab4d260f58c` |

草案已在隔离 SQLite/D1 测试，未注册生产迁移器，旧 schema/0001–0005 不改。20 个新表采用 DTO JSON 权威数据及匹配索引身份 CHECK，不能把早期 19 表 scaffold 或未交付时的端口模拟记录当当前设计。A 的密码重置保护依赖新增授权表，不能向旧生产 schema 单独裸部署。网站不增加 Notion 模块；本地 Notion 规则与个人作答评分权限保持现有边界。
