# Codex云端学习备用

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

本目录服务独立学习备用，不是网站工程的默认启动流程。旧学习规则原文见[现有封存快照](../Versions/AGENTS/2026-10-21.md)，以下学习章节编号均指该快照；根 AGENTS.md 现行入口服务网站。本次只迁移规则引用，不启停助手、改外部 Notion 或调整原授权范围；旧脚本 audit.py 提示的“基本规则第15条”也对应该快照，不要求网站任务推测学习截止。

状态：后台备用已合并并推送main；7项模拟测试与工作流配置验证通过，未配置新增凭据、未做真实云端验收。用户2026-10-09明确要求电脑关机也能运行的备用，接受独立环境及可能的API费用；此前只做备用、隐藏新增按钮；2026-10-12 的网页同步触发入口范围见下文。备用默认关闭。

2026-10-12 起，本地资料和学习状态不再自动同步到网站。文件归档、本地待办、Notion摘要与任务对齐、Google日历、每日启动检查和独立学业提醒按原安排保留；备用不生成网站任务快照、不唤起网站发布；本地文件接收和整理不回写网站同步完成时间，既有sync后台流程成功结束后的完成状态标记保留。网站本次移除顶部“云端同步”“重新同步”及报告“立即入账”等主动同步触发入口，保留只读同步导航和状态，既有Notion后端、后台对账、账号持久化、资料与练习数据保留，不新增文件上传或解析功能。本次分支仅保存改动与测试，不部署或启用任何新服务。

## 实际运行

GitHub托管Linux runner运行官方`openai/codex-action@v1`；模型默认`gpt-6.1-sol`、high，可用仓库变量CODEX_BACKUP_MODEL更改。OpenAI API单独计费，不复用桌面订阅。已有GitHub私有仓库与Cloudflare D1、学习网站沿用。无待入账轮次的import不调用模型。定时可能受GitHub队列延迟，时间是计划触发时间。

| 入口 | Claude | Codex备用 |
|---|---|---|
| 每日启动检查 | 北京时间07:30 | 07:45 |
| 晚间云端同步 | 22:30 | 22:45（启用备用后） |
| 网页手动触发 | 顶部同步、重试和报告“立即入账”入口移除，只读状态保留 | 不增加网页按钮 |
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
3. 沿用既有Worker触发令牌，不增加网页入口。备用通过GitHub Actions手动运行；mode=import只入账，mode=sync对应现有Claude云端同步（入账后按时段规则检查），mode=check只做启动检查。需要停用备用时把CODEX_BACKUP_ENABLED改回false。

配置入口：[GitHub仓库Secrets](https://github.com/provestx/unnc-year1/settings/secrets/actions)、[GitHub变量](https://github.com/provestx/unnc-year1/settings/variables/actions)、[OpenAI API密钥](https://platform.openai.com/api-keys)、[Notion集成](https://www.notion.so/profile/integrations)。

## 并发与恢复

所有提供方必须遵守封存学习规则“自动化启动与结束日志”第12条：先取得D1共享租约，再pull、按练习ID查重、写入、回读、推送。lease.mjs是通用Node脚本，Claude、Codex与Mac可共用；连接需要目标D1权限。Codex工作流同时使用GitHub concurrency串行化本身的run。

租约表`study_writer_lease`首次由脚本建立，按owner条件原子占用，45分钟过期；Codex超时40分钟，结束自动释放，其他owner不能续租／释放；超时后接管仍须重新pull并查重。入账部分写入时不盲目mark-imported，需要核对并补齐，不能重加错误数。学习助手须读取现行网站边界及封存学习规则并遵守原租约步骤后再做并发验收。

学习项目的推送与网站发布分开：备用只提交本轮获准学习记录，不调用网站发布工作流或导入本地资料。已有网站Notion快照保留，不随本轮生成或更新。旧远端main自动发布仍有效时，安全Git备份只推送已建立且已核实当前隔离分支的同名远端分支；没有安全分支就保留提交并报告备份受阻，不猜测分支、不向main推送，云端运行器也必须自行检查。经审查的停用自动发布变更获准合并后才恢复原main备份，Notion和日历处理继续。执行账号须允许Actions写仓库；有分支保护时推送失败并报告，不绕过保护。

## 能力边界

REST桥接支持Notion既有数据库查询、页面／正文读写、Google课表查询与DDL事件同步；schema与字段结构修改、删除、发邀请都被拒绝。正式原文、用户回答、状态与计数仍遵循封存学习规则。

Notion AI会议记录的可获取转录能力必须用新集成实际验收：公开REST返回不支持的块或只有摘要时，不标记为已导出，不将摘要当完整转录。该部分在真实访问通过前不能称为与桌面连接完全等效。

## 验证与验收

本机命令：`node --test 90-System/cloud-backup/backup.test.mjs`；工作台`node node_modules/typescript/bin/tsc --noEmit`。网页主动同步触发入口移除，只读同步状态、后端处理和持久化保留。测试使用内存SQLite和模拟HTTP，不接触真实作答或Notion。

真实验收顺序：

1. 先手动import且无待入账，确认服务预检、无模型调用、无文件／Notion写入；再以真实待入账轮次手动运行import，检查GitHub run记录。
2. 核对练习ID只出现一次、掌握度／题干修订符合资料、Notion课后反馈／弱项回读一致、mark-imported及学习项目推送完成；核对没有网站发布或内容导入，本地文件处理不额外回写网站同步完成时间，实际sync后台流程完成状态收敛仍保留；并发运行时只有持租约者写入。
3. 手动check，核对Notion字段、课表、DDL、会议记录能力与7行摘要；再验收07:45／22:45计划运行。
4. 失败时关闭GitHub变量CODEX_BACKUP_ENABLED；Claude入口继续保留。按用户要求仅作备用，保持GitHub开关false，需要时打开并手动运行。

运行日志保存在GitHub Actions run的Summary，学习日志按封存学习规则写回仓库。尚未做真实云端运行，不把本机模拟测试视为端到端成功。

依据：[官方Codex GitHub Action](https://learn.chatgpt.com/docs/github-action)、[非交互运行](https://learn.chatgpt.com/docs/non-interactive-mode)、[GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)。
