<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# 多用户账号系统：未发布隔离预览

开发分支：`preview/multiuser-accounts-20261011`；起点 `34d6b91`，保留 PR6 固定 Miniflare/workerd 浏览器运行器。此预览未部署、未合并 main，不连接正式 D1、Notion、日历、批改模型或 Cloudflare Secrets。

## 本次范围

开放用户名注册、登录、退出、可撤销会话，以及服务端按用户读取课程与文件/PDF。注册不需要邀请码或审批。新账号的课程、文件、任务、练习和反馈均为空，没有添加课程入口。两份数学/经济学演示课程均是合成内容，分别属于本地 `alice_demo` 和 `bob_demo`，不复制真实资料。

普通注册账号可以查看自己的课程、文件、任务正文及已有练习历史和回收站。任务修改、练习提交、批改、精细追问、归档/恢复、Notion 拉取、同步和入账均明确关闭，直接请求也拒绝。不能用前端隐藏按钮替代服务端隔离，也不能借旧 `preview` 身份读取 admin 数据。

## 认证和存储

认证逻辑位于 `cloud/accounts.ts`，入口是现有 Worker。所有新增状态保存在本地模拟 D1：

| 表 | 用途与归属 |
| --- | --- |
| `auth_users` | 独立 UUID、规范化用户名、强密码哈希；注册只能创建 `user` |
| `auth_sessions` | 随机会话 token 的 SHA-256 摘要、可信角色、用户 ID、创建/活动/到期时间 |
| `auth_form_tokens` | 一次性注册/登录 CSRF nonce 的摘要，15 分钟过期 |
| `auth_rate_limits` | 原子保留的登录、注册和表单请求预算 |
| `auth_revoked_legacy` | 退出或重新认证时撤销旧 admin/preview 签名会话 |
| `user_workbench_snapshots` | 按用户 ID 保存课程快照；注册创建显式空快照 |
| `user_files` | 按用户 ID + 文件路径读取内容；允许安全 MIME 和 PDF Range |
| `account_task_content` | 用户 ID + 稳定任务键保存只读正文；旧 admin 使用独立 `legacy:admin` 归属 |

注册创建账号、空快照、会话及撤销原浏览器会话在同一 D1 批处理事务中完成。任一步失败整体回滚。用户名不区分大小写，3–32 位字母、数字或下划线，允许数字或下划线开头；`admin`、`preview`、`personal`、`root`、`system` 保留。

注册表单额外要求内测注册密码，服务端根据 `REGISTRATION_PASSWORD_HASH` 校验，未通过时不计算普通密码哈希、不创建账号；登录无需重复填写。该配置仅在运行环境中保存。

普通用户密码使用固定版本 `@noble/hashes` scrypt，`N=32768, r=8, p=3`，每个密码有随机 16 字节盐，生成 32 字节结果；原生 `timingSafeEqual` 比较。密码为 8–128 个 Unicode 字符，允许空格和中文，不截断。每个 isolate 同时只运行一次昂贵哈希，控制临时内存。参数依据 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)，实现见 [noble-hashes](https://github.com/paulmillr/noble-hashes)。

会话使用随机 256 位不透明 token，数据库只存摘要。HTTPS Cookie 是 `__Host-workbench`，带 `HttpOnly; Secure; SameSite=Strict; Path=/`；绝对期限 7 天，闲置期限 24 小时。注销删除数据库会话，复制的旧 Cookie 随即失效；登录轮换旧会话。普通用户注册/登录/CSRF 不需要签名密钥，也不依赖 Cloudflare Secrets。

Mac Safari 不接受 HTTP localhost 的 Secure Cookie。本机启动器显式设置 `ACCOUNT_PREVIEW_HTTP_ORIGIN=http://localhost:<端口>`；只有 `ACCOUNT_PREVIEW=isolated-local`、请求使用 HTTP、hostname 为严格 loopback 白名单且 origin 与该配置完全相同时，才使用独立的 `workbench-local` / `workbench-local-csrf` Cookie，保留 HttpOnly、SameSite=Strict、Path=/、同源校验和一次性 CSRF，只省略此地址无法使用的 Secure。HTTPS、其他 origin 和生产继续使用 Secure 的 `__Host-` Cookie，不接受本机 Cookie 回退，不依据转发头或浏览器类型放行。签发、读取、轮换及退出清除使用同一规则。请使用启动器显示的 localhost 地址。

Safari 自动请求的 favicon 和 apple-touch-icon 在隔离模式返回无 Cookie 的空响应，避免重定向到登录页后发行新 nonce、覆盖可见表单的 CSRF Cookie。主动在另一标签页打开新登录/注册表单仍会令旧表单失效；错误页提供重新打开入口，旧 nonce、缺失 Cookie、跨源请求及重放均拒绝。BFCache 返回继续重新加载表单。

`admin` 与旧 `preview` 保留 `LOGIN_PASSWORD_HASH` / `PREVIEW_PASSWORD_HASH` 认证来源，旧签名会话兼容 `SESSION_SECRET`。本地启动器只生成合成值，从未读取或修改正式 Secrets。隔离模式的 admin/preview 新登录也签发可撤销的不透明数据库会话，旧 `personal` 签名身份仅按已有签名映射兼容 admin。旧 preview 的获准共享内容规则保留；普通注册用户不走这条路径。

注册/登录必须具有同源 Origin、一次性表单 nonce 和对应安全 Cookie；nonce 在服务端消费。退出必须同源并提供会话专属 CSRF token。admin/preview 在隔离模式的修改请求也必须同源。请求体按流限制到 4096 字节，错误密码与不存在的用户名统一提示，未知账号仍执行同样 KDF。浏览器错误页面给出重新打开入口以取得新 nonce，不保留密码。

登录限额为每 IP 20 次/15 分钟、每用户名 8 次/15 分钟；注册每 IP 5 次/小时、每用户名 8 次/小时。表单发行每 IP 60 次/15 分钟、全库 1000 次/15 分钟。预算在一次 SQL 语句中原子保留，不能靠并发读取绕过。

## 服务端隔离与关闭边界

普通用户允许 `GET /api/local/data`、`GET/HEAD /api/local/file`，以及明确适配的 GET 历史列表、meta、session、question、capabilities 和任务详情。读取 SQL 必须绑定会话里的用户 ID。请求参数、JSON、HTTP header 的 `owner`、`role`、`user_id`、`canSync` 都不能改变身份。文件可以同路径属于不同用户；没有归属匹配就返回不存在。快照或表缺失、读取异常返回 503，不回退到 admin 的 `personal` 快照。

旧任务同步缓存/队列、练习提交/批改、追问缓存仍是 admin 专用数据，未迁移成普通用户写入系统。新用户请求这些旧入口、未来未知 API 或任何写方法，在读取正文及调用旧函数前拒绝。旧 preview 的两个本页模型批改入口也不向注册用户开放。

页面和静态代码只通过明确允许清单；原始私有资产、编码/重复斜线路径和未知资源不能直达 ASSETS。API、文件与已认证页面均不缓存。退出清空页面状态；恢复浏览器缓存页面、窗口重新获得焦点或切换账号时校验身份，身份改变就重新登录。没有新增 localStorage、IndexedDB 或 service worker 保存用户数据。隔离模式不执行后台同步定时任务。

账号切换与退出通过仅含身份变更通知的 BroadcastChannel 清空其他已打开标签页；通知不授予权限，不含密码、Cookie 或会话 token，缺少此能力时继续通过窗口焦点校验会话。失效清空未保存保护，避免退出后又被旧编辑状态阻止跳转。认证表单提供提交中状态、辅助技术提示及重复提交保护，每页脚本使用独立 CSP nonce。

## 可复现启动

需要 Node 24、npm 和锁定依赖。所有命令从 `90-System/workbench/` 执行：

```sh
npm ci
npm run preview:accounts -- --build --port 5173
```

浏览器打开 `http://localhost:5173/auth/login`；注册入口是 `/auth/register`。必须使用这个固定 Worker 启动器，普通 `npm run dev` 的旧本地资料中间件不用于账号预览或隔离验收。不要运行 `prepare-cloud`、`publish-cloud`、`wrangler deploy`、`wrangler secret` 或任何 `--remote` 命令。

启动器使用空的合成 STUDY_ROOT 构建，复制代码资源时排除所有 `__private` 资料，替换 D1 绑定为合成标识，移除正式路由、定时器和外部服务配置，只执行 Wrangler `d1 execute --local`，随后启动 PR6 的固定 Miniflare/workerd。没有 Vite 热重载代理。

本地合成账号密码每份隔离环境随机生成，不在 Git 或本文中。查看合成登录值：

```sh
npm run preview:accounts -- --credentials
```

这只用于当前本地 D1，不代表正式账号或生产权限。配置、凭据和数据库位于已忽略的 `.sites-runtime/account-preview/`；目录权限 0700，凭据与本地配置 0600，不随代码提交。

停止后重启保留这份合成数据库与注册账号：

```sh
npm run preview:accounts -- --stop
npm run preview:accounts -- --port 5173
```

启动日志在 `.sites-runtime/account-preview/worker.log`。启动超时或进程退出会明确报错；不会把其他服务的 HTTP 200 认作此预览准备完成。

## 验证命令与边界

```sh
npm run test:accounts
node --test tests/*.mjs
npm exec tsc -- --noEmit
CHROMIUM_EXECUTABLE=/usr/bin/chromium node tests/browser/multiuser-accounts.mjs
CHROMIUM_EXECUTABLE=/usr/bin/chromium node scripts/browser-regression.mjs
```

浏览器账号测试另建临时 D1，退出时清理，不使用上述可重启预览的数据库。截图与验证报告写到 `outputs/account-preview/`，可用 `BROWSER_EVIDENCE_DIR` 指定输出目录。测试包含重复注册、错误密码、安全退出、绝对/闲置过期、A 直接访问 B 的课程/同路径文件/PDF/练习、CSRF、限流、原子回滚、旧 admin/personal 兼容，以及未适配接口零外部副作用。具体本轮结果随交付验证报告给出。

此地址只对运行环境本机有效，不能当成 iOS 网络预览链接。环境进程与文件可能随环境停止失效；重启方法如上。没有提供公开部署来换取链接，也没有提供只在桌面可用的 Codex 深链。手机截图是移动视口验证，不代表已在真实 iOS Safari 设备验收。

未做范围：正式 D1 迁移、正式 Secrets 配置、生产部署、真实外部账号、邮件、找回密码、OAuth、添加课程、普通用户任务/练习持久写入及外部同步。生产 Worker 的 CPU/内存配额、跨实例滥用负载、真实 Safari 设备与生产恢复演练尚未验证，不把本地测试称为生产验收。

## 迁移说明

`cloud/migrations/0002-isolated-account-preview.sql` 仅创建上述新增表，不修改旧数据，不复制真实资料。启动器只在隔离本地 D1 应用；生产发布脚本仍固定处理已批准的 `0001`，不会自动扫描执行这个预览迁移。已有 admin 表和权限保持专用，后续若扩展普通用户学习功能，必须逐个适配归属查询后才开放相应入口。

## 第一阶段验证记录

2026-10-11（北京时间）：完整服务端单元测试 154/154 通过，其中账号专项 26 项。TypeScript 检查和构建通过；目标文件 ESLint 无错误，有 5 条既有警告。第一阶段实际 Worker 浏览器结果及桌面/375px 截图单独保存在 `outputs/account-preview/phase1/`。后续课程历史页与任务正文页另做独立提交和验证记录，不覆盖本阶段证据。

## 第二阶段：课程历史独立页

历史与回收站的课程卡片进入 `/history/course/MATH` 等独立地址，可直接打开和刷新。页面返回入口保留来源筛选、分页和滚动位置；直接深链没有来源时回历史首页。浏览器前进后退使用既有 URL 状态机制。

`cloud_sessions.owner` 保存普通账号 UUID。共享 `historyApi` 的服务端可信 scope 参数同时约束列表、卡片计数、异常记录统计、直接详情和题目时间线递归查询；非法显式 scope 拒绝读取，默认 legacy scope 保留 `admin/personal`。普通账号所有历史写入仍为 403，旧 preview 不读取私人历史。

卡片统计单位为“轮练习”，按 `COUNT(DISTINCT session_id)` 计数。周次、模式、状态、文本、日期与归档条件和列表一致；卡片统计不使用当前选中课程条件。跨课程的一轮在每门相关课程各计一次，同一题的多个精细追问小问仍算一轮。回收站能力未知或表不兼容时，普通账号历史读取关闭，避免静默把归档记录当正常历史。

演示历史仅包含合成原答与反馈；Alice 和 Bob 共用题号但分别归属，包含跨课程轮次与已归档轮次。注册账号没有历史。数据快照不夹带全局历史数组，按需查询此账号的历史接口。

第二阶段服务端完整测试 169/169 通过，新增历史隔离专项 15/15 通过；旧历史专项 9 项和账号专项 26 项保持通过。非法日期、筛选或分页返回 400 中文提示；数据库异常和归属/归档能力无法确认返回 503，不回退共享数据。实际 Worker 浏览器证据单独写到 `outputs/account-preview/phase2/`。

第二阶段实际 Worker 课程页 11/11 项通过，账号回归 14/14 项通过，合计 27 张截图；原有导航 10/10、任务/回收站 7/7 项通过，页面错误均为零。补测空课程/周次与未标注课程入口后，历史服务端 24/24 继续通过。第一阶段提交 `9cf0390` 保留其当时历史关闭边界；本阶段显式适配只读入口。

## 第三阶段：任务正文独立页

首页任务卡片主体、标题、最近截止任务、任务中心与课程任务进入 `/tasks/<稳定任务键>`。链接可直接打开和刷新；显式返回、浏览器前进后退保留来源页面、筛选、分页、滚动和键盘焦点。普通账号只读自己的任务，旧 preview 不读取私人详情。

`GET /api/local/tasks/detail?id=...` 先在此账号快照中确认任务存在且标识不歧义，再用可信会话归属与稳定键查询正文。客户端 owner、role、userId 无效；未知任务即使已有缓存也不读取。旧 admin 只读取其已有快照或任务 overlay，以及独立 `legacy:admin` 正文缓存。此接口不连接 Notion、不取附件、不运行模型，也不修改外部任务。原有任务写入、同步队列、旧 `/tasks/body` 入口仍只对原有 admin 开放；普通账号直接请求仍拒绝。

页面区分任务属性、摘要、正文和来源读取时间；缓存缺失明确显示“尚未同步”，不会把摘要当正文。支持原生段落、三级标题、列表、只读勾选项、引用、提示、代码、分隔线和子块，以及安全 Markdown。禁用原始 HTML、iframe 与内嵌图片；链接只接受无凭据的 HTTPS。附件/图片/未知块、未同步子块或缺少完整性确认都明确提示正文可能不完整。原生正文限制 500 个块、8 层嵌套、256000 字符，缓存限制 2 MiB UTF-8 字节；限制触发不声称完整。数据库、缓存格式或归属无法确认返回 503。响应带服务端可信归属；前端在显示正文前核对当前账号，Cookie 已切换时立即清空旧页面。

`0003-owner-task-content.sql` 仅准备并在隔离 D1 演练，不改变生产迁移流程。Alice、Bob 与合成 admin 使用同样三个任务键，分别拥有不同的完整/部分/缺失正文；注册账号没有种子任务。所有公开测试和截图只使用合成内容。

若已通过用户现有连接器取得自己的只读正文，可在本地启动时显式导入仓库外私有 JSON：

```sh
npm run preview:accounts -- --stop
npm run preview:accounts -- --port 5173 --admin-export /absolute/private/pages.json
```

导出文件必须在仓库受跟踪路径之外，最多 8 MiB；只导入 `data/notion-snapshot.json` 已知任务的正文与属性到原有 admin 本地空间。导入函数写死 `legacy:admin`，不修改普通账号、文件、会话、凭据或外部队列，不随代码提交真实正文。首次未指定导出时使用合成示例；已有私有 admin 导入标志后，普通重启保留其属性与正文，不用演示任务覆盖。若导出提供 `incompleteTaskPageIds`，只导入明确选择的页面；课程名称仅按明确关系与已有课程索引映射，未知关系显示待导入。为兼容旧任务层的关系映射，仅给该 admin 补入所选任务明确关联的空资料课程索引条目，保留已有课程，不导入真实课程文件。来源连接器未确认分页完整性时，页面继续提示确认来源。属性提供本次导出时显示其读取时间，否则使用原快照时间；正文读取和最后编辑时间分别显示。

第三阶段最终服务端全套 190/190 通过，其中任务正文与导入器专项 21/21。专项覆盖归属校验先于缓存、A/B/admin 同任务键不同正文、别名与歧义拒绝、正文大小/深度限制、缺少与异常缓存、原生和 Markdown 安全、正文读取时间、分页标记保留，以及导入前后普通用户数据与凭据逐表不变。TypeScript、构建和静态检查通过；目标文件 ESLint 无错误；课程图片元素和 Worker 默认导出有两条既有警告。原有六套实际 Worker 浏览器回归全部通过。新详情与账号/历史页浏览器记录另保存在 `outputs/account-preview/phase3/`。


第三阶段实际 Worker 浏览器结果为任务详情 14/14、账号 15/15、课程历史 11/11，共 40 项、42 张合成截图，页面错误均为零。账号最终轮额外验证 PDF 首次加载受保护模块 303 后复查会话 401、预加载后文件 API 真正 401 均清页；有效会话的文档 503 保留阅读错误。没有重置或放宽正常账号限流来让测试通过。

真实只读导出共 26 页，按明确选择导入 22 项待补任务到本地原 admin 空间；22 份 API 正文字节对应的字符串逐字匹配导出，Alice/Bob 的 44 条原 admin 任务请求均为 404。两个优先任务的课程关系与北京时间截止属性核对正确。迁移及合成种子完成后，重复导入前后已有账号、文件、练习、批改与归档五张表的内容哈希保持不变；新注册账号四类数据均为空。普通重启不再次指定导出后，22 项正文、课程关系与 44 条越权拒绝仍成立，已注册空账号也保持为空。

原 admin 两项优先任务另拍桌面/375px 共四张私有截图，页面错误和 API 修改请求均为零；真实首页任务卡片打开、返回和未知课程关系诚实提示通过。真实导出与私有截图只保存在仓库外受限目录，不进入代码、公开测试夹具或合成证据包。连接器未提供分页完整性确认，导入正文继续标记可能不完整；此验证确认与导出一致，不承诺来源包含所有附件和子块。

## 北京时间执行节点

| 时间（2026-10-11） | 已完成或观察到的节点 |
| --- | --- |
| 约 00:58 | 接手夜间预览；读取工作说明，检查 main 与 PR6，建立独立开发分支 |
| 01:32:36 | 第一阶段提交 `9cf0390`；账号与服务端隔离，154 项服务端测试通过 |
| 01:51:23 | 第二阶段提交 `6ca01bc`；课程历史独立页，169 项服务端测试通过 |
| 02:15 左右 | 父线程反馈执行断线；没有将该反馈当作代码丢失或部署授权 |
| 02:21:36 | 第三阶段检查点提交 `c09ad73`；任务详情与本地正文导入已保存 |
| 02:22:15 | 任务详情实际 Worker 浏览器 14/14、15 张合成截图通过 |
| 02:24:07 | 明确实测环境已恢复：工具成功读取 SQLite 与课程映射，并取得 UTC 时钟证据 |
| 02:26:39 | 26 页中所选 22 项正文、44 条越权拒绝、空新账号及优先任务属性核验通过 |
| 02:28:37 | 包含 PDF 会话复查修复的构建完成 |
| 02:29:38 | 最终服务端全套 190/190 通过，任务详情与导入器 21/21 |
| 02:30:06 | 最新本地预览普通重启完成，返回专属 readiness 标记 |
| 02:31:22 | 重启保留正文与空新账号的证据完成 |
| 02:35:28 | 最终账号浏览器 15/15，通过 PDF 三条实际路径 |
| 02:36:00 | 最终课程历史浏览器 11/11，通过 12 张截图 |
| 02:37 左右 | 原 admin 四张私有截图及真实首页打开/返回、未知课程提示验证完成 |

时间来自本地 Git 提交、测试报告与日志文件时间，以及实际时钟工具；未把父线程收到的断线反馈延续成未恢复状态。最新 main 已读取到 `283bbe6`，仅新增既有金句发布与记录，没有覆盖其变化。当前交互地址仍为本机 `http://localhost:5173/auth/login`；移动截图可查看，交互式远程 iOS 地址未建立、原生 Safari 未验收。
