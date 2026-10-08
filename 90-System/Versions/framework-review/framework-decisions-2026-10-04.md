# 学习系统框架调试决定（供 Codex 执行）

- 创建日期：2026-10-04
- 来源：`framework-review-2026-10-04.md`（问题编号 P01–P17）
- 决定方式：用户逐条确认；本文件只记录用户已明确确定的结果。

## 给 Codex 的执行说明

1. 只执行本文件“已确定”部分中的决定；“待定”或未出现的问题不得自行实施。
2. 执行前先读 `AGENTS.md`；若某条决定与 `AGENTS.md` 冲突，以本文件为准，并在同一次任务中把 `AGENTS.md` 对应条款改为与本决定一致。
3. 移动、重命名或删除文件前先检查目标路径，不覆盖已有文件；每次移动或重命名都更新 `file-index.md`。
4. 不改变 Notion 数据库结构，除非某条决定明确授权。
5. 每条决定执行完后，按其“验收标准”自查，并在下方“执行记录”追加：日期、决定编号、实际改动的文件、验收结果。

---

## 已确定

### D-01 课程登记表 `courses.md`（对应 P02）

- 决定：在项目根目录新建 `courses.md`，作为唯一的课程登记表。新课程必须先登记，再建目录、出回忆题、同步 Notion。
- 命名规则：课程目录名与回忆题 ID 使用同一个短简称；简称只用大写字母和数字，不含连字符（回忆题 ID 本身用连字符分段，如 `CCH1-W03-RQ01`）。
- 中国文化课按科目分开登记：本学期只登记与“历史”对话（一）；下学期的（二）另起一条。研究性系列讲座（CCCC3001）和实践课（CCCCF002）属于跨学年学分要求，放入“非课程站点 / 跨学年要求”部分，不建课程目录。
- ITSTP：本学期课程 Financial Valuation 登记为 `FV`；ITSTP 项目层面资料（课程目录、选课通知、NeoSchool 手册）将在第 2 步移入 `Admin/ITSTP/`（具体迁移以第 2 步决定为准，本条不执行迁移）。
- `courses.md` 内容（Moodle ID 于 2026-10-04 从 Moodle “My Modules”页面读取）：

  课程表列：`简称 | 正式名 | 代码 | 学期 | 目录 | Moodle 课程 ID | Notion 课程页 | 备注`

  | 简称 | 正式名 | 代码 | 学期 | 目录 | Moodle 课程 ID | Notion 课程页 | 备注 |
  |---|---|---|---|---|---|---|---|
  | ECON | Introduction to Economics I | ECONF001 | S1 | `Semester-1/ECON/` | 160444 | 未建 | |
  | CALC | Calculus I | ECONF003 | S1 | `Semester-1/CALC/` | 160443 | 未建 | 2026-10-04 首次发现，此前项目无记录 |
  | RWAC | Reading and Writing in Academic Contexts | CELEN048 | S1 | `Semester-1/RWAC/` | 164931 | 未建 | |
  | CCH1 | 中国文化课 · 与“历史”对话（一） | CCCCF001 | S1 | `Semester-1/CCH1/` | 164774（中国文化课总站点） | 未建 | |
  | PE | 体育 | 未知 | S1 | `Semester-1/PE/` | 99429（仅公告站点） | 未建 | |
  | FV | ITSTP · Financial Valuation | 未知 | S1 | `Semester-1/FV/` | 无（使用 NeoSchool） | ITSTP 页：https://app.notion.com/p/3efd47655ea381a7b4bada5095682884 | Notion 现有页面名为 ITSTP，是否改名由第 5 步决定 |

  非课程站点 / 跨学年要求（只登记，用于来源追溯，不建课程目录、不出回忆题）：

  | 名称 | Moodle 课程 ID / 代码 | 备注 |
  |---|---|---|
  | CELE Year 1 (UNNC) (26-27) | 164753 | |
  | Digital Student (UNNC) (26-27) | 164703 | |
  | Faculty of Humanities and Social Sciences (UNNC) | 48642 | |
  | Sports Announcement (UNNC) | 99429 | 与 PE 共用 |
  | The Writing Lab@UNNC – Y1 (UNNC) | 125588 | Notion 已有“Writing Lab（学习支持）”分类页 |
  | Computer Psycho Union (CPU) Activities (UNNC) (26-27) | 170544 | |
  | 中国文化课研究性系列讲座 | CCCC3001 | 大一至大四秋季累计，至少 40 分 |
  | 中国文化课实践课（SPDPO） | CCCCF002 | 大一总分 ≥ 50，四类各 ≥ 10 |

- 待核对：用户不确定本学期是否还有 Moodle 尚未显示的专业课。在 `courses.md` 顶部注明“课程清单待与个人课表核对”，发现新课程时按本规则追加。
- 本条只新建 `courses.md`，不创建课程目录、不改名现有目录、不改 Notion（分别属于第 2 步和第 5 步）。
- 验收标准：`courses.md` 存在且包含以上两张表和顶部待核对说明；`AGENTS.md` 的“文件接收、分类与重命名”一节中加入“课程目录名和课程简称以 `courses.md` 为准”；回忆题 ID 规则处注明简称来自 `courses.md`。

### D-02 教学周口径 `academic-calendar.md`（对应 P03）

- 决定：所有课程的文件名 `weekXX`、回忆题 ID 中的 `W周数`、`Notion-Inbox` 的 `record_id` 和教学周字段，统一使用学校官方教学周，不使用各课程自己的周次编号。
- 课程自己的叫法（例如 ECON 的 “Lecture 1 … (Week 2)”、CALC 的 “Week 1 Functions”）写进文件名的 `short-topic`（如 `week03-lecture-01-l1-economic-principles.pdf`）或 `file-index.md` 的备注，不进入 `weekXX`。
- 在项目根目录新建 `academic-calendar.md`，包含：
  1. 顶部说明：口径为“2026-09-21 = Week 1，国庆假期周计为 Week 2”，状态为“待核实”；依据为《与“历史”对话（一）课程导引》第 3 页的教学周表，以及 Smart Scheduling 课表截图中的 `3–6,10–12` 与该导引 7 次讲授周次吻合（推断）；以后取得学校官方校历后再核对，届时更新状态。
  2. 2026 秋季教学周表（周一起始）：

     | 官方周 | 起止日期 | 备注 |
     |---|---|---|
     | Week 01 | 2026-09-21 – 09-27 | |
     | Week 02 | 2026-09-28 – 10-04 | 国庆假期 |
     | Week 03 | 2026-10-05 – 10-11 | |
     | Week 04 | 2026-10-12 – 10-18 | |
     | Week 05 | 2026-10-19 – 10-25 | |
     | Week 06 | 2026-10-26 – 11-01 | |
     | Week 07 | 2026-11-02 – 11-08 | |
     | Week 08 | 2026-11-09 – 11-15 | |
     | Week 09 | 2026-11-16 – 11-22 | |
     | Week 10 | 2026-11-23 – 11-29 | |
     | Week 11 | 2026-11-30 – 12-06 | |
     | Week 12 | 2026-12-07 – 12-13 | |
     | Week 13 | 2026-12-14 – 12-20 | |
     | Week 14 | 2026-12-21 – 12-27 | |
     | Week 15 | 2026-12-28 – 2027-01-03 | 期末考试周安排未知，不编造 |

  3. 课程周次换算表，列为 `课程 | 课程自身编号示例 | 对应官方周 | 依据 | 状态`。初始内容：
     - CCH1：与官方一致（导引 Week 03 = 10/5）；状态“已对应”。
     - ECON：Moodle 标 “Lecture 1 … (Week 2)”，Quiz 1 于 10-05 开放；对应官方周未知，状态“待首份资料核对”。
     - CALC：Moodle 标 “Week 1 Functions”；对应官方周未知，状态“待首份资料核对”。
     - RWAC、PE、FV：未知，状态“待核对”。
- 处理规则：收到某课程首份周资料时，根据实际上课日期把对应关系填入换算表；无法确定时按 `AGENTS.md` 规则放入 `Inbox/Needs-Review/` 并说明缺少什么信息。
- 本条不重命名任何现有文件（现有资料均为跨周文件，没有 `weekXX`；唯一例外 `week01-other-writing-lab-newsletter.pdf` 的处理由第 2 步决定）。
- 验收标准：`academic-calendar.md` 存在且包含上述三部分；`AGENTS.md` 第 13–14 条（分类顺序与文件名格式）注明“`weekXX` 为官方教学周，以 `academic-calendar.md` 为准，课程自身周次写入 short-topic 或备注”。

### D-03 掌握度三层分级（对应 P04）

- 决定：“掌握度”拆成三个层级，各用各的名称和取值，不再混用：

  | 层级 | 名称 | 取值 | 存放位置 | 判定方式 |
  |---|---|---|---|---|
  | 单题 | 题目掌握度 | 未掌握 / 模糊 / 掌握 | 各课程 recall-tracker（模板由第 4 步决定） | 每次批改时按 `AGENTS.md` 现有规则判定 |
  | 课程 × 周 | 本周掌握度 | 未掌握 / 模糊 / 掌握 / unknown | `Notion-Inbox/` 摘要 → Notion“📝 课后反馈”的掌握度字段 | 按下方汇总规则机械计算 |
  | 课程 | 课程状态 | 稳定 / 有风险 / 明显薄弱 | 每周复盘 | 周复盘时综合错题、recall 和 seminar 判断 |

- 本周掌握度汇总规则（取最弱部分）：
  1. 该课程该周的 recall 尚未作答 → `unknown`；
  2. 任一题为“未掌握” → `未掌握`；
  3. 否则任一题为“模糊” → `模糊`；
  4. 全部为“掌握” → `掌握`。
  只统计该周题目最近一次的判定结果；停用的题目不计入。
- 风险等级（`risk_level`）不单独判断，由最近一次周复盘的课程状态映射：稳定 → 低，有风险 → 中，明显薄弱 → 高；尚无周复盘时写 `unknown`。Notion 中的字段保留，不改数据库结构。
- 需要修改的文件：
  1. `Notion-Inbox/notion-feedback-template.md`：`mastery` 取值改为 `未掌握 | 模糊 | 掌握 | unknown`，并注明按汇总规则计算；`risk_level` 取值改为 `低 | 中 | 高 | unknown`，并注明由课程状态映射；删除 `stable | at-risk | weak` 写法。
  2. `AGENTS.md`：在“Active recall 与答案检查”中写明单题层定义；在“Notion 同步摘要”中写明本周掌握度汇总规则和风险等级映射；在“每周复盘与 master notes”第 4 条注明“课程状态”是课程层名称。
  3. `study-system-framework.md`：第 6 步（掌握度表）和 8.1.1 字段表与本决定保持一致（若第 3 步决定压缩该文件，以压缩后的版本为准，但仍须一致）。
- Notion 前置核对（只读）：执行前读取“📝 课后反馈”数据库（`collection://8cbf1aaf-9828-4ead-9860-f0cfe41c64c5`）中“掌握度”和“风险等级”字段的实际类型与选项值。如果选项与本决定不一致（例如是英文值或不同档位），停止修改模板，把实际选项报告给用户，等待用户决定是调整本地写法还是授权修改 Notion 字段；不得自行修改 Notion 数据库结构。
- 验收标准：三处文件中不再出现 `stable | at-risk | weak` 作为掌握度取值；三层名称在 `AGENTS.md`、模板和 framework 中一致；Notion 选项核对结果已记录在执行记录中。

### D-04 文件名不再带确认状态（对应 P06）

- 决定：文件名中不再使用 `（未）` / `（已）` 前缀。文件名一经确定不再因确认状态而修改；确认状态只记录在 `file-index.md` 的“确认状态”列（取值：`已确认` / `未确认`）。
- 新文件命名格式：`weekXX-type-NN-short-topic.ext`；跨周资料为 `type-short-topic.ext`（即原规则去掉状态前缀）。
- 现有 15 个文件的去前缀与迁移合并在 D-06 中一次完成，不单独改名两次。
- 启动检查中“扫描所有以 `（未）` 开头的文件”改为“读取 `file-index.md` 中确认状态为 `未确认` 的条目，并核对其路径存在”。
- 需要修改的文件：`AGENTS.md`（文件接收、分类与重命名第 2、6、8、9、10、14 条及启动检查描述）、`收到的文件/README.md`、`study-system-framework.md` 第 5 节、`file-index.md` 表头说明。
- 验收标准：项目中（`Logs/` 历史日志与本决定文件、`framework-review-2026-10-04.md` 除外）不再有文件名以 `（未）` 或 `（已）` 开头；`AGENTS.md` 与 README 中不再要求改名确认。

### D-05 确认环节只用于判断不了的文件（对应 P07）

- 决定：
  1. 文件读取后，若课程（已在 `courses.md` 登记或属于非课程站点表）、官方教学周（按 `academic-calendar.md`；跨周资料不需要周次）和资料类型都能从内容明确判断，归档即记为 `已确认`。仍须按现有要求向用户提供详细摘要和保存位置；用户提出异议时再修改，并在 `file-index.md` 备注中记录修改。
  2. 任一项无法可靠判断时，放入 `Inbox/Needs-Review/`，记为 `未确认`，说明缺少什么信息，等待用户确认后再归档。
  3. 资料确认与任务进度彻底分开：资料状态只在 `file-index.md`；文件内的任务（报名、阅读、出席、提交等）只在 `pending-items.md` 和 Notion 中跟踪。用户对任务的反馈只更新任务，不影响资料状态，反之亦然。
- 删除 `AGENTS.md` 文件规则第 8 条中关于“做完了／已完成／确认／可以／还没做”的语义解析，改写为上述三点；`study-system-framework.md` 5.3 节、`guide.md` 第 2 步同类描述一并删除或改写（若第 3 步决定归档 guide.md，则只需在归档时不再维护）。
- 现有两份未确认文件（中国文化课学业指南、《与“历史”对话（一）》课程导引）：内容可明确判断，按本决定记为 `已确认`，在 `file-index.md` 备注写“2026-10-04 按 D-05 规则改为已确认，摘要已于对话中向用户说明”；关闭 `pending-items.md` 中“确认 2026-09-30 归档资料中剩余 2 份文件”一项。
- 验收标准：`AGENTS.md` 中不再存在依据用户措辞推断确认的规则；`file-index.md` 中无 `未确认` 条目（除非 Needs-Review 中有新文件）；上述 pending 项已移入已完成区。

### D-06 目录重组与 `Admin/`（对应 P08）

- 决定：新建顶层目录 `Admin/`，存放学校事务、学院、学习支持和项目层面的非课程资料；`Pre-Arrival/` 取消。课程资料按 `courses.md` 的简称放在 `Semester-1/<简称>/`。`Inbox/Needs-Review/` 只放无法判断归属的文件。
- 新建目录：`Admin/Registry/`、`Admin/Safety/`、`Admin/FHSS/`、`Admin/Writing-Lab/`、`Admin/ITSTP/`、`Admin/Chinese-Culture/`；`Semester-1/ECON/`、`Semester-1/CALC/`、`Semester-1/RWAC/`、`Semester-1/CCH1/Guides/`、`Semester-1/PE/Guides/`、`Semester-1/FV/`。
- 文件迁移表（同时按 D-04 去掉前缀；内容不变）：

  | # | 原路径 | 新路径 |
  |---|---|---|
  | 1 | `Pre-Arrival/Student-Registry/Guides/（已）other-student-status-and-graduation-policy-2026.pdf` | `Admin/Registry/other-student-status-and-graduation-policy-2026.pdf` |
  | 2 | `Pre-Arrival/Student-Registry/Guides/（已）other-chsi-student-record-check-guide-2026.pdf` | `Admin/Registry/other-chsi-student-record-check-guide-2026.pdf` |
  | 3 | `Pre-Arrival/Student-Registry/Guides/（已）other-moe-sino-foreign-registration-guide-2026.pdf` | `Admin/Registry/other-moe-sino-foreign-registration-guide-2026.pdf` |
  | 4 | `Pre-Arrival/UNNC-Safety/Guides/（已）other-unnc-safety-handbook-2026.pdf` | `Admin/Safety/other-unnc-safety-handbook-2026.pdf` |
  | 5 | `Pre-Arrival/FHSS/Guides/（已）other-fhss-email-policy-2026.pdf` | `Admin/FHSS/other-fhss-email-policy-2026.pdf` |
  | 6 | `Semester-1/FHSS/Events/（已）other-health-talk-sports-injury-2026-10-17.png` | `Admin/FHSS/other-health-talk-sports-injury-2026-10-17.png` |
  | 7 | `Inbox/Needs-Review/（已）week01-other-writing-lab-newsletter.pdf` | `Admin/Writing-Lab/week03-other-writing-lab-newsletter.pdf`（通讯自称 “WK1 5 Oct”，按 D-02 官方周为 week03，备注写明） |
  | 8 | `Semester-1/ITSTP/Guides/（已）course-guide-itstp-autumn-2026.docx` | `Admin/ITSTP/course-guide-itstp-autumn-2026.docx` |
  | 9 | `Semester-1/ITSTP/Guides/（已）course-guide-itstp-course-catalog-autumn-2026.pdf` | `Admin/ITSTP/course-guide-itstp-course-catalog-autumn-2026.pdf` |
  | 10 | `Semester-1/ITSTP/Guides/（已）course-guide-neoschool-student-manual-v5.pdf` | `Admin/ITSTP/course-guide-neoschool-student-manual-v5.pdf` |
  | 11 | `Pre-Arrival/Chinese-Culture-Course/Guides/（已）course-guide-chinese-culture-practice-course-points-2026.pdf` | `Admin/Chinese-Culture/course-guide-chinese-culture-practice-course-points-2026.pdf` |
  | 12 | `Semester-1/Chinese-Culture-Course/Guides/（未）course-guide-chinese-culture-academic-2026.pdf` | `Admin/Chinese-Culture/course-guide-chinese-culture-academic-2026.pdf`（状态按 D-05 改为已确认） |
  | 13 | `Semester-1/Chinese-Culture-Course/Guides/（未）course-guide-dialogue-with-history-1-2026.pdf` | `Semester-1/CCH1/Guides/course-guide-dialogue-with-history-1-2026.pdf`（状态按 D-05 改为已确认） |
  | 14 | `Semester-1/Chinese-Culture-Course/Timetable/（已）other-theory-module1-timetable-2026-10-08.png` | `Semester-1/CCH1/Guides/other-theory-module1-timetable-2026-10-08.png` |
  | 15 | `Semester-1/Physical-Education/Guides/（已）course-guide-pe-induction-2026-27-s1.pdf` | `Semester-1/PE/Guides/course-guide-pe-induction-2026-27-s1.pdf` |

- 执行要求：
  1. 移动前计算每个文件的 SHA-256，移动后复核一致；目标已存在时停止并报告，不覆盖。
  2. `file-index.md`：每个文件更新“新路径”和“确认状态”，备注追加“2026-10-04 按 D-06 迁移，原路径 …”；保留原文件名列。
  3. 迁移完成并确认为空后，删除以下空目录（含其中的 `.DS_Store`）：`Pre-Arrival/`、`Semester-1/FHSS/`、`Semester-1/ITSTP/`、`Semester-1/Chinese-Culture-Course/`、`Semester-1/Physical-Education/`。目录中若还有未列出的文件，停止删除并报告。
  4. 同步更新引用旧路径的本地文件：`pending-items.md`、`Notion-Inbox/` 下各摘要文件（只改本地路径文字；其 `sync_status` 如因此与 Notion 不一致，改为 `pending` 并在备注写明原因）、`study-system-framework.md` 第 4 节目录树、`AGENTS.md` 第 13 条（增加 `Admin/` 的用途说明）、`Inbox/README.md`。
  5. 不修改 `Logs/` 中的历史日志（历史记录保留原路径）。
  6. Notion 页面中引用旧路径的内容（Writing Lab 4 个活动页、10 个作业页说明、ITSTP 课程页）本条不处理，由第 5 步决定是否更新。
- 验收标准：15 个文件均在新路径且哈希与迁移前一致；`file-index.md` 15 条路径全部存在；上述 5 个旧目录不存在；`pending-items.md` 与 `Notion-Inbox/` 中不再引用不存在的本地路径。

### D-07 删除根目录 `Mistakes/` 与 `tmp/`（对应 P17）

- 决定：
  1. 删除根目录 `Mistakes/`（当前为空目录）。错题只记在各课程目录的 `mistakes.md`。
  2. 删除 `tmp/`（含 `tmp/pdfs/` 下 2026-09-21 至 09-22 审阅 PDF 时渲染的页面图片，约 6.5 MB，均可从原 PDF 重新生成，未登记在 `file-index.md`）。
  3. 新增规则：处理资料时产生的临时文件（渲染图片、提取文本、草稿 JSON 等）一律放在项目目录之外，用完即删，不进入项目。
- 执行要求：删除前列出两个目录的文件清单并确认 `Mistakes/` 为空、`tmp/` 中只有图片和 `.DS_Store`；若发现其他类型文件，停止并报告。
- 需要修改的文件：`AGENTS.md`（加入临时文件规则；删除对根目录 `Mistakes/` 的引用，如有）、`study-system-framework.md` 第 4 节目录树、`guide.md` 中的目录示例（若第 3 步决定归档 guide.md，则不必修改）。
- 验收标准：`Mistakes/` 与 `tmp/` 不存在；`AGENTS.md` 含临时文件规则。

### D-08 规则文件合并与版本文件夹 `Versions/`（对应 P09）

- 决定：
  1. `AGENTS.md` 是唯一的规则来源，只写 AI 必须遵守的规则。
  2. `guide.md` 与 `study-system-framework.md` 合并为一份面向人的说明文件 `system-guide.md`（项目根目录）。内容只保留：系统目的与三方分工、设计理由、目录结构、主要流程图、各文件的作用、guide.md 中的“附录：指令速查表”和“一个普通学习周”表。不重复抄写规则条文，涉及规则处写“见 `AGENTS.md` 某节”。开头注明“规则以 `AGENTS.md` 为准；本文件与其冲突时以 `AGENTS.md` 为准”。篇幅目标：不超过原两份文件合计的三分之一。
  3. 新建顶层目录 `Versions/`，按文件分子文件夹保存过时版本，文件名带日期：
     - `Versions/AGENTS/AGENTS-YYYY-MM-DD.md`
     - `Versions/guide/guide-YYYY-MM-DD.md`
     - `Versions/framework/study-system-framework-YYYY-MM-DD.md`
     - `Versions/system-guide/system-guide-YYYY-MM-DD.md`
     - `Versions/framework-review/`（存放本次审查文件与决定文件，见第 5 点）
     同一天保存多个版本时追加 `-2`、`-3`。
  4. 以后修改 `AGENTS.md` 或 `system-guide.md` 之前，先把当前版本复制进对应子文件夹；`Versions/` 中的文件只读，不再修改。
  5. 本次执行开始时，先保存 `Versions/AGENTS/AGENTS-2026-10-04.md`、`Versions/guide/guide-2026-10-04.md`、`Versions/framework/study-system-framework-2026-10-04.md`（均为执行前原样）；合并完成后删除根目录的 `guide.md` 与 `study-system-framework.md`。全部决定执行完毕后，把 `framework-review-2026-10-04.md` 和本文件移入 `Versions/framework-review/`。
  6. 项目外的 `/Users/provest/Downloads/study-workflow-spec.yaml`（0.3 版工作流规范）已被 `AGENTS.md` 取代：复制一份到 `Versions/spec/study-workflow-spec-0.3.yaml` 留档，不删除原文件，以后不再维护。
  7. 长期偏好与规则只写在 `AGENTS.md`；AI 工具自带的记忆（如 `~/.codex/memories/`）不作为规则来源。`AGENTS.md` 基本规则第 10 条已包含“摘要详而不冗”，无需再从工具记忆中迁移。
  8. `Memory-Archive/` 保持原位不动。
- 需要同步修改：`AGENTS.md` 中提到 `guide.md`、`study-system-framework.md` 的地方改为 `system-guide.md`；`AGENTS.md` 文件规则第 20 条（不按课程规则重命名的文件）加入 `system-guide.md`、`Versions/`、`courses.md`、`academic-calendar.md`、`system-backlog.md`、`pending-archive.md`、`notes/`。
- 验收标准：根目录只剩 `AGENTS.md` 和 `system-guide.md` 两份规则／说明文件；`Versions/` 三个原版本快照存在且与执行前内容一致；`system-guide.md` 中没有与 `AGENTS.md` 矛盾的规则表述。

### D-09 规则改为工具中立（对应 P10）

- 决定：规则和说明中不再写死具体工具名，统一称“AI”（例如“AI 负责读取项目资料……”）。
- 工具专属的操作移入 `AGENTS.md` 末尾新增的“工具适配”一节，写明“所用 AI 工具支持时执行，不支持则跳过”。目前包括：对话按日期命名（原“系统使用原则”第 9 条）。
- 修改范围：`AGENTS.md`、`system-guide.md`、`收到的文件/README.md`、`Logs/README.md`、`Inbox/README.md`、`Notion-Inbox/notion-feedback-template.md`。不修改 `Logs/` 历史日志、`Memory-Archive/`、`Versions/` 中的文件。
- 验收标准：上述修改范围内的文件不再出现 “Codex”（文件名或历史引用除外）；“工具适配”一节存在。

### D-10 待办拆分与表格化（对应 P11）

- 决定：待办拆成四个文件：
  1. `pending-items.md`：只放当前未完成的事务和学习待办，一条一行的表格：
     `ID | 事项 | 类型 | 截止 | 下一步 | 详情`
     - ID 格式 `T-001` 起递增，创建后不改号、不复用。
     - 类型：`事务` / `学习`。
     - 截止：精确到日期时间时写 `YYYY-MM-DD HH:mm`，无则写 `无`，未知写 `未知`。
     - 下一步：一句话写最具体的下一个动作。
     - 详情：链接到 `notes/pending-details.md#T-xxx`，没有详情可留空。
  2. `system-backlog.md`：系统开发和调试事项（如 Moodle 同步），同样的表格，ID 用 `S-001` 起。
  3. `notes/pending-details.md`：每个 ID 一个小节，存放核实经过、证据来源、规则细节等长文本。
  4. `pending-archive.md`：已完成或已取消的事项，表格列为 `ID | 事项 | 结果 | 完成日期`。每周复盘时（或每次结束自动化时）把已完成事项从前两个文件移过来。
- 现有内容迁移：
  - 现有 14 项待处理按下表处理；长段文字移入 `notes/pending-details.md` 对应 ID 小节，压缩时按 D-12 的标注规则处理免责语句，但不得删除日期、链接、规则条件、未知项等事实信息。

    | 原事项 | 去向 |
    |---|---|
    | RWAC Diagnostic Writing | pending，学习，截止 2026-10-09 09:00 |
    | Introduction to Economics I Quiz 1 | pending，学习，截止 2026-10-15 18:00 |
    | 2026-09-30 归档资料剩余 2 份确认 | 按 D-05 关闭，移入 archive |
    | 中国文化课理论课参加（10-08 14:00–15:30 PB-329+） | pending，学习 |
    | 体育实践课选课（10-21 13:00 至 10-22 17:00） | pending，事务 |
    | 体育理论课出勤（10-19 至 10-23） | pending，事务 |
    | 体质健康测试 | pending，事务 |
    | FHSS 本科生手册与声明（11-09 前） | pending，事务 |
    | 实践课 SPDPO 分类学分核对 | pending，事务，截止“大一学年结束” |
    | Moodle → 本地 → Notion 第一阶段 | system-backlog（是否暂停由 P15 决定） |
    | ITSTP 9-28 说明会回放／资料核实 | pending，事务 |
    | ITSTP 10-17 开课、10-26 23:59 冻结 | pending，学习 |
    | NeoSchool 设备与签到 | pending，事务 |
    | 长期通知机制 | 按 D-13 关闭，移入 archive |

  - 现有“已完成”区全部移入 `pending-archive.md`。
  - 删除 `pending-items.md` 末尾“最近工作时段交接”一节（交接信息属于日志）。
- 规则修改：`AGENTS.md` 文件规则第 4 条及启动检查、结束日志相关条款改为引用这四个文件；启动检查汇报 `pending-items.md` 全部条目和 `system-backlog.md` 条目数。
- 验收标准：`pending-items.md` 中每条只占表格一行；四个文件均存在；原 14 项与已完成区的每一项都能在新文件中找到去向；没有事实信息丢失。

### D-11 日志精简、只追加与自动中断（对应 P12）

- 决定：
  1. 每个工作时段的日志格式：

     ```markdown
     ## HH:MM 工作时段
     - 状态：进行中 / 已结束 / 中断 ｜ 开始：YYYY-MM-DD HH:mm ｜ 结束：YYYY-MM-DD HH:mm 或 未记录
     - 目标：
     - 完成：
     - 改动文件：
     - 遗留：（新增或关闭的待办 ID；无则写“无”）
     - 下一步（未完成）：
     ```

     启动检查摘要写在“完成”里，使用 D-15 规定的固定格式。
  2. 日志只追加，不删除、不修改已有内容。需要更正时，在文件末尾追加 `### 更正（HH:MM）`，说明更正哪一段、原因和正确内容。
  3. 启动时若发现最近一个时段状态仍为“进行中”，先在该日志末尾追加更正，标记为“中断”，结束时间写“未记录”，再开始新时段。
  4. 每段日志控制在 15 行以内；细节留在 `pending-items.md`、`notes/` 或课程文件中，日志只写结果并给出链接。
- 修补今天的日志（只追加，不改原文）：在 `Logs/2026-10-04.md` 末尾追加一条 `### 更正`，内容包括：
  - 18:03 时段和 19:09:10 时段状态改记为“中断”，结束时间“未记录”；
  - 18:12–19:04 之间的工作记录在 19:09 时段删除“混入记录”时丢失。据 `pending-items.md` 已完成区可知，这段时间完成了：Writing Lab 通讯确认（18:12）、体育引导确认（18:49）、FHSS 海报确认（18:53）、教育部平台信息确认办理及指南确认（19:02–19:04），并新增了 RWAC Diagnostic Writing 和体质健康测试两项待办。原始日志无法恢复。
  - 本次框架审查与决定文件的生成（`framework-review-2026-10-04.md`、`framework-decisions-2026-10-04.md`），由用户在 Claude Code 对话中完成，未执行启动检查。
- 需要修改的文件：`AGENTS.md`“自动化启动与结束日志”一节第 4、8、9 条；`Logs/README.md`。
- 验收标准：`AGENTS.md` 中日志字段为上述 5 项；包含只追加和自动中断规则；`Logs/2026-10-04.md` 原有内容未被修改，末尾有更正条目。

### D-12 标注只在例外时使用（对应 P13）

- 决定：在 `AGENTS.md` 基本规则中增加一条：
  - 记录中的事实默认来自 AI 实际读取的文件／页面，不需要额外说明“已读取”“已核验”。
  - 只在以下情况加简短标签：`【推断】`（AI 推断，未见原文）、`【待核实】`（信息不完整或来源冲突）、`【用户告知】`（来自用户口头反馈，AI 未读到原始页面）。
  - 不再使用“未独立核验”“不能推定”“本次未修改外部页面”等长句；未改动的东西不写。
- 适用范围：新写的待办、日志、摘要、Notion 内容；D-10 迁移现有待办时一并压缩。`Logs/` 历史日志不改。
- 验收标准：`AGENTS.md` 含上述规则；迁移后的 `pending-items.md` 不含上述长句。

### D-13 长期通知并入 Notion 作业表（对应 P16）

- 决定：不另建“长期通知机制”。学校通知中需要行动的事项，统一作为记录进入 Notion“学生计划 → 作业与截止日期”表；本地对应的待办进入 `pending-items.md`（事务或学习类型）。
- 区分作业、考试、活动、事务的“类型”字段：按 D-17 第 5 项处理（用户已授权在没有可用字段时新增）。
- 关闭原待办“继续完善长期通知在 Notion 中持续发挥作用的机制”，移入 `pending-archive.md`，结果写“按 D-13 并入作业表”。
- `Notion-Inbox/writing-lab-week01-2026-activities.md` 中 Writing Lab 4 个页面的路径更新仍为 pending，由第 5 步决定。
- 验收标准：该待办已归档；“类型”字段按 D-17 第 5 项处理完毕。

### D-14 回忆题记录与作答保存（对应 P01）

- 决定：
  1. 每门课在课程根目录建 `recall-tracker.md`（如 `Semester-1/ECON/recall-tracker.md`），在该课程第一次出回忆题时创建。一题一行：

     `ID | 题干（简短） | 来源周 | 掌握度 | 连续正确 | 最近复习 | 下次复习 | 状态`

     - ID 按 `AGENTS.md` 现有规则：`简称-W官方周-RQ序号`，简称来自 `courses.md`，周次为官方教学周（D-02）。
     - 掌握度为单题层取值：未掌握 / 模糊 / 掌握（D-03）；尚未作答写 `未作答`。
     - 下次复习按 `AGENTS.md` 现有间隔规则计算（未掌握 1 天、模糊 3 天、掌握 7 天，连续第二次掌握 14 天、第三次及以后 30 天）；未作答的题下次复习写出题当天。
     - 状态：`使用中` / `停用`。停用题保留原行和原 ID。
     - 题目完整原文写在当周 `revision.md` 的 Active recall 部分，tracker 只写简短题干。
  2. 用户的作答保存在 `Semester-1/<简称>/WeekXX/recall-answers.md`（WeekXX 为该题的来源周）。按日期分节，每题记录：ID、用户原始回答（原样保存，不修改）、判定（正确 / 部分正确 / 错误）、缺漏或误解（简短）。复习旧周题目时，作答追加到该题来源周的文件中。
  3. 每次批改后，同时更新 tracker 对应行和 `recall-answers.md`；有实质性错误时再按现有规则更新 `mistakes.md`。
- 需要修改的文件：`AGENTS.md`“Active recall 与答案检查”一节加入上述存放位置与字段；“每次处理 lecture”第 4 条注明题目同时登记到 tracker；在 `system-guide.md` 的目录结构中加入这两个文件。
- 不预先为各课程创建空 tracker，只在 `system-guide.md` 中给出表头模板。
- 验收标准：`AGENTS.md` 写明两个文件的位置、字段和更新时机；`system-guide.md` 含模板。

### D-15 启动检查的固定摘要格式（对应 P14）

- 决定：保留完整检查与精简检查的区分；启动状态摘要固定为以下 7 行，每行一句，没有内容写“无”，不展开解释：

  ```text
  1. 新文件：
  2. 未确认文件：（读 file-index.md 中“未确认”条目）
  3. 今日到期回忆题：（汇总各课程 recall-tracker.md 中下次复习 ≤ 今天且状态为使用中的题，按课程列数量和 ID）
  4. 7 天内截止：（pending-items.md 中截止在 7 天内的事项，含 ID 和截止时间）
  5. 其他待办：（pending-items.md 其余条数；system-backlog.md 条数）
  6. 对账差异：（file-index.md 与实际文件不一致之处）
  7. 建议优先：（最多 3 项）
  ```

- 完整检查额外步骤不变：读取最近一个已结束或中断的日志时段；按 D-11 处理未关闭的时段。精简检查只建立新时段并输出第 3、4 行。
- 需要修改的文件：`AGENTS.md` 文件规则第 2、3 条及“自动化启动与结束日志”第 3 条。
- 验收标准：`AGENTS.md` 中启动摘要格式为上述 7 行；第 2 行的数据来源为 `file-index.md`（与 D-04 一致）。

### D-16 用 ECON 第一份真实 lecture 做完整演练（对应 P05）

- 决定：不做样本或测试数据演练。收到 ECON 官方 Week 03 的第一份 lecture 时，按新规则完整跑一遍闭环，作为系统的首次实战验证：
  1. 文件进入 `收到的文件/` → 按 D-04、D-05 归档到 `Semester-1/ECON/Week03/`，登记 `file-index.md`，填写 `academic-calendar.md` 中 ECON 的周次换算；
  2. 生成 `Semester-1/ECON/Week03/revision.md` 和 5–10 道回忆题，题目登记到新建的 `Semester-1/ECON/recall-tracker.md`（D-14）；
  3. 用户闭卷作答 → 批改，作答写入 `Week03/recall-answers.md`，更新 tracker；
  4. 有实质性错误时更新 `Semester-1/ECON/mistakes.md`；
  5. 生成 `Notion-Inbox/` 中 `record_id` 为 `ECON-W03` 的摘要（D-03 的取值规则）；
  6. 按记录 ID 查询后写入 Notion“📝 课后反馈”，课程关联 ECON 课程页；有实质性错误时同步“🎯 弱项”；回读核对后改为 `synced`。
- 演练中发现的任何规则冲突、字段不匹配或操作卡顿，记录为 `system-backlog.md` 的新条目，不在演练过程中临时改规则；演练结束后集中修订（对应调试顺序第 6 步）。
- 本条现在不执行任何操作，只需在 `system-backlog.md` 中新建条目“ECON Week03 首次完整闭环演练”，触发条件为“收到 ECON 第一份 lecture”，步骤链接到本决定。
- 验收标准：`system-backlog.md` 中存在该条目。

### D-17 Notion 调整（用户已逐项授权）

以下写入均须遵守：写入前先查重或读取现状；只改本条列出的内容，不改其他字段、视图和关系；写入后逐项回读核对；先更新本地 `Notion-Inbox/` 摘要（`pending`），核对成功后改为 `synced`；失败时保留 `pending` 并记入 `system-backlog.md`。

1. **新建 5 个课程页**：在课程数据库（`collection://febd4765-5ea3-8331-8e51-8712968fb9a4`）新建 ECON、CALC、RWAC、CCH1、PE 五页。名称用 `courses.md` 的正式名（可在后面括号加简称），课程代码按 `courses.md` 填写，未知留空。先按名称和代码查重，已存在则不新建。完成后把各页链接回填到 `courses.md` 的“Notion 课程页”列。
2. **ITSTP 课程页改名**：将 https://app.notion.com/p/3efd47655ea381a7b4bada5095682884 改名为“Financial Valuation（ITSTP）”；已关联的 5 条任务及其状态不变；`courses.md` 中 FV 行备注改为“Notion 页已改名”。
3. **更新 Notion 中的旧本地路径**：D-06 迁移完成后，将以下页面正文中的本地文件路径改为新路径，并把“（未）”“待确认”等资料确认状态文字改为与 `file-index.md` 一致；其他内容和属性不动：
   - Writing Lab 4 个活动页（链接见 `Notion-Inbox/writing-lab-week01-2026-activities.md`）；
   - 10 条作业页说明（见 `Notion-Inbox/task-page-descriptions-2026-10-04.md`）；
   - ITSTP / FV 课程页正文中的本地资料入口（`Semester-1/ITSTP/` → `Admin/ITSTP/` 与 `Semester-1/FV/`）。
   完成后把对应本地摘要文件中的路径同步更新并改为 `synced`。
4. **说明会任务**：原“参加 9/28 课程说明会”任务保持原样不动（历史记录）。在作业表（`collection://c4ed4765-5ea3-834f-9dc2-8739d683ce21`）新建一条“核实 ITSTP 说明会回放或资料”，关联 FV 课程页，不设截止日期，正文简述：用户未参加 2026-09-28 16:00–17:00 的说明会，课程咨询群内搜索未找到资料，需从官方通知或平台核实是否有回放、资料或补看要求。与本地 `pending-items.md` 中对应条目互相注明。
5. **“类型”字段**：先读取作业表结构。若已有可区分作业类型的单选字段，直接使用，不新增；若没有，新增一个单选字段“类型”，选项为 `作业`、`考试`、`活动`、`事务`，这是本次唯一允许的数据库结构改动。然后为现有记录填写类型：Quiz1 → 考试；Writing Lab 4 条 → 活动；ITSTP 5 条及第 4 项新建任务 → 事务；其他记录能明确判断的按内容填，判断不了的留空并在执行记录中列出。
6. **补全课程关联**：第 1 项完成后，Quiz1 关联 ECON 课程页；作业表中其他课程关联为空、但能从名称或正文明确判断课程的记录，补上关联；判断不了的不填，在执行记录中列出，交用户决定。
- 验收标准：6 项均已回读核对；`courses.md` 的 Notion 列已全部填写；`Notion-Inbox/` 下相关摘要全部为 `synced`（模板文件除外）；执行记录中列出所有“判断不了”的记录。

### D-18 Moodle 自动同步暂停一周（对应 P15）

- 决定：Moodle → 本地 → Notion 自动同步暂停一周，复查日期为 **2026-10-11**。这一周内 Moodle 资料由用户手动下载后放入 `收到的文件/`，AI 按正常流程处理；从 Moodle 获取的资料仍在 `source-index.md` 登记来源（课程 ID、资源链接、内容哈希）。
- 在 `system-backlog.md` 中，“Moodle → 本地 → Notion 第一阶段”条目状态写“暂缓”，下一步写“2026-10-11 复查：根据第一周手动处理的资料形式（PDF / PPT / 网页）决定是否继续及实施范围”，并把 2026-10-11 写入截止列。
- 本次不修改 `source-index.md` 的结构。
- 验收标准：`system-backlog.md` 中该条目为暂缓状态，复查日期为 2026-10-11。

---

## 执行顺序（给 Codex）

全部 18 条决定已经确定。请在一次工作时段内按以下顺序执行；每完成一组就在下方“执行记录”追加记录。任何一步验收不通过，停止后续步骤并向用户报告。

1. 建立工作时段日志（按现行 `AGENTS.md` 规则；本次不做启动检查中的文件处理）。
2. **先保存版本快照**（D-08 第 5 点）：`AGENTS.md`、`guide.md`、`study-system-framework.md` 原样复制进 `Versions/` 对应子文件夹；复制 `study-workflow-spec.yaml`（D-08 第 6 点）。在此之前不得修改这三份文件。
3. 新建登记文件：D-01 `courses.md`、D-02 `academic-calendar.md`。
4. 结构调整：D-06（含 D-04 去前缀与 D-05 的两份文件改为已确认）、D-07 删除 `Mistakes/` 与 `tmp/`。
5. 待办重组：D-10、D-12、D-13（本地部分）、D-16 与 D-18 的 backlog 条目。
6. Notion 只读核对：D-03 的字段选项。若不一致，跳过第 7 步中与掌握度模板相关的部分，并报告用户。
7. 规则与说明重写：在快照基础上修改 `AGENTS.md`，一次纳入 D-01–D-05、D-07–D-15 的全部规则改动；修改 `Notion-Inbox/notion-feedback-template.md`（D-03）；合并生成 `system-guide.md`（D-08），删除根目录 `guide.md` 与 `study-system-framework.md`；更新各 README（D-04、D-09、D-11）。
8. 修补今天的日志：按 D-11 在 `Logs/2026-10-04.md` 末尾追加更正。
9. Notion 写入：D-17 第 1 → 2 → 5 → 4 → 6 → 3 项。
10. 总验收：逐条核对 D-01 至 D-18 的验收标准，结果写入执行记录。
11. 收尾：结束本工作时段日志；把 `framework-review-2026-10-04.md` 和本文件移入 `Versions/framework-review/`。

---

## 执行记录

（尚无）

### 2026-10-04 20:00 第 1 组：建立工作时段
- 改动：`Logs/2026-10-04.md`；对话命名为 `2026-10-04-4`。
- 验收：通过；新增工作时段，旧日志保留，采用当日精简启动，未处理学习资料。

### 2026-10-04 20:00 第 2 组：版本快照（D-08.5–6）
- 改动：`Versions/` 的 4 份快照；Downloads 原文件保留。
- 验收：通过；快照逐份比对哈希，三份根目录规则／说明尚未修改。
  - `Versions/AGENTS/AGENTS-2026-10-04.md`：SHA-256 `1219967a415e05697bf010b60215ba5c2f91a4236dd05772663b0c669ed22b44`；与原版一致，只读。
  - `Versions/guide/guide-2026-10-04.md`：SHA-256 `b445bdd8f73436b053d47255a70cf0a532d89201001895876df2b591bda4fe52`；与原版一致，只读。
  - `Versions/framework/study-system-framework-2026-10-04.md`：SHA-256 `ceccbbf0b9d180a95ca0ad20112b5262cbff117bc1660048a0677ce226234349`；与原版一致，只读。
  - `Versions/spec/study-workflow-spec-0.3.yaml`：SHA-256 `f11e2ed05cd330e3803e77720e53b54fd7c8c1064700a957f48375dda9eba56b`；与原版一致，只读。

### 2026-10-04 20:02 第 3 组：登记文件（D-01、D-02）
- 改动：`courses.md`、`academic-calendar.md`。
- 验收：本组文件内容通过；课程 6 条和非课程／跨学年 8 条、顶部说明、15 周日期表及 6 门课换算状态齐全。
- 检查说明：首次脚本按单元格而非表格行计数导致 AssertionError；已修正计数方法并重新只读检查，文件本身符合要求。
- 分阶段验收：执行顺序第 7 组统一修改 AGENTS.md，D-01／D-02 规则条款留待该组和总验收，不提前记为完成。

### 2026-10-04 20:03 第 4 组：结构调整（D-04–D-07）
- 改动：15 份资料路径、`file-index.md`、`Inbox/README.md`、`pending-items.md`, `Notion-Inbox/itstp-course-and-task-view.md`, `Notion-Inbox/task-page-descriptions-2026-10-04.md`, `Notion-Inbox/writing-lab-week01-2026-activities.md`；创建 Admin/ 和课程目录；删除 5 个旧目录及 Mistakes/、tmp/。
- 删除前检查：Mistakes/ 为空；tmp/ 仅 44 个图片／.DS_Store 文件，清单已输出；旧目录无未列出文件。
- 验收：本组物理结构通过；{'迁移哈希15': True, '索引路径15': True, '旧目录删除': True, '临时目录删除': True, '无未确认索引': True, '新资料无前缀': True, '本地摘要无旧路径': True}。
- 分阶段验收：AGENTS.md、说明文件中的新规则及目录树按执行顺序第 7 组统一改写；D-05 待办关闭在第 5 组完成。

### 2026-10-04 20:06 第 5 组：待办重组（D-10、D-12、D-13 本地、D-16、D-18）
- 改动：`pending-items.md`、`system-backlog.md`、`notes/pending-details.md`、`pending-archive.md`。
- 迁移：原 14 项 → 11 项当前待办、S-001 暂缓、2 项关闭；原已完成 25 项全部归档并保留详情；新增 S-002 真实 lecture 触发演练。
- 验收：通过；{'原14项去向': True, '已完成区保留': True, '详情齐全': True, '网址保留': True, '数字日期保留': True, '当前一项一行': True, 'D16D18存在': True}。
- 后续依赖：D-13 类型字段在第 9 组；D-12 规则在第 7 组；未启动 D-16 演练或 Moodle 同步。

### 2026-10-04 20:07 第 6 组：Notion 只读核对（D-03）
- 实际类型与选项：掌握度 select = `稳定 / 有风险 / 明显薄弱 / 未知`；风险等级 select = `低 / 中 / 高 / 未知`。
- 验收：不通过；掌握度档位及 unknown 写法与 D-03 不一致。
- 处理：按本轮用户“任一验收不通过就停下来”要求停止，不继续第 7–11 组；未修改 Notion 字段或反馈模板。
- 交接文件：`system-backlog.md` 新增 S-003；`notes/pending-details.md#S-003`；`Logs/2026-10-04.md` 追加结束记录。
- 未完成：第 7 组规则／说明统一、第 8 组历史日志更正、第 9 组 Notion 写入、第 10 组总验收、第 11 组最终归档。前 3 组中的 D-01／D-02 规则验收和第 4 组中的相关规则验收仍待完成，不标为全部决定完成。

### 2026-10-04 20:09 第 6 组接续：D-03 字段授权与回读
- 用户授权修改 Notion 字段选项。修改前查询课后反馈，无既有记录。
- 掌握度 select：未掌握／模糊／掌握／unknown；风险等级 select：低／中／高／unknown。回读与 D-03 一致，验收通过；其他字段保留。
- 本地先生成 Notion-Inbox/framework-notion-adjustments-2026-10-04.md（pending），总同步状态待 D-17 完成。

### 2026-10-04 20:12 第 7 组：规则与说明统一
- 改动：AGENTS.md、system-guide.md、反馈模板、收件／Logs／Inbox README、file-index.md 表头说明；根目录旧 guide.md 和 framework 已删除（只读快照保留）。
- 纳入 D-01–D-05、D-07–D-15 规则，保留学术诚信与原批改、错题、复习要求。
- 验收：通过；{'课程与官方周规则': True, '三层状态': True, '无旧英文掌握度': True, '无措辞确认规则': True, '工具中立': True, '篇幅目标': True, 'tracker与answers': True, '7行摘要': True, '快照一致': True}；说明篇幅 3952 字符，原两份合计 26938 字符。

### 2026-10-04 20:13 第 8 组：D-11 日志修补
- 改动：Logs/2026-10-04.md 末尾追加更正。
- 验收：通过；写入前字节为写入后完整前缀，旧内容未变；两个旧时段改记中断、丢失记录及来源边界已注明。

### 2026-10-04 20:18 第 9 组：D-17 部分完成，验收失败即停止
- 已通过回读：1 新建5课程并回填courses.md；2 FV课程改名；5 新增类型并填写原10条（原其他属性一致）；4 新建回放资料核实事务（不设截止、关联FV、对应T-010）；6 Quiz1补ECON关联。类型不明：无；课程关联不明：无。
- 第3项：5个ITSTP作业页路径通过正文精确比对，原属性一致；Writing Lab学业咨询页已写入新路径与资料状态。
- 验收：不通过；学业咨询页新增file-index.md被Notion自动转为错误链接http://file-index.md，正文与预期不符。按用户要求停止后续操作。
- 未完成：学业咨询页链接修复、Writing Lab其余3页、Quiz1正文关系文字、FV资料入口；第10–11组未执行。
- 改动／交接：Notion-Inbox相关摘要仍pending；system-backlog.md新增S-004；S-003已解决归档；notes/pending-details.md记录完整进度；本时段日志已结束。

### 2026-10-04 20:22 新授权：S-004修复与本地路径代码样式
- 用户明确授权修复错误链接，D-17.3余页所有本地文件名／路径用代码样式，并继续第9–11组。
- 修改AGENTS前保存AGENTS-2026-10-04-2.md只读快照（哈希一致），Notion同步规则第19条新增代码样式与回读要求。

### 2026-10-04 20:25 第9组接续完成：S-004与D-17.3
- 改动：修复学业咨询页；Writing Lab余3页、Quiz1正文、FV入口；AGENTS本地引用代码样式规则与D-13通知入口；相关摘要与S-004归档。
- 验收：通过。剩余6页正文与预期逐字一致，属性一致；最终回读11作业页+FV页，无旧路径／未确认状态／错误索引链接。原10任务日期、名称与完成状态均保持；课程7页、任务11条，无不明类型或空课程关联。
- D-17六项全部完成；相关4份Notion-Inbox摘要为synced（模板pending为默认值）。

### 2026-10-04 20:29 第10组：D-01至D-18总验收

| 决定 | 验收 | 依据与结果 |
|---|---|---|
| D-01 | 通过 | 课程6条、非课程8条、待核对说明、简称与规则引用齐全 |
| D-02 | 通过 | 15周日期表、依据／待核实状态、换算表及官方周规则齐全 |
| D-03 | 通过 | 三层名称一致；Notion两个select已授权调整并回读；其他反馈字段未变 |
| D-04 | 通过 | 15份文件名无状态前缀，确认状态仅由索引跟踪；启动按未确认索引 |
| D-05 | 通过 | 两份指南已确认，T-003归档，资料与任务状态分离 |
| D-06 | 通过 | 15份路径与SHA-256一致，索引路径存在，5旧目录不存在，当前摘要无无效本地入口 |
| D-07 | 通过 | Mistakes与tmp不存在，临时文件在项目外规则已写入 |
| D-08 | 通过 | 原3份说明／规则及spec快照哈希一致只读，旧根目录说明已删除，system-guide为3952字符（原合计26938） |
| D-09 | 通过 | 指定6份文件无Codex固定工具名，工具适配章节存在 |
| D-10 | 通过 | 4待办文件齐全，原14事项全有去向，原25已完成及39份原始详情保留，当前11待办一行一条 |
| D-11 | 通过 | 原日志保留，只追加更正，中断与缺失记录说明齐全，新格式及自动中断规则齐全 |
| D-12 | 通过 | 例外标签规则齐全，当前待办无旧长句 |
| D-13 | 通过 | T-013已归档，作业类型select及11条记录类型均明确，通知统一入口规则已写入 |
| D-14 | 通过 | tracker与来源周answers位置／字段／时机完整，说明含模板，未提前建空tracker |
| D-15 | 通过 | 固定7行完整摘要与精简第3／4行及数据来源齐全 |
| D-16 | 通过 | S-002已建立，真实ECON lecture触发，未虚构演练 |
| D-17 | 通过 | 6项全部回读，5课程+FV链接全回填，11作业与FV正文无旧路径或待确认状态；相关4摘要synced；不明类型／空课程归属无 |
| D-18 | 通过 | S-001暂缓，2026-10-11复查，手动入库期间与来源登记要求保留，source-index结构未变 |

- 新增要求验收：学业咨询错误链接已为代码样式file-index.md，剩余页面本地文件名／路径均代码样式并与预期逐字回读一致；AGENTS同步规则第19条存在，修改前只读快照-2／-3存在。
- 总结果：通过；第1–10组完成。课程清单及教学周仍保留待核实；未来ECON演练与Moodle复查为既定待触发事项，不属于本次未完成决定。

### 2026-10-04 20:29 第11组：收尾归档完成
- 工作时段已按结束规则追加结束记录，S-004已归档；本次遗留阻塞无。
- 实际移动：framework-review-2026-10-04.md 与本决定文件 → Versions/framework-review/；根目录两文件已不存在，审查文件内容SHA-256 `6c24e3b2588fa0d5e5e16dc726920d5abc3900f4edb2b3ac14dc7264137de477` 与移动前一致。
- 当前S-002与notes详情指向归档后的决定文件；历史日志保留原记录。
- 验收：通过；第1–11组全部完成，D-01–D-18均通过；本决定文件的最后执行记录写完后两文件封存只读，不再修改。
