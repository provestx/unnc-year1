<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# SaliStudy 工作台

<!-- workbench-status: {"published":"v1.2.0","candidate":null,"notion":"disabled","observedAt":"2026-12-29","observationOnly":true} -->

[主站](https://salistudy.com/) · [UNNC 工具箱](https://salistudy.com/hub) · [公开版本](https://salistudy.com/api/public/app-version) · [部署与维护](docs/site-configuration.md) · [使用指南](../../system-guide.md)

2026-12-29 三处公开版本均回读为 `v1.2.0`，对应[品牌与域名发布记录](https://github.com/provestx/unnc-year1/actions/runs/52469697417)。这是一次匿名观测，后续状态以各入口的实时版本和发布回执为准。2026-10-16 的 `1.0` 观测和后续 `1.1` 计划保留作历史参考。

## 域名与兼容性

[新主站](https://salistudy.com/) 与 [unncstudy.online](https://unncstudy.online/) 和 [an.unncstudy.online](https://an.unncstudy.online/) 并行提供服务。两处旧入口不自动跳至新域。`/hub`、`/auth/*`、`/api/*` 和下载使用相对路径，登录、CSRF 和本地草稿按来源隔离。首次进入新域需用原账号重新登录，原标签页仍可继续使用。邀请和重置按收到的原地址打开。

[文件服务](https://salistudy.com/public/inscpvp/) 使用独立 Worker。未完成的上传留在原标签页核对回执。旧文件删除权依赖原浏览器和原域中的 `inscpvp-device`。请从[原文件入口](https://unncstudy.online/public/inscpvp/)管理。邮件沿用 `noreply@unncstudy.online`，验证码主题使用 SaliStudy。

## 账号与学习流程

所有真实登录的 native 账号与 owner 拥有相同学术功能，各自新建课程、上传资料、练习、批改、查看练习记录和待办。新账号从本人空数据开始；上传时可以选择已有课程或新建课程，再核对识别结果并保存。网站身份由服务端签名会话判定，客户端填写 owner、用户名或角色不能授予权限。

`provest` 由用户工作流绑定为 owner。owner 只额外拥有管理权限：查看他人作答须经审计，审计失败不返回正文；还可管理管理员、维护模式及平台管理设置。旧 admin 密码登录只作恢复入口，不作日常学习账号。不设 preview 演示账号，也不保留 preview 登录或批改入口；旧版预览行为只见历史 CHANGELOG 和只读快照。

真实账号检测按 AGENTS.md 统一使用 `provest`，禁止使用 `admin`，不混淆另一个账号 `provestx`；`provest` 当前是 owner，不能作为低权限隔离测试的替代。身份约定不授权自动生产登录、付费 AI、真实学习数据写入或改权限；普通账号与拒绝权限场景使用隔离 fixture。用户已确认此账号选择，不再因 owner 身份重复确认。本次只改文档，现有发布脚本的普通账号 smoke 身份尚未按新约定调整，不能把其低权限验证结论直接改记为 owner 检测；是否运行真实检测仍按具体动作授权办理。

操作顺序为“建课／选课 → 上传 → 核对识别草稿 → 确认保存 → 回忆练习 → 批改与记录”。上传内容会交给 DeepSeek 识别；内测期间管理员可以查看你的作答，用于改进。系统不代写正式 coursework／essay，学术诚信规则以根目录 `AGENTS.md` 为准。

首批 owner 的学习结果也保存在网站本人账号中；额外写入本地正式学习记录和 Notion 的能力属于第二批，当前未启用。其他账号及归属不明结果不得进入本地入账、Git 或 Notion；保留既有同步入口的可信归属检查，不因 owner 绑定自动扩大连接范围。

## 题数、保存与维护

每账号按北京时间自然日最多批改 **100 题**。题数上限采用服务端代码常量，网页调额尚未启用。跳过或未作答不计，同一次作答重放不重复计，新作答按新题次计。服务端按整轮预占题数，发送前复核日期。题数不足时保留原件、已有草稿和已保存答案，提示次日重试。仅确认未发送时幂等退回题数，投递不确定时保留预占且不自动补发。

负责人按供应商账单手动核算 API 费用。网站对新请求不估价、不预占金额、不计算费用，也不按金额限制调用。保留历史账目和回执。标有 `external` 的新记录及旧接口中的金额占位值不能当作实际费用或剩余预算。只读核对回执时沿用原操作 ID。

练习与网站待办按账号隔离保存，服务器匹配回执后才显示保存成功；冲突不覆盖新版本，响应丢失重试同一操作 ID。只读加载和切回窗口的身份复核保持已有输入，确认会话失效或账号变化时才清理个人内容。页面地址只保存定位所需 ID 与筛选，不写答案、正文或凭据。

维护模式保存在 D1 设置中。受限 API 返回 503 和重试提示，保留当前页未提交的草稿。具管理权限的账号可继续登录验收。维护开关、代码发布和异常回滚分别按[工程规则](../../AGENTS.md#发布与验收)处理。

已有练习记录的“删除”仍按可恢复回收站处理；已入账原始回答、判定、错题与统计保留，恢复后重新显示，不自动撤销学习证据。

## 资料与连接边界

网站本人课程、上传、练习及任务保存在 D1／私有对象存储，并由服务端核验所属账号。原件和精确来源只向本人提供，管理正文读取走现有审计入口。既有 Git 课程资料、本机学习记录和历史网站内容不由本候选自动清空或迁移。

本地归档和 Git 备份不会自动上传到网站。`data/notion-snapshot.json` 保留为历史缓存。网站开发不需要执行已封存的学习整理、日历或 Notion 同步流程。

网站任务连接 Notion 的功能未启用。旧 `NOTION_TOKEN` 配置不会让网页或 Worker 定时处理恢复 Notion 任务拉取、勾选或续跑；网站任务独立保存。旧 `task_operations`、`task_cache`、`task_versions`、`task_sync_state` 及正文和来源保留，历史未确认操作不自动认定完成。

2026-10-21 的清理记录涉及以下范围。移除旧网站 Notion HTTP 客户端、队列执行器、正文拉取及本地开发刷新实现；旧网页同步与立即入账 API 返回退役状态。正常作答、批改、网站任务保存、现用上传后台处理和助手独立流程保留。旧接通指南与发布记录只作历史证据，不能用于重新配置网站 Notion 同步；范围、验证和生产待办见 [清理审计](docs/notion-retirement-20261021.md)。这项源码清理不表示生产已停用或密钥已撤销。

旧 Terminal 学习会话、课程文件整理、Notion 入账、每轮 PDF、日志及日历习惯已从网站现行约束移出，原文见[既有快照](../Versions/AGENTS/2026-10-21.md)。独立学习助手、pull-reviews、既有学业提醒及其外部授权保留，网站任务不执行旧学习启动流程。网页主动同步入口保持移除，只读状态与历史数据保留；规则封存不代表停止外部助手或已部署退役代码。

## 旧掌握度模块记录

网站与本地工作台接口移除掌握度分档、汇总条、连续正确推导、自动复习间隔、专属读取和写表逻辑；回忆作答、当次批改、精细追问、历史原答与成绩保留。`/practice/recall` 是普通回忆练习，旧书签重定向，不提供替代指标。原掌握度表、旧回执、历史快照和迁移保留；历史日期不重新计算。具体变更状态以相应发布记录为准。

删除清单、数据库保留边界与验证见 [退役说明](docs/mastery-retirement-20261021.md)；[新方案只读构思](docs/mastery-future-design-20261021.md) 未实现、未接入或启用。

## 本机开发与验证

在本目录安装依赖，启动开发服务后按需运行检查。默认本机模式监听 loopback。受管云端开发模式按 [Vite 配置](vite.config.ts) 使用平台提供的访问地址。

```sh
npm run install:ci
npm run dev
npm exec tsc -- --noEmit
npm run build
npm run lint
node --test tests/*.mjs
```

前端使用 React／Vinext，本机读取接口在 `build/local-workbench.mjs`，云端入口在 `cloud/worker.ts`。`STUDY_ROOT` 可指定本机学习目录。本机练习数据库 `.sites-runtime/personal/practice.sqlite` 不提交 Git。

`node scripts/stage2-preview.mjs` 只启动一次性合成环境。`STAGE2_PREVIEW_OWNER=true` 是本地合成 owner 测试开关，不是线上 preview 账号，也不会绑定真实 owner。账号隔离回归使用独立本地 Worker／D1；测试只用合成账号和受控模型响应，不把本地通过当成生产验收。

浏览器回归先执行 `CLOUDFLARE_DEPLOY=1 npm run build`，再执行 `npm run test:browser`。可用 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_EXECUTABLE` 指定已安装运行时；`TEST_PORT` 指定隔离测试端口。浏览器、构建和 Node 测试各自对应当前候选 SHA。

## 生产发布与恢复

普通代码合并到 `main` 后，按[工程规则](../../AGENTS.md)使用 [Publish site](../../.github/workflows/publish-site.yml) 的 `code` 模式。GitHub 不为普通 PR 启动检查。类型、格式、构建和定向回归在开发环境运行。纯文档和非运行元数据合并后即交付，不发版。

在这里执行 `node scripts/verify-study-origins.mjs` 可匿名核对三个直接入口及其版本。发布成功和用户本人验收分开记录。出现异常时核对版本、维护状态和操作回执，未经授权不回滚、不重发请求。完整的域名、邮件与存储配置见[部署与维护指南](docs/site-configuration.md)。

历史 [Notion 退役说明](docs/notion-retirement-20261021.md) 记录原变更范围。独立学习助手 Notion API、`pull-reviews` 和学业提醒保持原有边界。owner 的学习结果额外同步到本地 Git 或 Notion、网站内容清空与 R2 字节备份方案尚未启用。

## 用量观测与历史

网站任务校验、冲突检查和保存由确定性代码执行，不调用模型。模型记录接口实际返回的输入、输出、总 token、缓存命中／未命中及可用推理 token 数；字段缺失、旧记录或失败请求没有返回用量时为未知（`null`），不伪装成 0。token 观测不能替代真实账单，不能据此宣称全系统零费用、固定缓存命中率或节省比例。

旧版本功能与发布记录见 [CHANGELOG](CHANGELOG.md)。指南和规则的历史原文只保存在根目录 `90-System/Versions/`，不以旧 preview 授权或旧发布命令覆盖现行工程规则。
