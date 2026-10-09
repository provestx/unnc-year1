# 交接包：工作台“任务可勾选完成”（v0.5.0）

## 0. 开工前必读

开始任何解压、读文件、工具调用或代码修改前，完整阅读 `90-System/notes/gemini-self-review-checklist.md`；源码包应同时携带副本 `reference/GEMINI-SELF-REVIEW.md`。第一份进展回复必须确认真实代码树、基线提交、工作分支、任务边界、验证命令和明确不做的事项。清单中的测试真实性、临时文件、权限审查和“未验证不得宣称通过”要求适用于本包，但不替代本包 HANDOFF、`AGENTS.md` 或用户明确要求。

基线：仓库 `provestx/unnc-year1` main `7e8798c`，应用目录 `90-System/workbench/`。`src/` 下的文件就是这些路径的当前原文；`src/data/notion-snapshot.sample.json` 是截取的样例数据。

## 1. 背景

学习工作台 unncstudy.online 是个人网站：Cloudflare Worker + D1 数据库，前端 React（vinext），只有一个登录用户。“今天”页列出接下来七天的任务（`Task`），每行有日期、T-ID、类型、标题、下一步和 Notion 链接（见 `app/page.tsx` 的 `TaskRow`）。

任务完成状态的**唯一依据是 Notion 作业表的“已完成”勾选**。网站不能直接写 Notion：它只读取发布时的任务快照。写 Notion 的是“学习助手”（一个云端 Claude 定时任务，叫“云端同步”）。用户点网站顶部“云端同步”按钮、每天 22:30，或网页的“立即入账”按钮都会唤起它。现有的“网页批改入账”就是这个模式，本次照搬：

> 网页写 D1 → 网站立即显示 → 学习助手运行 `npm run pull-reviews` 拉取 → 写入正式记录和 Notion → 标记已处理

## 2. 目标

用户在网站上勾选“我做完了”。网站马上把这一项显示为已勾选、待同步。下次云端同步时，学习助手在 Notion 勾选“已完成”，回读后标记已同步。下次发布快照时，这项任务按“已完成”正常隐藏。

## 3. 需求

### 3.1 D1 表（追加到 `cloud/schema.sql`，用 `CREATE TABLE IF NOT EXISTS`）

```sql
CREATE TABLE IF NOT EXISTS task_checks (page_id TEXT PRIMARY KEY, task_id TEXT, title TEXT NOT NULL, notion TEXT NOT NULL, checked_at TEXT NOT NULL, synced_at TEXT);
```

- `page_id`：Notion 页面 ID，取 32 位小写十六进制，与 `build/local-workbench.mjs` 的 `pageId()` 规则相同（去掉 `-` 后匹配 `[a-f0-9]{32}`）。
- 一行就表示“网页已勾选”。`synced_at` 为空表示还没写进 Notion。

### 3.2 Worker 接口（`cloud/handler.ts`，沿用现有登录校验、Origin 校验、`json()`、`try/catch` 写法）

- `POST /api/local/tasks/check`，请求体 `{"notion":"<任务的 notion 链接>","checked":true|false}`：
  - 链接解析出的 `page_id` 必须对应快照中某个**未完成**任务。找不到时返回 400“任务不存在或已完成”。
  - `checked:true`：插入一行，`title`、`task_id`、`notion` 取自快照里的任务，不信任请求体；已存在时保持原样，不重复。
  - `checked:false`：只删除 `synced_at IS NULL` 的行，即还没同步时可以撤销。已同步的行不删，返回 409“已写入 Notion，请在 Notion 取消勾选”。
  - 成功时返回 `{ok:true}`，前端随后调用现有的 `refresh()` 重新读数据。
- `cloudData()` 叠加状态：读取 `task_checks`，表不存在时按空处理（同 `reviewRows` 的 try/catch）。对快照中**未完成**的任务设置 `webChecked:true` 和 `webCheckedAt`（ISO 时间）。**不改** `completed`。

### 3.3 类型（`lib/workbench-types.ts`）

`Task` 加两个可选字段：`webChecked?:boolean;webCheckedAt?:string|null`。

### 3.4 前端（`app/page.tsx`，样式写在 `app/globals.css`）

- **只在云端模式**（`data.storageMode==='cloud'`）显示勾选框。本机模式不显示，因为本机版没有这个接口。
- `TaskRow` 左侧（日期前）加圆形勾选框，用 `components/ui/checkbox.tsx`：
  - `aria-label` 写“标记完成：<标题>”，点击区域不小于 40×40px，手机上也要好点。
  - 勾选后：标题加删除线、整行变淡（约 0.55），在类型标签旁加小标签“已勾选 · 待同步 Notion”。
  - 再点一次可撤销。请求进行中禁用勾选框；失败时用页面已有的 `error-box` 显示错误，勾选状态回到原样。
  - 不要弹确认框，因为可以撤销。
- 统计和焦点卡里，`webChecked` 的任务视为已处理：
  - “未来七天的事项”数字、“几项必须 · 几项按需”、`earliestOverdue`、`nearestMandatory` 和 `isWithin48h` 都排除 `webChecked`。
  - 已勾选的任务**仍留在原列表里**（删除线显示），方便撤销，不要移走。
- 有任何 `webChecked` 任务时，在“接下来七天”标题下显示一行灰色提示：“已勾选 n 项，下次云端同步时写入 Notion（点顶部“云端同步”或今晚 22:30）”。
- 右侧卡片里的“任务完成状态以 Notion 勾选为准。”改为：“任务完成以 Notion 勾选为准；网站勾选会在云端同步时写入 Notion。”
- 不改其他页面、布局、配色和现有功能。

### 3.5 学习助手用的脚本（`scripts/pull-reviews.mjs`，沿用 `d1()` 写法）

- `--tasks`：列出 `synced_at IS NULL` 的行，打印“待写入 Notion 的网页勾选 n 项”和每项的 `task_id`、标题、`notion`；同时保存到 `.sites-runtime/cloud/tasks/pending.json`。没有时打印“没有待写入 Notion 的网页勾选。”
- `--mark-task-synced <page_id>`：校验 `^[a-f0-9]{32}$` 后设置 `synced_at=当前 ISO 时间`。行不存在时报错。
- 在文件头部注释里补上这两个用法。
- 注意：`d1()` 把 SQL 拼成字符串，只能拼校验过的 ID 和本机生成的时间。

### 3.6 其他

- `CHANGELOG.md` 顶部加 `v0.5.0` 草稿条目（改动／发布方式／检查三项，格式照抄现有条目；发布方式写“待用户确认后合并”）。
- **不要改**：`AGENTS.md`、学习资料、Notion 或定时任务设置、`cloud/routine-fire.ts`、`vite.config.ts`、登录逻辑。规则和定时任务的说明由学习助手另外更新。

## 4. 约束

- 代码风格和现有文件一致：紧凑单行、中文提示文字、不加新依赖。
- 必须通过 `npm exec tsc -- --noEmit`。
- 安全：接口必须登录；只接受快照里存在的任务；SQL 一律用 `prepare().bind()`（Worker 里）。

## 5. 交付

- 回复所有修改过的文件的**完整内容**（用完整路径做标题），或者一份可以 `git apply` 的统一 diff，二选一。
- 附一段说明：改了什么、怎么本机验证、有哪些不确定的地方。
- 如果你能直接访问仓库：新建分支 `workbench/task-check`，基于 main，提交但不要合并。

## 6. 验收清单（学习助手会逐项核对）

1. 勾选后刷新页面仍显示“已勾选 · 待同步 Notion”，七天统计减 1。
2. 未同步时可以撤销；已同步的行撤销返回 409，并显示错误。
3. 伪造的或已完成任务的 `notion` 链接返回 400，未登录返回 401。
4. `task_checks` 表不存在时 `/api/local/data` 不报错。
5. `--tasks` 和 `--mark-task-synced` 输出正确；非法 ID 被拒绝。
6. 本机模式不出现勾选框；手机宽度（375px）下布局不错位。
7. 类型检查通过。
