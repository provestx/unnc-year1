# 文件夹外观与根目录整理决定（供 Codex 执行）

- 创建日期：2026-10-04
- 决定方式：用户逐条确认；本文件只记录已确定的结果。
- 前置条件：必须在 `framework-decisions-2026-10-04.md`、`content-maintenance-decisions-2026-10-04.md`、`notion-decisions-2026-10-04.md` 三份全部执行并验收完成后再执行（这三份决定文件届时应已移入 `Versions/framework-review/`）。

## 给 Codex 的执行说明

1. 只执行本文件列出的决定。移动前检查目标路径，不覆盖已有文件；移动后核对文件哈希。
2. 修改 `AGENTS.md` 或 `system-guide.md` 前先保存版本快照（按 D-08 规则；本次移动后快照目录为 `90-System/Versions/`）。
3. 历史记录类文件（`Logs/`、`Versions/`、`Memory-Archive/`、`pending-archive.md`）只移动位置，不修改其中的旧路径文字。
4. 用户已在 2026-10-04 的对话中授权：因本次路径变化而更新 Notion 页面正文中的本地路径（只改路径文字，其他内容与属性不动，路径用代码样式书写）。
5. 每条决定执行完后在文末“执行记录”追加：日期时间、决定编号、改动内容、验收结果。全部完成后把本文件移入 `90-System/Versions/framework-review/`。

---

## 已确定

### A-01 根目录编号与系统文件夹

- 决定：根目录只保留用户常用的入口、`AGENTS.md`（AI 自动读取，必须在根目录）和 `system-guide.md`；文件夹加两位数编号，按使用频率排序；AI 维护的系统文件全部收进 `90-System/`。
- 目标结构：

  ```text
  UNNC-Year1/
  ├── 00-首页.md                 # A-03
  ├── 01-收到的文件/              # 原 收到的文件/
  ├── 10-Semester-1/              # 原 Semester-1/（内部课程目录名不变）
  ├── 11-Semester-2/              # 原 Semester-2/
  ├── 20-Admin/                   # 原 Admin/
  ├── 90-System/
  │   ├── Inbox-Needs-Review/     # 原 Inbox/Needs-Review/（原 Inbox/README.md 并入其 README）
  │   ├── Logs/
  │   ├── Notion-Inbox/
  │   ├── Versions/
  │   ├── Memory-Archive/
  │   ├── notes/
  │   ├── scripts/
  │   ├── courses.md
  │   ├── academic-calendar.md
  │   ├── file-index.md
  │   ├── source-index.md
  │   ├── pending-items.md
  │   ├── pending-archive.md
  │   └── system-backlog.md
  ├── AGENTS.md
  └── system-guide.md
  ```

- 路径映射表（执行时以此为准；表中未列出但位于根目录的其他系统文件，同样移入 `90-System/`，并在执行记录中列出）：

  | 原路径 | 新路径 |
  |---|---|
  | `收到的文件/` | `01-收到的文件/` |
  | `Semester-1/` | `10-Semester-1/` |
  | `Semester-2/` | `11-Semester-2/` |
  | `Admin/` | `20-Admin/` |
  | `Inbox/Needs-Review/` | `90-System/Inbox-Needs-Review/` |
  | `Inbox/README.md` | 内容并入 `90-System/Inbox-Needs-Review/README.md` 后删除 `Inbox/` |
  | `Logs/`、`Notion-Inbox/`、`Versions/`、`Memory-Archive/`、`notes/`、`scripts/` | `90-System/` 下同名目录 |
  | `courses.md`、`academic-calendar.md`、`file-index.md`、`source-index.md`、`pending-items.md`、`pending-archive.md`、`system-backlog.md` | `90-System/` 下同名文件 |

- 需要同步更新引用的地方：
  1. `AGENTS.md`、`system-guide.md` 中所有路径、目录树和文件名引用；
  2. `90-System/` 下的状态记录文件：`file-index.md`（每条“新路径”更新为新位置，备注追加“2026-10-xx 按 A-01 移动”）、`source-index.md`、`courses.md`（目录列改为 `10-Semester-1/<简称>/`）、`pending-items.md`、`system-backlog.md`、`notes/` 中的链接；
  3. `Notion-Inbox/` 中各摘要文件的本地路径；
  4. `scripts/audit.py` 中写死的路径和扫描范围（`Semester-*` → `1?-Semester-*`，`Admin/` → `20-Admin/`，`Inbox/` → `90-System/Inbox-Needs-Review/`，`Logs/`、`Versions/`、`Memory-Archive/` 的跳过规则改到 `90-System/` 下）；同时修改 `empty` 检查：跳过 `courses.md` 中登记的课程目录、`11-Semester-2/` 和 `01-收到的文件/`，这些目录为空属于正常；
  5. Notion 页面正文中的本地路径（Writing Lab 活动页、作业页说明、各课程页“完整资料”行等），按执行说明第 4 点更新并回读；对应本地摘要回读后改为 `synced`；
  6. 不修改 `Logs/`、`Versions/`、`Memory-Archive/`、`pending-archive.md` 中的历史路径文字。
- 验收标准：根目录只剩 `00-首页.md`、`01-收到的文件/`、`10-Semester-1/`、`11-Semester-2/`、`20-Admin/`、`90-System/`、`AGENTS.md`、`system-guide.md`（以及隐藏文件）；所有移动文件哈希不变；运行 `python3 90-System/scripts/audit.py` 时 `index`、`links` 两项通过；Notion 中不再引用不存在的本地路径。

### A-02 Finder 颜色标签

- 决定：只给文件夹加 Finder 颜色标签，不给单个文件加：

  | 文件夹 | 颜色 | 含义 |
  |---|---|---|
  | `01-收到的文件/` | 橙色 | 有东西要处理 |
  | `10-Semester-1/`、`11-Semester-2/` 及其下各课程目录 | 蓝色 | 课程学习 |
  | `20-Admin/` | 绿色 | 学校事务 |
  | `90-System/` | 灰色 | 系统文件，平时不用打开 |

- 实现方式：用 macOS 自带的 `osascript` 调用 Finder 设置标签颜色（Finder `label index`：1 橙、4 蓝、6 绿、7 灰），不安装第三方工具。
- 规则补充：以后新建课程目录时同样加蓝色标签；写进 `AGENTS.md`“文件分类与内容规则”一节。
- 验收标准：上述文件夹在 Finder 中显示对应颜色（可用 `mdls -name kMDItemUserTags` 或 `xattr` 读取核对）；`AGENTS.md` 已加规则。

### A-03 首页 `00-首页.md`

- 决定：在根目录新建 `00-首页.md`，作为打开文件夹时的入口。属于“状态记录”类（C-01），由 AI 生成和整体覆盖更新，顶部注明“本页由 AI 自动更新，请勿手动编辑；更新时间：YYYY-MM-DD HH:mm”。
- 内容（从上到下）：
  1. 今天的日期和官方教学周（取自 `90-System/academic-calendar.md`）；
  2. ⏰ 7 天内截止：取自 `90-System/pending-items.md`，列 ID、事项、截止；
  3. 🔁 今日到期回忆题：取自 `audit.py --only due` 的结果，按课程列数量；没有写“无”；
  4. 📚 课程入口：表格，每门课一行——简称、正式名、本地目录链接（相对链接，如 `[ECON](10-Semester-1/ECON/)`）、Notion 课程页链接；数据来自 `90-System/courses.md`；
  5. 🗂 其他入口：`01-收到的文件/`、`20-Admin/`、`system-guide.md`、Notion “今天”页链接；
  6. 💬 常用指令：从 `system-guide.md` 的指令速查表中摘 5–8 条最常用的（自动化开始、处理某课某周、检查答案、周复盘、结束自动化等）。
- 更新时机：每次启动检查结束时、每次周复盘后。写进 `AGENTS.md` 的启动检查和周复盘条款。
- 验收标准：`00-首页.md` 存在，6 个部分齐全，链接全部可用（`audit.py --only links` 通过）；`AGENTS.md` 含更新时机规则。

---

## 执行顺序（给 Codex）

1. 确认前三份决定文件均已完成并归档；否则停止并报告。
2. 保存 `AGENTS.md`、`system-guide.md` 的版本快照。
3. A-01：按映射表移动，核对哈希；更新本地所有引用；更新 `audit.py`。
4. 运行 `python3 90-System/scripts/audit.py --only index,links`，必须通过才能继续。
5. A-01 第 5 项：更新 Notion 页面中的本地路径并回读。
6. A-02：设置颜色标签并核对。
7. A-03：生成 `00-首页.md`。
8. 修改 `AGENTS.md`、`system-guide.md`（路径、颜色标签规则、首页更新时机）。
9. 运行完整 `python3 90-System/scripts/audit.py`，结果写入执行记录（只报告不修复）；逐条核对验收标准；把本文件移入 `90-System/Versions/framework-review/`。

---

## 执行记录

（尚无）

### 2026-10-05 01:23 前置核对与快照：通过
- 前三份决定均已总验收通过并只读归档Versions/framework-review/；满足第4份执行前置条件。
- AGENTS与system-guide保存当日-5只读原样快照，哈希一致；开始A-01。

### 2026-10-05 01:25 A-01本地移动及引用更新
- 按映射移动67个文件，逐文件在内容更新前核对SHA-256全部相同；原Inbox/README原文完整合并到Inbox-Needs-Review/README，原Inbox删除。
- 其他根目录系统文件：本决定、codex-handoff-2026-10-04.md均移入90-System；隐藏Inbox索引保留在90-System。
- file-index新路径、课程目录、当前状态／notes链接、Notion-Inbox、AGENTS／guide路径与目录树已更新；历史31个文件字节一致，未改旧路径文字。
- audit根目录、SYSTEM、资料范围、历史跳过范围已适配；empty跳过登记课程、第二学期与收件入口。外部同步摘要先pending，下一步index／links验收。

### 2026-10-05 01:26 A-01本地先行验收：通过
- python3 90-System/scripts/audit.py --only index,links：2项通过，问题0。按执行顺序可以继续Notion路径同步。
- 外部回读发现Writing Lab分类页还指向旧Needs-Review文件；按已确认索引映射到20-Admin/Writing-Lab/week03-other-01-writing-lab-newsletter.pdf，仅修正文路径并使用代码样式。

### 2026-10-05 01:29 A-01外部路径同步：回读通过
- 26个课程／任务页，仅精确替换本地路径为代码样式；逐页正文等于预期、属性完全一致，保留3已完成任务状态及全部关联视图。
- Writing Lab分类页旧Needs-Review入口按索引改到新20-Admin资料；21个去重后的当前路径逐项确认存在。6份非模板摘要回读后均synced。
- 首次更新已完成任务时把页面URL用作UUID，被参数校验拒绝；使用已读取的页面UUID后写入回读通过，无重复写入。
- 本地index／links通过、移动哈希通过；根目录首页在A-03补齐，之后总验收。

### 2026-10-05 01:32 A-02标签设置／A-03首页生成
- 11个指定文件夹按osascript设橙1、蓝4、绿6、灰7；Finder label index逐个读取一致，xattr FinderInfo同时核对（编码为7／4／2／1，与Finder索引顺序不同）。只给文件夹设置。
- 原Python运行环境没有getxattr，改用系统xattr；完成读取后颜色符合决定。课程新建标签规则待统一修改。
- 00-首页.md生成6部分，日期10-05、Week03待核实、3项7天内截止、回忆无、6课程本地／Notion入口、其他入口、7条指令；待链接与更新时机规则总验收。

### 2026-10-05 01:35 A-01：最终验收通过
- 根目录可见项恰为规定8入口；其他系统文件已收进90-System。67移动文件逐份移后哈希一致，15资料仍字节一致；31历史文件旧文字未改；Inbox README按授权合并。
- 本地索引／链接通过，Notion26页路径代码样式、属性及其他正文逐字回读通过，21当前路径均存在；摘要synced。

### 2026-10-05 01:35 A-02：最终验收通过
- 11文件夹Finder颜色与xattr编码均正确：收件橙色、两学期和6课程蓝色、Admin绿色、System灰色。AGENTS文件分类一节已加入以后新课程目录蓝色规则。

### 2026-10-05 01:35 A-03：最终验收通过
- 00-首页.md六部分齐全，数据来自教学周表／待办／课程登记／到期检查，课程及入口链接通过；guide提供7条常用指令。
- AGENTS将首页登记为状态记录，含自动更新标记、启动检查后及周复盘后两时机；guide路径树、颜色与首页说明已更新。统一规则补写前-6只读快照已保存。

### 2026-10-05 01:35 第4份总验收与归档：全部通过
- 完整体检：index、names、links、dupes、pending、due、empty、large、sync、logs共10项全部通过；问题0、大文件提示0；只读报告，未据报告修复。
- A-01–A-03均验收通过；执行记录已逐组追加；本决定归档90-System/Versions/framework-review/并封存只读。
