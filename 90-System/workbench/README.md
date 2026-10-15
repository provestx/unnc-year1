<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# UNNC 学习工作台 · 1.0 开发候选

<!-- workbench-status: {"published":"v0.5.13","candidate":"1.0","notion":"disabled"} -->

云端入口是 `https://unncstudy.online`，电脑离线时仍可阅读和练习。桌面与手机使用同一网站。v0.5.13 让网站任务独立保存，并改进发布验收；本地到 Notion 的既有流程继续保留。

当前大更新候选为 **1.0**（package `1.0.0`），尚未发布。契约、隔离运行、按 SHA 区分的验证及后续审批边界见 [1.0 开发验证记录](docs/stage2-1.0-validation.md)。在本目录运行 `node scripts/stage2-preview.mjs` 可启动一次性合成预览；终端中的 loopback 地址只可在运行机器访问，不是可转发给用户的线上链接。`STAGE2_PREVIEW_OWNER=true` 额外启用合成平台 owner 演示；没有真实账号权限变更。

| 环境或功能 | 当前状态 |
|---|---|
| 正式网站 | v0.5.13 / `0253f5106e8957aedf013c3d57788352908371a2`，2026-10-12 19:10（北京时间）验收；[完整 CI](https://github.com/provestx/unnc-year1/actions/runs/38239091934)／[部署验收](https://github.com/provestx/unnc-year1/actions/runs/38239091934/job/114782409047)成功；生产资料保留，网站 Notion 任务连接未启用 |
| 1.0 开发候选 | 开发分支隔离预览，package 1.0.0；真实模型 disabled，迁移/生产绑定未执行，正式线上版本保留 |
| v0.5.2 | 普通账号同时登录改为排队（每实例最多同时 3 个密码计算），新密码参数每次约 16 MB，旧参数登录时自动升级；登录页遇到人数较多自动重试，见 CHANGELOG |
| v0.5.3 | 管理员核实身份后给普通账号本人签发一次性改密链接，另有隐蔽输入的本机工具；原子撤销旧会话，保护指定账号，发布核对完整提交号 |
| v0.5.4 | 重置列表易读性检查已通过，发布在数据库保护检查处停止；改动合入 v0.5.5 |
| v0.5.5 | 重置列表只显示用户名，编号可展开；admin 账号区新增入口，手机布局修正，发布检查遇到数量减少时指出相关表名 |
| v0.5.6 | 放宽按 IP 的次数限制，方便同一校园网或手机网络下的同学注册登录；按用户名的限制不变，见 CHANGELOG |
| v0.5.7 | 他人输错密码不再锁住正确密码（admin 先校验，普通账号按用户名＋IP 计数并设全网上限）；核心错误一律计入实质性错误 |
| v0.5.8 | `destinyrr` 加入受保护账号；受保护名单收拢为一份，服务端、管理员页面和本机工具共用 |
| v0.5.9 | 代码整理（日期计算、路由清单、热更新代码各合并为一份，删除死代码和重复建表文件），功能不变；版本号以 CHANGELOG 为准 |
| v0.5.10 | 离开确认按当前模块保护，取消返回／前进恢复历史位置；完整练习读取最多 15 秒，失败保留回答、恢复编辑并可重新读取 |
| 云端 AI 批改 | 已有 admin 持久化批改；preview 不限次批改仅返回本页，不保存、不入账 |
| 网站任务保存（v0.5.13） | 网站数据库确认新增、编辑、完成和重开；网页不再拉取或续跑 Notion 操作 |
| 本机开发 | 只监听 `127.0.0.1`；本机 SQLite 与云端 D1 分开，启动本机服务不会同步两边草稿 |

## 本机打开

双击本目录的 `启动工作台.command`。启动后约需数秒，浏览器会打开 http://127.0.0.1:5173/ 。已经运行时直接打开现有页面，不重复启动。

关闭浏览器不会关闭服务。双击 `停止工作台.command` 可以停止通过启动入口开启的服务；再次双击启动入口即可恢复。

## 已有功能

- **今天**：七天内必须与按需事项、逾期事项、到期回忆题和课程入口。
- **课程与资料**：读取已登记课程和实际文件，按文件名关键词、教学周和现有资料类型联合筛选；阅读 Markdown、PDF、图片。PDF 可输入页码跳转，其他格式下载后打开。
- **回忆练习**：包含掌握检测、精细追问和练习记录三个子入口，每轮最多 6 道原题。掌握检测一次一道、结束后统一批改；精细追问每次回答后立即显示当前要点，答对后再进入下一问，可反复补答、保存草稿或提前结束。admin 每次原答、补答和反馈均保存在云端，可在历史详情和导出中回看；引导补练不改变独立掌握度、连续正确次数或复习日期。preview 仅保留本页状态，刷新清空。
- **练习记录**：按课程、资料周、模式、状态和北京时间保存日期筛选，搜索题号、题干或已有知识点；每页 12 轮覆盖全部历史。点开查看原始回答与批改，切换“按题目回看”追踪历次作答；课程页也可进入对应记录。历史仅向个人账号开放，preview 不读取。
- **同步与状态**：显示网站任务读取与保存状态，以及已有课后反馈记录。

admin 输入停顿 900ms 后自动保存草稿，界面显示未保存、保存中、已保存或失败；失败可重试，保存期间可以继续输入。自动保存与手动保存串行，同一轮使用固定 ID，请求查重可处理服务器已保存但响应丢失的重试；其他页面的版本冲突会保留本页输入并提示重新打开，不覆盖新版。预览账号的草稿和勾选仍只在页面内存。离开当前模块时检查该模块的未保存内容与写入操作；隐藏练习草稿仍保护刷新和退出。后台批改和只读加载不会单独触发离开确认；确认丢弃后仍可能失去未保存内容。完整练习的响应与正文读取最多 15 秒，失败保留原回答并恢复编辑、保存和生成，可点击“重新读取练习”重试。

页面、练习模式、课程、资料周、类型、文件名搜索、选中文件及 PDF 页码写入 URL，支持刷新恢复、前进后退和复制地址定位。v0.4.0 补充任务模式、月份、完成筛选，以及历史搜索、日期、回收站、分页与详情定位；列表页码与 PDF `page` 分开。详情 URL 只含定位所需的无内容 ID，服务端仍校验 admin 身份；回答、原始作答、报告、身份与密钥不写入 URL。未保存的任务和练习输入有离开保护，归档成功会清除对应编辑器状态。

## 数据放在哪里

工作台位于学习目录仓库的 `90-System/workbench/`，正式学习资料就是上两级的 Git 课程目录（可用环境变量 `STUDY_ROOT` 指定本机其他位置），工作台按需读取。本机练习保存在 `.sites-runtime/personal/practice.sqlite`，云端 admin 草稿和批改保存在 D1 `cloud_sessions`、`cloud_reviews`；备份各自数据库，练习数据库不提交 Git。Notion 任务快照在 `data/notion-snapshot.json`，随仓库提交作为连接未启用时的旧缓存。兼容快照格式：`{"readAt":"ISO 时间","source":"来源","complete":true,"tasks":[{"url":"Notion 页面链接","title":"作业名称","completed":"__YES__ 或 __NO__","due":"YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ssZ（UTC）","requirement":"必须／按需／null","type":"作业／考试／活动／事务"}]}`。旧快照缺课程 relation、开始日期、正文和编辑版本，不能据其猜课程或覆盖新 D1 状态。

网站的网页任务新增、编辑、完成和重新打开，以网站数据库提交并回读的保存结果为准，不等待 Notion。任务使用网站课程 ID；已有来源链接、正文、原快照和旧队列保留。旧未确认新增显示为草稿，旧完成勾选不会自动认定完成。网站保存使用既有 D1 `workbench_snapshot` 的独立 `site-tasks:legacy:admin` 状态行和 `site-task-op:legacy:admin:<UUID>` 回执行，不覆盖 `personal` 原快照、不需要结构迁移。状态与回执同批原子提交；重复请求查重，版本冲突拒绝覆盖，响应丢失时以同一操作 ID 重试。

服务端仍只允许认证 admin 持久写入。普通 user 禁写，preview 操作只留本页。网页刷新只读取当前网站状态；网站旧 Notion 拉取/同步/勾选接口已退役，网站定时处理不访问 Notion。本地到 Notion 的流程、课程和练习数据保持原有边界。

练习使用稳定题目 ID。网页批改根据来源 revision 生成下次题干，程序计算掌握度与复习日期；正式入账由学习助手复核。发布快照按其实际覆盖的入账记录判断状态，构建时间不能代替入账完成时间。

## 开发和后续上线

界面使用 React、Vinext 和现有组件，读取学习目录的接口在 `build/local-workbench.mjs`，前端在 `app/`。本机地址只监听 `127.0.0.1`。本版通过开发服务运行，适合个人试用和迭代。

本机已有 Node.js 与依赖。启动入口优先使用 Codex 提供的 Node.js；也兼容 PATH 中的 Node.js 24 或以上。依赖安装与代码检查使用 `npm`；本机 npm 包装入口位于 `.sites-runtime/bin/`。

```sh
npm run dev
npm exec tsc -- --noEmit
npm run build
npm run lint
node --test tests/*.mjs
```

五项改进的纯状态测试为 `npm run test:workbench`。浏览器回归先执行 `CLOUDFLARE_DEPLOY=1 npm run build`，再执行 `npm run test:browser`；需要可用的 Playwright 和 Chromium，可用 `PLAYWRIGHT_MODULE` 指定已安装的 Playwright 模块，`CHROMIUM_EXECUTABLE` 指定测试浏览器路径。脚本只在系统临时目录创建合成资料、独立本地 Worker 和 D1，使用合成账号，不连接正式 D1、Notion、模型或同步任务，结束后清理。`TEST_PORT` 可改变默认端口 5194，`BROWSER_EVIDENCE_DIR` 可保存两张验收截图到指定目录。

`build` 校验和打包前端；本机文件及 SQLite 接口只在本机开发服务中启用。个人云端版本使用下方独立构建入口。邀请同学前，需要独立账号、每人数据隔离，并把 Notion 适配与学习业务分开。

连接配置须在既有授权范围内由用户安全录入；把现有令牌配置到新环境或扩大持续访问前先确认，令牌不经聊天、不提交 Git。本机开发环境与 Cloudflare Secret 分开；正式连接、安全配置与验收步骤见[实施记录](../notes/workbench-task-course-sync-2026-10-10.md)。使用既有任务库和课程 relation，不无故更改数据库结构。


## 独立云端版本

域名：`https://unncstudy.online`。已接入 Cloudflare 免费 DNS，Spaceship 名称服务器为 `deborah.ns.cloudflare.com` 与 `leo.ns.cloudflare.com`；Cloudflare 已激活域名并完成工作台绑定。

云端入口在 `cloud/worker.ts`，资料由受登录保护的 Cloudflare 静态资源存储提供，D1 保存网站任务、练习草稿、批改和可恢复归档元数据，旧任务缓存与队列保留。所有资源先经过 Worker 登录校验；未配置登录密钥时关闭访问。云端不依赖电脑在线；本地资料不再随 Git 推送自动导入网站。网站任务兼容读取既有记录后独立保存。

2026-10-08 用户已批准官方 Wrangler 工具授权、57 份课程资料（35.5 MB）及任务／回忆题状态上传到自己的 Cloudflare 账户。D1 数据库为 `unncstudy-personal`；发布 Worker 为 `unncstudy-workbench`，仅绑定个人域名，预览域名关闭。个人密码保存在 `.sites-runtime/cloud/access-password.txt`（仅当前 macOS 用户可读），云端仅保存密码摘要和会话签名密钥。

构建云端版本使用 `CLOUDFLARE_DEPLOY=1 npm run build`。本地资料打包与完整导入已停用。经授权的正式代码发布走 `.github/workflows/publish-site.yml` 人工入口：验证后取得共享 D1 writer lease，核对生产活动版本、绑定及快照摘要。使用 `--code-only --retain-production-assets --yes` 保留生产 ASSETS，新前端公共资源作为 Worker 模块打包，显式保持所有请求先经过 Worker 鉴权；不上传资料 manifest、不生成资料包、不写快照或执行种子导入。先上传不接流量的候选版本，绑定与快照核验一致且远端 main 是精确获准提交后才切流，回读版本及保留摘要，最后释放本人租约。缺少可靠生产基线或核验不一致时停止。旧缓存模式 `--code-only --yes` 仍要求完整既有 `fileAssets` 和 `previewAssets` 缓存。手动获准运行发布脚本时也须传入已取得的 `UNNC_LEASE_OWNER`。

提交前可运行 `npm run test:release-preflight`：先核对 CHANGELOG 与 README 的已发布／候选标记，再运行发布脚本与资料保护的定向测试。CI 将文档检查放在依赖安装之前、发布脚本检查放在完整回归之前；完整 Node、类型、格式、构建与浏览器门禁保留。发布后只读验收对各端点的公开版本和完整 SHA 使用同一个 30 秒上限，只重试明确的版本差异或临时网络错误；注册门槛、Cookie、权限和隐私检查失败立即停止，重试不会再次部署。

`npm run publish-cloud` 不带参数只列出本地差异；旧 `-- --yes` 命令拒绝执行。经授权使用 `-- --code-only --yes` 只发布代码，沿用已有资料与快照。页面顶部显示“资料更新于”，超过 24 小时标黄。发布授权范围见学习目录 `AGENTS.md`。

云端批改：网页结束一轮回忆练习后，Worker 按学习目录 `AGENTS.md` 的批改规则逐题调用模型（默认 DeepSeek `deepseek-v4-pro`，OpenAI 兼容接口；密钥为 Cloudflare Secret `GRADER_API_KEY`，可选 `GRADER_BASE_URL`、`GRADER_MODEL`、`GRADER_REASONING`），依据来源周 `revision.md` 给出判定、缺漏、正确要点和下次题干；题目掌握度与下次复习日期由代码按规则计算，结果存入 D1 `cloud_reviews` 并立即叠加到网站。学习助手用 `npm run pull-reviews` 取回已批改未入账的轮次写入学习目录和 Notion，完成后 `npm run pull-reviews -- --mark-imported <ID>`。没有构建产物（如云端新克隆）时，`pull-reviews` 用 `data/cloud-settings.json` 生成只含 D1 绑定的临时配置，需要先 `npm ci` 和环境变量 `CLOUDFLARE_API_TOKEN`（云端建议用仅限 D1 编辑权限的令牌）。复核需要更正时，用 `npm run pull-reviews -- --apply <更正.json>` 写回网页报告，原判保存在 `cloudOriginal`，报告显示更正说明。未配置密钥时批改接口返回“尚未配置”，其余功能不受影响。

预览账号（S-030）：用户名 `preview`，密码摘要只存 Cloudflare Secret `PREVIEW_PASSWORD_HASH`（未配置时 preview 无法登录）。服务端按签名会话识别 admin／preview：非 admin 的持久写入请求在读取请求体前 403，仅开放 `POST /api/local/preview/grade` 和 `POST /api/local/preview/drill-answer` 两个本页批改入口（2026-10-10 用户开放，不限次数），只返回结果，不写 D1、不入账。`/api/local/data` 给 preview 返回 admin 当前的掌握度、复习日期、题干和任务勾选，不含私人练习、原答、批改依据、反馈摘要或同步链接。v0.4.0 按明确可见性契约提供获准知识正文，个人诊断、原答和报告不开放；文件列表、直链、下载与预览模型上下文使用同一角色限制，新文件不因文件名自动开放。前端勾选和答题只放在页面内存，刷新即恢复 admin 状态。这条“仅 admin 答题结果可上云”的限制只有用户明确解除时才能改（`AGENTS.md` 工具与资料分工第 10 条）；测试见 `npm run test:preview`。

云端同步：网站主动触发入口已移除，只读同步状态保留。既有云端定时任务“云端同步”（routine `trig_01Wu7eFS64Wx1tkN6jWKMLj9`）仍每天北京时间 22:30 处理网页来源的获准后台入账及 Notion、日历对齐；成功后运行 `npm run pull-reviews -- --sync-done` 收敛既有同步状态。本地文件接收和整理保留 Notion、日历及独立学业提醒，不自动上传网站、不生成网站任务快照，也不调用此网页完成标记。普通 Git 备份不触发网站发布。

同步期间每 15 秒查询一次最新网站状态，最多 80 次；依据服务器的完成状态和更新轮次显示进度。完成或超过 20 分钟即停止轮询；连续三次读取失败暂停查询并提示点击刷新重试。读取失败与超时分别显示；顶部刷新重读状态，网站不提供主动唤起入口。

Notion 内容继续保留。网页任务以网站保存结果为准，网页“刷新工作台”只读取当前云端资料，不会从 Mac 自动导入新内容。云端日期、7 天截止和到期回忆随北京时间计算；官方教学周按已导入校历匹配，超出登记区间显示“未登记”。网页批改已由云端模型完成，正式入账、弱项和 Notion 学习摘要仍由学习助手处理。

Cloudflare 参考：[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)、[所有资源先经过 Worker](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)。

2026-10-08 当前云端模型已通过 `GRADER_MODEL=deepseek-flash` 切换为 DeepSeek V4.1 Flash，正式课程使用此配置；未设置该变量时，代码仍回退到 `deepseek-v4-pro`。已用临时测试题验证实际返回模型为 `deepseek-flash` 且判定正确，测试结果未持久化。

批改请求已按缓存复用调整为：固定系统规则 → 课程名称与完整来源笔记／题库 → 本题信息与学生原始回答。同课程同来源资料的重复请求具有相同长前缀；缓存由DeepSeek自动管理，首次、并发请求或缓存尚未持久化时仍可能未命中，不承诺固定命中率。

## 内测账号与本机预览

普通账号的本机管理员重置工具与一次性链接页面已获准发布，实际启用以 v0.5.3 及完整提交号验收为准；使用方式与安全边界见 [密码重置说明](docs/password-reset.md)。`provest`、`destiny` 保持受保护，不能通过这两个入口重置。

v0.4.3 新增 Worker + D1 注册、登录、退出及按用户读取课程/文件。注册必须通过服务端内测注册密码校验，已有账号登录无需此项。普通用户密码保存在 D1 的密码哈希中；admin/preview 保留原 Secret 认证方式。新注册账号为空，没有添加课程入口，未适配的练习/任务写入、回收站和同步在服务端关闭；只读历史与任务正文按账号归属校验。正式连接未配置时，任务正文明确显示尚未同步。

在应用目录运行 `npm run preview:accounts -- --build --port 5173`，打开 `http://localhost:5173/auth/login`。此预览使用固定 Miniflare/workerd 与隔离本地 D1，不能用普通 `npm run dev` 验证账号隔离。演示账号、架构、迁移、安全边界、测试和重启说明见 [账号预览说明](docs/account-preview.md)。本机地址不代表已提供可从 iOS 网络访问的链接。


## 任务中心、课程中心与可恢复归档（v0.3.15 已发布）

本轮新增任务列表／看板／北京时间日历、新增和编辑任务、课程 relation 映射、完成和重新打开、字段冲突选择，以及练习回收站。课程页聚合关联任务、资料、反馈状态、弱项入口与最近练习。已入账练习归档只改变历史可见性，保留正式答案、批改、错题、掌握度与统计；恢复后重新显示。preview 不写任务、归档或读取私人详情。

早期版本曾使用 Notion 队列确认。v0.5.13 已用网站持久化替代网页链路：无 Notion 版本的旧任务可以直接编辑，历史未确认记录保留供核对。已有正文从账号所属的缓存读取，不再外读 Notion；来源链接保留。

`cloud/migrations/0001-task-sync-and-practice-archives.sql` 已于 v0.3.15 发布流程中在共享 D1 writer lease 下应用；真实练习和批改数量保持，发布证据与 Time Travel 恢复书签见[实施记录](../notes/workbench-task-course-sync-2026-10-10.md)。该旧实现和数据保留作兼容参考，不再由网页或网站定时任务启用；不复制连接凭据。

v0.4.0 针对已批准审计修复角色资料隔离、冲突基线、未入账结果跨发布、只读拉取边界、可靠续跑及页面导航。结果页的“删除练习记录”位于现有三个操作之后；确认后移入回收站、离开已归档详情，并可恢复。归档只改变练习历史可见性，已入账成绩、错题、正式原答、掌握度与统计保留。

## 自动化与用量观测

网站任务校验、版本检查和持久化由确定性代码执行，不调用模型。旧 `NOTION_TOKEN` 环境配置不再使网页或网站定时任务访问 Notion。网页批改、题干生成及既有学习助手仍会调用模型；本地到 Notion 和原北京时间 07:30、22:30 助手流程保持。

任务状态记录实际 API 请求数、重试与缓存命中；成功批改的 `ReviewItem.usage` 和精细追问的 `DrillAttempt.usage` 保留接口返回的输入、输出、总 token、缓存命中／未命中及可用推理 token 数。DeepSeek 字段来自其[Chat Completions 文档](https://api-docs.deepseek.com/api/create-chat-completion/)，缓存字段见[Context Caching 文档](https://api-docs.deepseek.com/guides/kv_cache/)。只保存这些数字及提供方／模型名称，不保存额外请求内容或密钥。字段缺失、旧记录和没有返回用量的失败请求为未知（`null`），不伪装成 0；preview 用量随结果只返回当前页，不持久化。这里未包含题干生成、助手或真实账单的完整费用，不能据此宣称全系统零 token、固定缓存命中率或节省百分比。先积累相同时间窗的 API／重试／用量记录，再评估职责去重。
