# 学习工作台代码审计（逻辑／遗漏／冗余／冲突）· 2026-10-11

范围：`main`（v0.5.6），应用目录 `90-System/workbench/`。审计对话：Claude 2026-10-11-2。只读审计，未改代码。安全方面的结论见同日 `workbench-security-audit-2026-10-11.md`，这里只在与四类问题相关时重复。

方法：逐模块阅读；用 jscpd 检测文本重复（重复率 0.2%，3 处）；对照 `AGENTS.md` 学习规则核对实现；对可疑逻辑用临时测试实测（跑完即删）。

## 一、逻辑错误

### L1【中，已实测】按用户名的登录额度会把正确密码也拒掉 —— 已修复（v0.5.7）
- 位置：`cloud/accounts.ts` 登录流程中的 `reserve(..., "login", username)`。
- 问题：额度在校验密码之前扣减，且不区分来源 IP；admin／preview 也走这条额度。他人从 8 个 IP 各输错一次 `admin` 密码后，正确密码登录也返回 429，持续 15 分钟（临时测试实测）。普通账号同理。
- 建议：admin／preview 先校验（单次 SHA-256，代价低），正确就放行；普通账号改为按“用户名＋IP”计 8 次，另设按用户名的全网上限防分布式猜测。

### L2【中】“核心错误”与“实质性错误”两个字段可能互相矛盾 —— 已修复（v0.5.7）
- 位置：`cloud/grader.ts` 第 177–188 行。
- 问题：`coreError` 为真时掌握度降为“未掌握”，但 `substantive` 在“部分正确”时只取模型另给的 `substantive` 标记。模型若返回 `core_error: true, substantive: false`，结果是“降为未掌握却不计实质性错误”，错题和弱项次数漏记。`AGENTS.md` Active recall 第 7 条：部分正确在缺失核心内容时计入实质性错误，即核心错误应计入。
- 建议：`substantive: verdict === "错误" || (verdict === "部分正确" && (coreError || !!g.substantive))`，并补一项测试。

## 二、遗漏（没覆盖到的情况）

### G1【中，待确认】重置保护名单写的是 `destiny`，实际账号是 `destinyrr` —— 已修复（v0.5.8，用户确认保护 `destinyrr`）
- 位置：`cloud/password-reset.mjs` 第 12–22 行与第 206 行。
- 问题：`destinyrr` 不受保护，可以被签发改密链接；反过来任何人还能注册一个叫 `destiny` 的新账号，这个新账号反而受保护、不能重置。
- 建议：确认保护对象后改名单，并改为只维护一份清单（见 C2）。

### G2【低】测试各自手挑迁移文件拼建表语句 —— 已处理（v0.5.9）：测试的子集是有意的，改为新增守护测试，确保每个迁移被线上迁移和本机预览引用
- 位置：`tests/*.mjs` 多处 `schema.sql + migrations/000x`；`cloud/schema.sql` 只含基础表，账号相关 8 张表只在迁移 0002–0005 中。
- 问题：新增迁移时，旧测试不会自动带上新表，测试库可能和线上结构不一致而不报错。
- 建议：提供一个按顺序读取全部迁移的公共函数，测试统一调用。

## 三、冗余

### R1【中】线上永远走不到的旧登录系统仍完整保留 —— 暂缓：8 组测试（含浏览器测试共用的 fixture）依赖它登录，删除需先把这些测试改为账号模式，另作单独任务
- 位置：`cloud/handler.ts` 第 210 行起的旧登录页、第 1379–1470 行旧登录流程、旧退出（只清 Cookie，不吊销）、旧 `/auth/me`；表 `login_attempts`。
- 依据：`scripts/prepare-cloud.mjs` 第 93 行发布时固定写入 `ACCOUNTS_ENABLED: "true"`，线上始终走 `cloud/accounts.ts` 的新登录。
- 影响：两套登录页、两张限流表、两种退出行为并存，规则改一处容易忘另一处（例如今天放宽的 IP 限制只作用于新系统）。
- 建议：确认本机开发也不再需要后删除旧流程，保留旧 HMAC Cookie 的识别与吊销（`sessionRole`）。

### R2【中】“今天／7 天内／逾期”的计算写了三遍，日期函数写了三遍 —— 已修复（v0.5.9，`lib/beijing-time.mjs`；本机 getData 输出改前改后逐字节一致）
- 位置：`cloud/handler.ts` 第 405–460 行（`cloudData`）与第 517–548 行（`taskData`），`build/local-workbench.mjs` 第 102 行；`chinaDate` 分别定义在 `cloud/grader.ts`、`build/local-workbench.mjs`，`handler.ts` 内又有一份内联 `date()`；`lib/workbench-state.mjs` 的 `parseDue` 是第四种截止解析。
- 现状：几处结果目前一致。
- 风险：只改一处时，首页和任务页对“逾期”“7 天内”的判断会不一致。
- 建议：抽成 `lib/` 里的一个函数（今天、截止范围、逾期、7 天内），三处共用。

### R3【低】`cloud/task-schema.sql` 是第三份建表副本 —— 已删除（v0.5.9）
- 同样的 6 张表在 `schema.sql`、`task-schema.sql`、`migrations/0001` 各写一遍（目前一致）；`task-schema.sql` 只被 `tests/tasks-and-archives.mjs` 读取。
- 建议：测试改读迁移 0001，删除 `task-schema.sql`。

### R4【低】死代码 `app/chatgpt-auth.ts` —— 已删除（v0.5.9）
- 没有任何引用，是模板遗留。建议删除。

### R5【低】新旧两套“完成任务”路径并存 —— 暂缓：等持续 Notion 连接验收后再评估
- 首页 `app/page.tsx` 第 462–503 行：数据库已升级且任务带版本时走新队列 `task_operations`，否则走旧 `task_checks`。这是 `AGENTS.md` 有意保留的兼容设计。
- 建议：持续 Notion 连接配置并验收后，评估下线旧 `task_checks` 写入，减少两条路径的交叉情况。

## 四、冲突

### C1【中】版本号互相矛盾 —— 已处理（v0.5.9）：旧编号条目已标注；package.json 版本不使用，README 与 CHANGELOG 写明以 CHANGELOG 为准
- `CHANGELOG.md` 有两个 `v0.4.0`（第 53 行 10-10、第 202 行 10-09）；10-09 的 v0.5.0／v0.5.1／v0.3.8 仍标“草稿：待用户确认后合并”，实际已上线；`package.json` 版本是 `0.1.0`。
- 页脚只读 CHANGELOG 顶部，功能不受影响，但查历史时无法从版本号定位到哪次发布。
- 建议：给 10-09 的旧条目加注“旧编号，已上线”，`package.json` 版本与 CHANGELOG 同步或注明不使用。

### C2【中】保留／受保护用户名清单有四份且内容不同 —— 重置名单已收拢为一份（v0.5.8）；注册保留名仍单独维护
- 注册保留：`cloud/accounts.ts` 第 805 行（admin、preview、personal、root、system）。
- 重置保护：`cloud/password-reset.mjs` 的 SQL 字符串 `allowedUser`、`protectedNames` 集合、第 206 行查询里又内联一份（多出 provest、destiny）。
- 问题：同一文件内三份靠手工同步；注册和重置两份清单的差异没有说明（见 G1）。
- 建议：一个常量导出，SQL 由它生成；注册保留名和重置保护名分开命名并写明用途。

### C3【低】`.prettierignore` 把手写源码当成生成产物 —— 已修复（v0.5.9）：手写的 build 文件纳入格式化，插件重复代码已合并
- `build/` 整个被排除，但 `build/local-workbench.mjs`（发布数据整理核心）、`build/version-plugin.mjs` 等都是手写源码，因此仍是压成长行的写法，也不受格式检查约束；jscpd 发现的 18 行重复也在这里（`quotes-plugin.mjs` 与 `version-plugin.mjs`）。
- 建议：只忽略真正的生成产物，把 `build/*.mjs` 纳入格式化。

### C4【低】页面路由清单两份 —— 已修复（v0.5.9，`lib/app-routes.mjs`）
- `cloud/worker.ts` 第 74–86 行与 `cloud/accounts.ts` 第 1027–1048 行（`SHELL`、`safeShell`）各列一遍；目前只差 `/`（有意如此）。
- 建议：共用一份清单，新增页面时不会漏改一处。

## 处理建议顺序

1. L1、L2、G1（影响登录可用性与错题计数，改动小）。
2. C2、R2（集中清单与日期计算，消除后续不一致的来源）。
3. R1、R3、R4、C3、C4、C1（清理冗余和版本记录，可合并为一次整理）。
4. G2、R5（随下一次数据库或同步改动一起做）。
