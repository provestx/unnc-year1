# 文件夹内容维护方法决定（供 Codex 执行）

- 创建日期：2026-10-04
- 决定方式：用户逐条确认；本文件只记录已确定的结果。
- 前置条件：**必须在 `framework-decisions-2026-10-04.md` 全部执行并验收完成后再执行本文件。** 本文件依赖其中的 `courses.md`（D-01）、`academic-calendar.md`（D-02）、掌握度分层（D-03）、待办拆分（D-10）、回忆题记录（D-14）、启动摘要格式（D-15）和 `system-guide.md`（D-08）。

## 给 Codex 的执行说明

1. 只执行本文件列出的决定；未列出的内容不得自行扩展。
2. 修改 `AGENTS.md` 或 `system-guide.md` 之前，先按 D-08 规则把当前版本复制进 `Versions/` 对应子文件夹（同日已有快照时文件名加 `-2`、`-3`）。
3. 每条决定执行完后按“验收标准”自查，并在文末“执行记录”追加：日期时间、决定编号、改动文件、验收结果。
4. 全部完成后，把本文件移入 `Versions/framework-review/`。

---

## 已确定

### C-01 文件四分类与课程目录标准结构

- 决定：项目中的文件按以下四类管理，AI 处理任何文件前先判断类别，再按该类规则操作：

  | 类别 | 范围 | 规则 |
  |---|---|---|
  | 原始资料 | lecture、seminar、tutorial、reading、rubric、coursework brief、学校／学院通知、课表截图等外部来源文件 | 只读，不修改内容；只允许归档、改名、移动；新版本按 `AGENTS.md` 规则旧版进 `Archive/` |
  | 学习产物 | `revision.md`、`recall-tracker.md`、`recall-answers.md`、`mistakes.md`、`master-notes.md`、`exam-prep.md`、`my-notes.md`、`Feedback/` 审稿意见 | 可持续更新；`my-notes.md` 与 `recall-answers.md` 中用户原文不得改写，AI 只能追加 |
  | 状态记录 | `pending-items.md`、`system-backlog.md`、`file-index.md`、`source-index.md`、`courses.md`、`academic-calendar.md`、`Notion-Inbox/` | 只反映当前状态；过时内容移到对应的归档文件，不在原处堆积 |
  | 历史记录 | `Logs/`、`Versions/`、`pending-archive.md`、`Memory-Archive/` | 只追加，不修改、不删除 |

- 课程目录标准结构（用到时再建，不预先创建空文件或空目录）：

  ```text
  Semester-1/<简称>/
  ├── recall-tracker.md      # 第一次出回忆题时创建（D-14）
  ├── mistakes.md            # 第一次记录实质性错误时创建
  ├── master-notes.md        # 第一次满足 AGENTS.md 收录条件时创建
  ├── exam-prep.md           # 考前诊断时创建
  ├── Guides/                # 课程说明、大纲、rubric 等跨周资料
  ├── Coursework/<作业简称>/ # brief、rubric、draft、Feedback/
  └── WeekXX/                # 官方教学周（D-02）
      ├── weekXX-<type>-NN-<topic>.<ext>   # 原始资料
      ├── my-notes.md
      ├── revision.md
      └── recall-answers.md
  ```

- 写作原则（不设篇幅上限）：
  - `revision.md` 不复述 PPT 原文，只整理概念、公式、推理、易错点和遗漏；每个要点注明出处（文件名 + 页码或幻灯片号）。
  - `mistakes.md` 同一“课程 + 知识点”只保留一条，再错时更新次数和最近情况；该知识点相关回忆题连续 3 次判定为“掌握”后，条目标注“已稳定”，保留不删。
  - `master-notes.md` 每条注明来源周，并链接到对应周的 `revision.md`。
- 需要修改的文件：`AGENTS.md`（新增“文件分类与内容规则”一节，写入四分类表和写作原则；“每次处理 lecture”“错题系统”中补充出处和“已稳定”规则）；`system-guide.md`（目录结构部分替换为上述标准结构）。
- 验收标准：`AGENTS.md` 含四分类表与写作原则；`system-guide.md` 含标准结构图；项目中未因本条新建任何空文件或空目录。

### C-02 维护节奏

- 决定：内容维护分四个时机：

  | 时机 | 触发方式 | 内容 |
  |---|---|---|
  | 每节课后 | 用户提供资料或说“处理某课某周” | 现有课后闭环：归档 → revision → 回忆题 → 批改 → 错题 → Notion-Inbox / Notion |
  | 每周日 | 用户说“周复盘” | ① `pending-items.md`、`system-backlog.md` 中已完成事项移入 `pending-archive.md`；② 按 `AGENTS.md` 收录条件更新各课程 `master-notes.md`；③ 出 weekly quiz（现有 15 题规则）；④ 列出逾期未复习的回忆题；⑤ 给每门课定课程状态（稳定 / 有风险 / 明显薄弱）并映射风险等级（D-03）；⑥ 运行 `scripts/audit.py`，报告问题 |
  | 每月一次 | 每个自然月第一次完整启动检查时自动执行 | 运行 `scripts/audit.py` 全部检查，把结果摘要写入当天日志，问题条目列给用户决定是否处理；不自动修复 |
  | 学期末 | 用户说“学期收尾” | 为每门课生成 `exam-prep.md`（按现有考前诊断规则）；运行 audit；列出 Notion 中已完成任务供用户决定是否归档（Notion 归档须用户逐项同意）；具体清单届时由 AI 提出、用户确认 |

- 需要修改的文件：`AGENTS.md`（“每周复盘与 master notes”一节加入周日清单；“自动化启动与结束日志”一节加入月度体检规则；新增“学期收尾”条目）；`system-guide.md`（加入维护节奏表）。
- 验收标准：`AGENTS.md` 中四个时机的触发方式和内容与上表一致。

### C-03 内容体检脚本 `scripts/audit.py`

- 决定：新建 `scripts/audit.py`，**只读取并报告，不修改、不移动、不删除任何文件**，也不访问网络和 Notion。
- 技术要求：只使用 Python 3 标准库（本机没有 pypdf 等第三方库，不得安装依赖）；在项目根目录运行：`python3 scripts/audit.py`；支持参数 `--today YYYY-MM-DD`（默认系统日期，Asia/Shanghai）和 `--only <检查名,...>`（只运行指定检查）。
- 检查项（检查名 → 内容）：
  1. `index`：`file-index.md` 中每条“新路径”在磁盘上存在；`Semester-*/`、`Admin/`、`Inbox/` 下所有非 `.md`、非 `.DS_Store` 文件都已在 `file-index.md` 登记（`README.md` 等说明文件除外）。
  2. `names`：上述原始资料文件名符合 `AGENTS.md` 命名规则：周资料为 `weekXX-<type>-NN-<topic>.<ext>`，跨周资料为 `<type>-<topic>.<ext>`；`type` 属于 `AGENTS.md` 的稳定类别；只含小写字母、数字和连字符；不以 `（未）` / `（已）` 开头。
  3. `links`：所有 `.md` 文件中的相对 Markdown 链接指向的文件存在；跳过 `http(s)://` 链接；跳过 `Logs/`、`Versions/`、`Memory-Archive/` 中的历史文件。
  4. `dupes`：原始资料按 SHA-256 查找内容完全相同的文件（跳过 `Versions/`）。
  5. `pending`：`pending-items.md` 与 `system-backlog.md` 的表格每行列数与表头一致；ID 符合 `T-NNN` / `S-NNN` 且不重复；截止列为 `YYYY-MM-DD`、`YYYY-MM-DD HH:mm`、`无` 或 `未知`。
  6. `due`：读取所有 `Semester-*/*/recall-tracker.md`，列出状态为“使用中”且“下次复习”≤ 今天的题，按课程分组，区分“今日到期”和“已逾期（附逾期天数）”。
  7. `empty`：列出空目录（跳过 `.git` 等隐藏目录）。
  8. `large`：列出大于 50 MB 的文件（仅提示，不视为错误）。
  9. `sync`：列出 `Notion-Inbox/` 中 `sync_status` 为 `pending` 的文件（模板文件除外）。
  10. `logs`：列出 `Logs/` 中状态仍为“进行中”且不是当天的工作时段。
- 输出：按检查项分节输出到终端，每节先写“通过”或“发现 N 项”，再逐条列出文件路径和原因；末尾给汇总行。发现问题时退出码为 1，否则为 0。
- 与其他流程的衔接：
  - 启动摘要（D-15）第 3 行“今日到期回忆题”可用 `--only due` 生成；第 6 行“对账差异”可用 `--only index` 生成。
  - 周日和月度维护按 C-02 运行全部检查。
- 需要修改的文件：新建 `scripts/audit.py`；`AGENTS.md`（文件规则第 20 条“不按课程资料规则重命名”的清单加入 `scripts/`；启动检查和维护节奏处注明可调用该脚本）；`system-guide.md`（目录结构加入 `scripts/`，并写一行用法）。
- 测试要求：在当前项目上运行一次完整检查并把输出摘要写入执行记录；如需构造异常样例验证检查逻辑，只能在项目目录之外的临时目录中进行，用完删除。
- 验收标准：脚本只用标准库；在当前项目上能运行完成；运行前后项目文件的修改时间不变（可对比运行前后的文件列表与哈希）；10 项检查都有输出；`AGENTS.md` 与 `system-guide.md` 已更新。

---

## 执行顺序（给 Codex）

1. 确认 `framework-decisions-2026-10-04.md` 的执行记录显示全部 11 组完成且总验收通过；否则停止并报告。
2. 保存 `AGENTS.md`、`system-guide.md` 的当前版本快照到 `Versions/`。
3. C-03：新建并测试 `scripts/audit.py`。
4. C-01、C-02：一次性修改 `AGENTS.md` 和 `system-guide.md`。
5. 运行一次 `python3 scripts/audit.py`，把结果摘要写入执行记录和当天日志；发现的问题只报告，不修复。
6. 逐条核对 C-01 至 C-03 的验收标准；把本文件移入 `Versions/framework-review/`。

---

## 执行记录

（尚无）

### 2026-10-05 00:35 前置与版本快照
- 第1份11组及D-01–D-18总验收通过，已归档只读。
- 修改前保存AGENTS与system-guide当日只读快照，SHA-256逐份一致。

### 2026-10-05 00:35 C-03：脚本建立与测试
- 新建 scripts/audit.py，仅Python 3标准库，10项只读检查，支持--today、--only；异常样例在项目外测试并删除。
- 当前项目完整体检：index／links／dupes／due／large／sync／logs通过；names 1、pending 2、empty 5，共8项，退出1。
- 具体发现：Writing Lab周文件缺NN；T-008截止“2026-11-09 前”、T-009“大一学年结束”；ECON／CALC／RWAC／FV与Semester-2为空。
- 全部文件列表、mtime_ns与SHA-256运行前后一致；10项输出齐全。已更新AGENTS与system-guide用法。验收通过；发现的数据问题按第5步只报告、不修复，退出1符合脚本约定。

### 2026-10-05 00:35 C-01：分类及内容规则
- AGENTS新增四分类表和写作原则；lecture每个要点附出处；错题连续3次掌握后标已稳定保留；master每条来源周与revision链接；guide补完整标准树。
- 项目仅新增非空脚本及快照；课程空目录清单与执行前一致，未预建学习文件。验收通过。

### 2026-10-05 00:35 C-02：维护节奏
- AGENTS及guide补课后、用户触发周日复盘、自然月首次完整启动自动体检、用户确认学期收尾四个时机；Notion学期归档须逐项同意。
- 本月首次完整启动已补做只读体检；摘要追加当日日志。四项触发与内容核对通过。

### 2026-10-05 00:35 总验收与归档
- C-01至C-03全部验收通过；体检8项发现列给用户决定，未自动修复。决定移入 Versions/framework-review/ 后封存只读。
