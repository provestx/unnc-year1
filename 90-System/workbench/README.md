# UNNC 学习工作台 · 个人版 v0.1

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

桌面端用工作台阅读资料和练习，手机端继续用 Notion 查看、勾选任务。

## 打开

双击本目录的 `启动工作台.command`。启动后约需数秒，浏览器会打开 http://127.0.0.1:5173/ 。已经运行时直接打开现有页面，不重复启动。

关闭浏览器不会关闭服务。双击 `停止工作台.command` 可以停止通过启动入口开启的服务；再次双击启动入口即可恢复。

## 已有功能

- **今天**：七天内必须与按需事项、逾期事项、到期回忆题和课程入口。
- **课程与资料**：读取已登记课程和实际文件，按文件名关键词、教学周和现有资料类型联合筛选；阅读 Markdown、PDF、图片。PDF 可输入页码跳转，其他格式下载后打开。
- **回忆练习**：包含掌握检测、精细追问和练习记录三个子入口，每轮最多 6 道原题。掌握检测一次一道、结束后统一批改；精细追问每次回答后立即显示当前要点，答对后再进入下一问，可反复补答、保存草稿或提前结束。admin 每次原答、补答和反馈均保存在云端，可在历史详情和导出中回看；引导补练不改变独立掌握度、连续正确次数或复习日期。preview 仅保留本页状态，刷新清空。
- **练习记录**：按课程、资料周、模式、状态和北京时间保存日期筛选，搜索题号、题干或已有知识点；每页 12 轮覆盖全部历史。点开查看原始回答与批改，切换“按题目回看”追踪历次作答；课程页也可进入对应记录。历史仅向个人账号开放，preview 不读取。
- **同步与状态**：显示 Notion 任务快照时间、原项目对齐时间，以及课后反馈文件记录的同步结果。

admin 输入停顿 900ms 后自动保存草稿，界面显示未保存、保存中、已保存或失败；失败可重试，保存期间可以继续输入。自动保存与手动保存串行，同一轮使用固定 ID，请求查重可处理服务器已保存但响应丢失的重试；其他页面的版本冲突会保留本页输入并提示重新打开，不覆盖新版。预览账号的草稿和勾选仍只在页面内存。未保存输入、处理中练习及预览回答会保护刷新、退出和页面切换；确认离开后仍可能丢弃尚未保存内容。

页面、练习模式、课程、资料周、类型、文件名搜索、选中文件及 PDF 页码写入 URL，支持刷新恢复、前进后退和复制地址定位。练习记录的课程、资料周、模式和状态筛选也可恢复。回答、原始作答、报告、个人练习 ID、身份与密钥不写入 URL；刷新后从“未完成练习”重新打开已保存草稿。

## 数据放在哪里

工作台位于学习目录仓库的 `90-System/workbench/`，正式学习资料就是上两级的学习目录（可用环境变量 `STUDY_ROOT` 指定其他位置），工作台按需读取。练习草稿单独保存在本应用 `.sites-runtime/personal/practice.sqlite`，备份应用时保留这份数据库。练习数据库已排除在代码版本管理之外。Notion 任务快照在 `data/notion-snapshot.json`（只含任务标题、截止与完成状态），随仓库提交，云端自动发布时也能读取。格式：`{"readAt":"ISO 时间","source":"来源","complete":true,"tasks":[{"url":"Notion 页面链接","title":"作业名称","completed":"__YES__ 或 __NO__","due":"YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ssZ（UTC）","requirement":"必须／按需／null","type":"作业／考试／活动／事务"}]}`，即作业表 SQL 查询 url、作业名称、已完成、截止日期 start、参加要求、类型的结果。

任务完成仍以 Notion 的勾选为准。当前工作台不写正式笔记、tracker、错题、任务记录或 Notion；答案导出后交给学习助手，按原项目 `AGENTS.md` 统一批改、写入正式记录并同步。用户完成评估作业的理解、作答和写作。

**当前 Notion 为快照模式。**“刷新本地资料”重新读取学习目录和已保存快照，不获取手机端最新修改。已预留服务端只读 Notion API 接口；配置连接后，才启用“读取最新 Notion 任务”。当前没有自动双向同步或内置 AI 批改。

练习使用原有稳定题目 ID 和 revision 中最近登记的题干；题干按上次回答进一步优化、批改后重排复习日期仍由学习助手处理。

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

如已有明确授权的 Notion integration，可在本目录创建被忽略的 `.env.local` 并设置 `NOTION_TOKEN`，重启启动入口。令牌只留在服务端；数据库要先向该 integration 授权访问。接口仅查询既有作业表，不创建或改变字段。


## 独立云端版本

域名：`https://unncstudy.online`。已接入 Cloudflare 免费 DNS，Spaceship 名称服务器为 `deborah.ns.cloudflare.com` 与 `leo.ns.cloudflare.com`；Cloudflare 已激活域名并完成工作台绑定。

云端入口在 `cloud/worker.ts`，资料由受登录保护的 Cloudflare 静态资源存储提供，D1 保存任务快照和练习草稿。所有资源先经过 Worker 登录校验；未配置登录密钥时关闭访问。云端不依赖电脑在线，但资料更新需要重新导入当前学习目录；Notion 仍为快照模式。

2026-10-08 用户已批准官方 Wrangler 工具授权、57 份课程资料（35.5 MB）及任务／回忆题状态上传到自己的 Cloudflare 账户。D1 数据库为 `unncstudy-personal`；发布 Worker 为 `unncstudy-workbench`，仅绑定个人域名，预览域名关闭。个人密码保存在 `.sites-runtime/cloud/access-password.txt`（仅当前 macOS 用户可读），云端仅保存密码摘要和会话签名密钥。

构建云端版本使用 `CLOUDFLARE_DEPLOY=1 npm run build`，然后运行 `node scripts/prepare-cloud.mjs`。发布包、上传清单及种子数据只写入被忽略的 `dist/` 与 `.sites-runtime/cloud/`，不将资料写入公共代码仓库。导入与发布分别使用 `wrangler d1 execute DB --remote --config dist/server/wrangler.json --file .sites-runtime/cloud/seed.sql` 和 `wrangler deploy --config dist/server/wrangler.json`。重新导入会更新资料与任务快照，保留云端练习记录。

日常发布用 `npm run publish-cloud`：不带参数只列出与上次导入相比新增、变更、移除的资料，以及回忆题和任务的变化；加 `-- --yes` 重新导入学习目录并发布（构建期间保留上次的资料文件，避免导入前短暂缺文件，记录追加到 `.sites-runtime/cloud/publish-log.md`）；加 `-- --code-only --yes` 只发布代码。页面顶部显示“资料更新于”，超过 24 小时标黄。发布授权范围见学习目录 `AGENTS.md`。

云端批改：网页结束一轮回忆练习后，Worker 按学习目录 `AGENTS.md` 的批改规则逐题调用模型（默认 DeepSeek `deepseek-v4-pro`，OpenAI 兼容接口；密钥为 Cloudflare Secret `GRADER_API_KEY`，可选 `GRADER_BASE_URL`、`GRADER_MODEL`、`GRADER_REASONING`），依据来源周 `revision.md` 给出判定、缺漏、正确要点和下次题干；题目掌握度与下次复习日期由代码按规则计算，结果存入 D1 `cloud_reviews` 并立即叠加到网站。学习助手用 `npm run pull-reviews` 取回已批改未入账的轮次写入学习目录和 Notion，完成后 `npm run pull-reviews -- --mark-imported <ID>`。没有构建产物（如云端新克隆）时，`pull-reviews` 用 `data/cloud-settings.json` 生成只含 D1 绑定的临时配置，需要先 `npm ci` 和环境变量 `CLOUDFLARE_API_TOKEN`（云端建议用仅限 D1 编辑权限的令牌）。复核需要更正时，用 `npm run pull-reviews -- --apply <更正.json>` 写回网页报告，原判保存在 `cloudOriginal`，报告显示更正说明。未配置密钥时批改接口返回“尚未配置”，其余功能不受影响。

预览账号（S-030）：用户名 `preview`，密码摘要只存 Cloudflare Secret `PREVIEW_PASSWORD_HASH`（未配置时 preview 无法登录）。服务端按签名会话识别 admin／preview：非 admin 的所有 `/api/` 写请求在读取请求体前 403；`/api/local/data` 给 preview 返回 admin 当前的掌握度、复习日期、题干和任务勾选，但不含练习记录、原始回答、批改依据、反馈摘要和同步链接，作答与报告类资料（见 `cloud/handler.ts` 的 `PREVIEW_HIDDEN`）隐藏且直接请求 403。前端在 preview 下把勾选和答题只放在页面内存，刷新即恢复 admin 状态。preview 可用 `POST /api/local/preview/grade` 请求本页模型批改（2026-10-10 用户开放，不限次数）：只返回结果，不写 D1、不入账。这条“仅 admin 答题结果可上云”的限制只有用户明确解除时才能改（`AGENTS.md` 工具与资料分工第 10 条）；测试见 `npm run test:preview`。

云端同步：顶部“云端同步”按钮和网页报告的“立即入账”按钮都调用云端定时任务“云端同步”（routine `trig_01Wu7eFS64Wx1tkN6jWKMLj9`，另每天北京时间 22:30 自动运行）的 API 触发：学习助手入账网页批改，并在没有进行中时段时做启动检查同步（Notion 作业表、日历、新录音、任务快照、首页），推送后由 GitHub Actions 发布，约 1 分钟后刷新可见。结束时运行 `npm run pull-reviews -- --sync-done`，顶部显示“上次云端同步”时间；唤起后未完成时显示进度链接。触发令牌由用户本人在 claude.ai/code/routines 生成，存为 Cloudflare Secret `IMPORT_ROUTINE_TOKEN`。上一次同步未完成时 10 分钟内只唤起一次（D1 表 `cloud_sync`），唤起失败会撤销记录、可立即重试。顶部旁边的小图标按钮只重新读取网站资料。

同步期间每 15 秒查询一次最新网站状态，最多 80 次；同一轮服务器的完成状态和更新轮次优先于本页刚唤起的状态。完成或超过 20 分钟即停止轮询；连续三次读取失败暂停查询并提示点击刷新重试。唤起失败、状态读取失败与超时分别显示；顶部刷新重读状态，云端同步按钮重新唤起任务。

Notion 内容继续保留，任务完成仍以 Notion 勾选为准。第一版云端读取已导入快照；网页“刷新工作台”只读取当前云端资料，不会从 Mac 或 Notion 自动导入新内容。云端日期、7 天截止和到期回忆随北京时间计算；官方教学周按已导入校历匹配，超出登记区间显示“未登记”。正式批改和弱项／Notion 同步仍交由学习助手处理。

Cloudflare 参考：[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)、[所有资源先经过 Worker](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)。

2026-10-08 当前云端模型已通过 `GRADER_MODEL=deepseek-flash` 切换为 DeepSeek V4.1 Flash，正式课程使用此配置；未设置该变量时，代码仍回退到 `deepseek-v4-pro`。已用临时测试题验证实际返回模型为 `deepseek-flash` 且判定正确，测试结果未持久化。

批改请求已按缓存复用调整为：固定系统规则 → 课程名称与完整来源笔记／题库 → 本题信息与学生原始回答。同课程同来源资料的重复请求具有相同长前缀；缓存由DeepSeek自动管理，首次、并发请求或缓存尚未持久化时仍可能未命中，不承诺固定命中率。


## 任务中心、课程中心与可恢复归档（开发分支，尚未发布）

本轮新增任务列表／看板／北京时间日历、新增和编辑任务、课程 relation 映射、完成和重新打开、字段冲突选择，以及练习回收站。课程页聚合关联任务、资料、反馈状态、弱项入口与最近练习。已入账练习归档只改变历史可见性，保留正式答案、批改、错题、掌握度与统计；恢复后重新显示。preview 不写任务、归档或读取私人详情。

新增同步模块使用确定性代码，不调用模型。Notion 回读一致后才确认；持续连接尚未授权配置时显示未连接，操作可保留待同步。已有快照缺少课程关联或编辑版本时，不猜课程、不允许覆盖最新状态。正文第一版只读首100个顶层块，复杂或剩余内容打开原页。

先由父任务确认发布和持续 Notion 授权，取得共享 D1 writer lease，再应用 `cloud/migrations/0001-task-sync-and-practice-archives.sql`。安全配置 Notion Secret 与启用开关、验证、上线和回退流程见 [本轮实施记录](../notes/workbench-task-course-sync-2026-10-10.md)。本轮未迁移正式 D1、未启用连接或发布。
