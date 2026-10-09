# Codex云端学习备用

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

状态：后台备用已合并并推送main；7项模拟测试与工作流配置验证通过，未配置新增凭据、未做真实云端验收。用户2026-10-09明确要求电脑关机也能运行的备用，接受独立环境及可能的API费用；随后明确只做备用、隐藏新增按钮、保持“立即入账”原样。备用默认关闭。

## 实际运行

GitHub托管Linux runner运行官方`openai/codex-action@v1`；模型默认`gpt-6.1-sol`、high，可用仓库变量CODEX_BACKUP_MODEL更改。OpenAI API单独计费，不复用桌面订阅。已有GitHub私有仓库与Cloudflare D1、学习网站沿用。无待入账轮次的import不调用模型。定时可能受GitHub队列延迟，时间是计划触发时间。

| 入口 | Claude | Codex备用 |
|---|---|---|
| 每日启动检查 | 北京时间07:30 | 07:45 |
| 晚间云端同步 | 22:30 | 22:45（启用备用后） |
| 网页手动触发 | 保留原“云端同步”“立即入账” | 不增加网页按钮 |
| 独立手动入口 | Claude routine | GitHub Actions → Codex云端学习备用 → Run workflow（sync/import/check） |
| 正式记录 | 同一Git仓库、Notion、D1 | 同左，不另建学习资料副本 |

Codex分支不依赖Claude API或Claude令牌。GitHub、OpenAI、Notion、Google、Cloudflare仍是各自的依赖，不能保证这些服务故障时继续工作。

## 一次性配置（用户本人填写，勿把密钥发到聊天）

代码已合并到main，仍保持关闭，配置与真实验收准备好后再启用。

1. GitHub仓库Settings → Secrets and variables → Actions → Secrets：
   - `OPENAI_API_KEY`：OpenAI API项目密钥，先在平台设置适合自己的消费限额／提醒。
   - `NOTION_API_TOKEN`：Notion内部集成token，授予读、插入、更新内容；把学生计划、课程库、作业表、课后反馈、弱项及会议记录所在页面共享给该集成。桌面连接不会自动授予此token权限。
   - `CLOUDFLARE_API_TOKEN`：沿用已配置的部署令牌，但必须具有目标D1读写权限；当前发布流程已使用同名Secret，不用复制到聊天。
   - `GOOGLE_SERVICE_ACCOUNT_JSON`：专用于学习系统的Google服务账号JSON；启用Calendar API。将用户主日历共享给其client_email，权限“更改活动”；Personal Timetable共享为“查看所有活动详情”。不能给该账号共享课表时，check仍有权限缺口，不能声称已完成完整检查。
2. GitHub Actions → Variables：
   - `GOOGLE_CALENDAR_ID`：用户主日历的实际ID（Google日历设置 → 集成日历）；不填`primary`，因为服务账号的primary不是用户日历。
   - `CODEX_BACKUP_ENABLED`：开始先不设或设false；服务配置与手动验收准备好后设`true`。
   - `CODEX_BACKUP_MODEL`：可选，默认gpt-6.1-sol。
3. 不需要新的Worker触发令牌，不更改网页入口。备用通过GitHub Actions手动运行；mode=import只入账，mode=sync对应现有Claude云端同步（入账后按时段规则检查），mode=check只做启动检查。需要停用备用时把CODEX_BACKUP_ENABLED改回false。

配置入口：[GitHub仓库Secrets](https://github.com/provestx/unnc-year1/settings/secrets/actions)、[GitHub变量](https://github.com/provestx/unnc-year1/settings/variables/actions)、[OpenAI API密钥](https://platform.openai.com/api-keys)、[Notion集成](https://www.notion.so/profile/integrations)。

## 并发与恢复

所有提供方必须遵守当前AGENTS.md日志第12条：先取得D1共享租约，再pull、按练习ID查重、写入、回读、推送。lease.mjs是通用Node脚本，Claude、Codex与Mac可共用；连接需要目标D1权限。Codex工作流同时使用GitHub concurrency串行化本身的run。

租约表`study_writer_lease`首次由脚本建立，按owner条件原子占用，45分钟过期；Codex超时40分钟，结束自动释放，其他owner不能续租／释放；超时后接管仍须重新pull并查重。入账部分写入时不盲目mark-imported，需要核对并补齐，不能重加错误数。Claude须读取当前AGENTS.md并遵守租约步骤后再做并发验收。

GitHub默认GITHUB_TOKEN的推送不会再次自动触发publish-site，所以提示词在资料／快照变更后显式`gh workflow run publish-site.yml --ref main`。执行账号须允许Actions写仓库；有分支保护时应单独配置受控推送身份，否则推送失败并报告，不绕过保护。

## 能力边界

REST桥接支持Notion既有数据库查询、页面／正文读写、Google课表查询与DDL事件同步；schema与字段结构修改、删除、发邀请都被拒绝。正式原文、用户回答、状态与计数仍遵循AGENTS.md。

Notion AI会议记录的可获取转录能力必须用新集成实际验收：公开REST返回不支持的块或只有摘要时，不标记为已导出，不将摘要当完整转录。该部分在真实访问通过前不能称为与桌面连接完全等效。

## 验证与验收

本机命令：`node --test 90-System/cloud-backup/backup.test.mjs`；工作台`node node_modules/typescript/bin/tsc --noEmit`。网页代码与main保持一致，原“立即入账”按钮保留。测试使用内存SQLite和模拟HTTP，不接触真实作答或Notion。

真实验收顺序：

1. 先手动import且无待入账，确认服务预检、无模型调用、无文件／Notion写入；再以真实待入账轮次手动运行import，检查GitHub run记录。
2. 核对练习ID只出现一次、掌握度／题干修订符合资料、Notion课后反馈／弱项回读一致、mark-imported及推送／发布完成；并发运行时只有持租约者写入。
3. 手动check，核对Notion字段、课表、DDL、会议记录能力与7行摘要；再验收07:45／22:45计划运行。
4. 失败时关闭GitHub变量CODEX_BACKUP_ENABLED；Claude入口继续保留。按用户要求仅作备用，保持GitHub开关false，需要时打开并手动运行。

运行日志保存在GitHub Actions run的Summary，学习日志按AGENTS.md写回仓库。尚未做真实云端运行，不把本机模拟测试视为端到端成功。

依据：[官方Codex GitHub Action](https://learn.chatgpt.com/docs/github-action)、[非交互运行](https://learn.chatgpt.com/docs/non-interactive-mode)、[GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)。
