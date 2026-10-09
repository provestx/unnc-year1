# 云端迁移计划（2026-10-08 拟定，2026-10-09 开始）

【用户告知】2026-10-08 同意迁移，约定 2026-10-09 开始；用户说“开始迁移”时执行。

## 目标
`UNNC-Year1` 改为 GitHub 私有仓库作为正式资料唯一主版本；学习助手在 Claude Code 网页版（claude.ai/code）运行；每日启动检查用云端定时任务；网站由 GitHub Actions 在仓库更新后自动发布到 Cloudflare。Mac 变为可选。

## 现状要点（2026-10-08 实测）
- 学习目录 84 MB、211 个文件；最大单文件 `20-Admin/Safety/other-unnc-safety-handbook-2026.pdf`（>20 MB，低于 GitHub 100 MB 限制）。
- 写死的 Mac 路径：工作台 `build/local-workbench.mjs`、`scripts/launch-local.mjs`、`scripts/prepare-cloud.mjs`；`AGENTS.md` 2 处。
- 本机未安装 `gh`。

## 步骤
1. 准备（AI 在 Mac 完成）：路径改为相对或环境变量；Mac 专属规则（Finder 颜色等）改为“仅在 Mac 执行”；工作台并入同一仓库子目录；`.gitignore` 排除临时与私密文件（`.sites-runtime/`、`.env*`、`dist/` 等）。
2. 用户在网页完成：建 GitHub 私有仓库（推送课程资料前再次确认）；在 Cloudflare 创建仅限部署该 Worker 的 API 令牌并填入 GitHub Secrets；在 claude.ai/code 连接 GitHub 并选择仓库。凭据均由用户本人填写。
3. 切换验收：云端跑一次完整启动检查与发布，核对 Notion、日历、网站；设置每日定时任务；AGENTS.md 路径与“单一写入者”规则改为以仓库为准（写入前先拉取）。

## 待核实与风险
- 【待核实】Claude Code 网页版能否使用用户在 claude.ai 已连接的 Notion 与 Google 日历；不能时调整同步位置。
- Codex 若继续使用，须改为同一仓库工作，遵守单一写入者规则，避免冲突。
- 隐私：课程资料与作答存入 GitHub 私有仓库。

## 前置
先完成 2026-10-08 网页云端批改首轮（CALC）的真实验证与入账。

## 进度
### 第 1 步完成（2026-10-08 23:5x，Claude 2026-10-08-2）
- 工作台先提交 Codex 2026-10-08-6 已上线未提交的改动（POTATO 测试题模块、deepseek-flash、提示词顺序），再把学习目录路径改为相对（`STUDY_ROOT` 可覆盖）。
- `UNNC-Year1` 初始化为 Git 仓库（main），根目录 `.gitignore` 排除 macOS 元数据、工作台依赖与私有数据、凭据；基线提交后用 `git subtree` 把工作台连同历史与标签 v0.1–v0.2.2 并入 `90-System/workbench/`。
- 本机依赖与私有数据（node_modules、.sites-runtime、dist、.wrangler 等）移到新位置，npm 包装脚本路径已改；旧目录改名为 `~/Desktop/UNNC-Workbench-已迁移-2026-10-08`（待迁移验收后由用户决定是否删除）。
- 验证：新位置读取 8 门课 57 份资料 40 题；发布预览与上次导入无差异；类型检查通过；本机服务可启动。
- AGENTS.md：应用目录改为 `90-System/workbench/`；新增“工具与资料分工”第 9 条（Git 提交规则）；命名规则豁免加入工作台目录；Finder 颜色标签仅在 macOS 执行（改前快照 `AGENTS-2026-10-08-13.md`）。
### 下一步：第 2 步（用户在网页完成）
- 建 GitHub 私有仓库；推送课程资料前由 AI 再次确认。
- Cloudflare 建仅限部署该 Worker 的 API 令牌，填入 GitHub Secrets。
- claude.ai/code 连接 GitHub 并选择仓库。
### 第 2 步部分完成（2026-10-08 23:47）
- 【用户告知】用户在内置浏览器登录 GitHub 后授权代办：新建私有仓库 `provestx/unnc-year1`（无 README／.gitignore／license），添加只限本仓库的部署密钥“Mac”（读写，私钥 `~/.ssh/unnc_year1_deploy` 留在本机，仓库本地配置 `core.sshCommand` 使用它），推送 main 与 6 个标签；GitHub 页面回读显示 Private、目录完整。
- 仍待：claude.ai/code 连接 GitHub（OAuth 授权须用户本人同意）并实测 Notion／Google 日历连接；Cloudflare 部署令牌填入 GitHub Secrets（凭据须用户本人填写），与第 3 步自动发布一起做。
### 第 2 步完成（2026-10-09 00:11）
- 【用户告知】用户明确同意后，在 claude.ai/code 为 Claude GitHub App 授权“仅所选仓库”`provestx/unnc-year1`；仓库列表出现该仓库。
- 云端只读连接测试（会话 `session_01BSRPUrxuuvHwLXjKykZyV4`，云端会话自行命名为 2026-10-09）：Notion 可查询（作业表未完成 55 条，与本机一致口径待启动检查核对）；Google 主日历可读（owner 权限）；GitHub 仅能访问本仓库；另有 claude-code-remote（会话与定时 Routine）。待核实事项“网页版能否用 Notion 与日历”结论：能。
- 仍待测：Personal Timetable 课表日历读取；云端 Linux 环境的 Node／npm 与工作台脚本（需 Cloudflare 令牌，随第 3 步）。
### 下一步：第 3 步（【用户告知】定于 2026-10-09，用户说“继续迁移”时开始）
- 自动发布：在仓库加 GitHub Actions（推送后构建并发布网站），用户在 Cloudflare 建部署令牌、本人粘贴到 GitHub Secrets；工作台脚本改为可在无 Mac 私有数据时运行（Notion 快照改入仓库或发布时查询）。
- 每日定时启动检查：用 claude-code-remote Routine 在云端运行；AGENTS.md“单一写入者”改为以仓库为准（写前拉取、写后推送）。
### 第 3 步完成（2026-10-09 12:18）
- 自动发布：Notion 任务快照与云端设置移入 `90-System/workbench/data/`；`.github/workflows/publish-site.yml`（推送 main 且涉及学习资料或工作台时发布）；用户本人创建 Cloudflare 令牌并存为 GitHub Secret `CLOUDFLARE_API_TOKEN`；手动触发 Run #2 成功，Cloudflare 版本 `09ae1dda`，D1 快照导入 2026-10-09T04:16Z（40 题、73 任务），线上登录与接口检查正常；`GRADER_MODEL` 为 Secret，发布后保留。
- 每日启动检查：routine `trig_01SAyaqUVghvnLRiFyvrBQp1`（https://claude.ai/code/routines/trig_01SAyaqUVghvnLRiFyvrBQp1），cron `30 23 * * *`（北京时间 07:30），模型 claude-opus-5-5，仓库 `provestx/unnc-year1`，自动附带 Notion、Google Calendar 连接；首次计划运行 2026-10-10 07:33。
- AGENTS.md：发布方式、Git 远程与写前拉取（快照 `AGENTS-2026-10-09.md`）；定时启动检查无人值守规则“自动化启动与结束日志”第 10 条（快照 `AGENTS-2026-10-09-2.md`）。
### 收尾待办
- 验收 2026-10-10 首次定时运行（日志、首页、Notion、日历、推送、自动发布）。
### 定时任务试运行（2026-10-09 12:22）
- 手动触发 routine 一次作当天完整启动检查（云端会话 `cse_016f7Z2nSBWgsGGVJY4Yss7u`，自命名 2026-10-09-2，12:19–12:30）：读取 Notion 作业表与会议记录、Google 主日历与 Personal Timetable；关闭 T-070；更新首页、Notion“今天”页、notion-snapshot；建立并关闭时段；提交推送 `8d50048`，触发自动发布 Run #3 成功。整条链路无需 Mac。
- Personal Timetable 云端可读（首页列出 OCSA 12:00、CCRT 16:30）。
### 云端入账接通（2026-10-09 15:31）
- 用户本人创建仅限 D1 编辑的 Cloudflare 令牌 `unnc-cloud-d1`（首次值遗失后 Roll 重新生成，旧值失效），存为新云端环境 `UNNC`（`env_014nuiQzujxS8MpFQ7zHEr6E`）的网络密钥（Bearer，仅 `api.cloudflare.com`），令牌不进入会话环境变量或文件；环境变量只有 `CLOUDFLARE_ACCOUNT_ID` 与占位 `CLOUDFLARE_API_TOKEN=proxy-injected`。
- `pull-reviews.mjs` 无构建产物时生成只含 D1 绑定的临时配置；每日启动检查 routine 改用 `UNNC` 环境，提示词加“入账前 npm ci”。
- 云端只读测试（会话 `session_01QBYCjZhK3pctTHZoV5xizN`）：令牌经代理验证有效，`npm ci` 成功，`pull-reviews` 退出码 0、当前无待入账轮次，`git status` 无改动；`--apply`／`--mark-imported` 写回尚待首次真实轮次验证。
### 旧工作台目录（2026-10-09 15:33）
- 【用户告知】用户要求删除。核对旧目录无未提交改动、最后提交 `14549af` 已在本仓库后，移入废纸篓 `~/.Trash/UNNC-Workbench-已迁移-2026-10-08`（未清空废纸篓，可恢复）。
### 网页立即入账与 22:30 入账任务（2026-10-09 15:45）
- 【用户告知】用户同意加“立即入账”按钮和每晚自动入账。新建 routine“网页批改入账”`trig_01Wu7eFS64Wx1tkN6jWKMLj9`（UNNC 环境，cron `30 14 * * *` 即北京时间 22:30，连接 Notion），也供按钮经 API 触发。
- 网站代码在分支 `workbench/manual-import`（`1d1bfdb`），本机预览通过，待用户确认后合并发布；用户本人需生成 routine API 令牌并存为 Cloudflare Secret `IMPORT_ROUTINE_TOKEN`。
- AGENTS.md 已改（快照 `AGENTS-2026-10-09-4.md`）；给 Codex 的同步：`90-System/notes/codex-sync-2026-10-09-manual-import.md`。
