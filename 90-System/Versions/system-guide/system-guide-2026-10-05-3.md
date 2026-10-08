# 学习系统使用说明

规则以 `AGENTS.md` 为准；本文件与其冲突时以 `AGENTS.md` 为准。

## 目的与分工

Notion 告诉你现在该做什么，保存截止、状态、风险、弱项和课后结论；本地 UNNC-Year1 保存完整资料与学习记录；AI 帮你整理、练习、检查和同步。理解、作答与写作由你完成。这样避免维护两套完整笔记，也让任务入口与学习证据各有位置。

## 目录与文件用途

```text
UNNC-Year1/
├── AGENTS.md                         唯一规则来源
├── system-guide.md                   面向人的说明
├── courses.md                        课程与非课程站点登记
├── academic-calendar.md              官方教学周口径及换算（待核实）
├── 收到的文件/                       新资料入口
├── Inbox/Needs-Review/               分类信息不足的文件
├── Admin/                            Registry、Safety、FHSS、Writing-Lab、ITSTP、Chinese-Culture
├── Semester-1/
│   ├── ECON/ CALC/ RWAC/ CCH1/ PE/ FV/
│   │   ├── Guides/                   跨周课程说明、大纲、rubric
│   │   ├── Coursework/<作业简称>/    brief、rubric、draft、Feedback/
│   │   ├── WeekXX/
│   │   │   ├── weekXX-<type>-NN-<topic>.<ext>  原始资料
│   │   │   ├── my-notes.md           用户原始笔记，只追加
│   │   │   ├── revision.md           本周整理及完整回忆题
│   │   │   └── recall-answers.md     按日期追加的原始作答与批改
│   │   ├── recall-tracker.md         首次出题时创建，跨周复习调度
│   │   ├── mistakes.md               同类错误累计记录
│   │   ├── master-notes.md           长期重要概念与方法，注明来源周及 revision 链接
│   │   └── exam-prep.md              考前诊断时创建
├── file-index.md                     原名、分类、确认状态、路径与变更
├── source-index.md                   Moodle 来源、资源链接和哈希
├── pending-items.md                  当前学习与事务待办
├── system-backlog.md                 系统开发与调试
├── pending-archive.md                完成／取消项
├── notes/pending-details.md          每个 ID 的详情与证据
├── Notion-Inbox/                     简短同步摘要及状态
├── scripts/audit.py                 只读的 10 项内容体检
├── Logs/                            只追加的每日工作结果
├── Versions/                        按文件分组的只读旧版本
└── Memory-Archive/                  既有历史归档
```

WeekXX 采用 academic-calendar.md；课程自身周次保留在主题或索引备注。文件名与确认状态分开，使资料链接不会因确认而失效。Admin 将学校事务与课程知识资料分开，Needs-Review 只留判断不了的文件。具体分类、命名与确认见 AGENTS.md“文件接收、分类与重命名”。

以上课程文件与子目录用到时才创建，不预先建空文件／空目录。原始资料内容只读；学习产物持续更新且保留用户原文；状态文件只反映当前状态；历史记录只追加。revision 每个要点标注文件名与页码／幻灯片号，错题稳定后保留，master notes 链回来源周。

## 维护节奏

| 时机 | 触发 | 内容 |
|---|---|---|
| 每节课后 | 提供资料或“处理某课某周” | 归档 → revision → 回忆题 → 用户作答与批改 → 错题 → Notion 摘要同步 |
| 每周日 | “周复盘” | 归档已完成待办、按证据更新 master notes、15 题 quiz、逾期回忆题、课程状态和风险映射、完整体检 |
| 每月一次 | 自然月首次完整启动自动执行 | 完整体检，摘要写日志，问题交用户决定，报告不修复 |
| 学期末 | “学期收尾” | AI 提具体清单，用户确认后生成各课 exam prep、体检；Notion 已完成任务须用户逐项同意再归档 |

在项目根目录运行 `python3 scripts/audit.py`；可用 `--today YYYY-MM-DD` 或 `--only due,index`。仅用 Python 3 标准库，只读报告、不联网；大文件只是提示，其余发现问题返回 1。

## 主要流程

```mermaid
flowchart TD
    A[启动检查与新时段] --> B[读取资料并分类]
    B --> C{归属和周次是否可靠}
    C -->|是| D[归档并登记索引，提供摘要]
    C -->|否| E[Needs-Review 等待缺失信息]
    E --> D
    D --> F[课后整理 revision 与回忆题登记]
    F --> G[你独立作答]
    G --> H[AI 批改并保存原始作答，更新 tracker]
    H --> I[实质性错误更新 mistakes]
    I --> J[本地反馈摘要先 pending]
    J --> K[Notion 查重写入并回读，改 synced]
    K --> L[安排复习与每周复盘]
    L --> M[按证据更新 master-notes]
```

启动、课后处理、批改、错题、同步、复盘及结束分别见 AGENTS.md 对应章节。资料状态与任务进度分开：归档不代表已阅读、参加或提交。待办表给出一个具体下一步，详情保存日期、条件与未知项；日志保存本时段结果。

## 三层学习状态

| 层级 | 名称 | 取值 | 用途 |
|---|---|---|---|
| 单题 | 题目掌握度 | 未掌握／模糊／掌握；未作答标未作答 | tracker 安排复习 |
| 课程 × 周 | 本周掌握度 | 未掌握／模糊／掌握／unknown | 本地摘要与 Notion 掌握度 |
| 课程 | 课程状态 | 稳定／有风险／明显薄弱 | 周复盘和风险映射 |

本周掌握度与 risk_level 的计算见 AGENTS.md“Notion 同步摘要”；复习间隔与停用题处理见“Active recall 与答案检查”。

## 回忆题表头模板

| ID | 题干（简短） | 来源周 | 掌握度 | 连续正确 | 最近复习 | 下次复习 | 状态 |
|---|---|---|---|---|---|---|---|

完整题干在来源周 revision.md；原始作答在同周 recall-answers.md。不提前创建空 tracker，首次出题时再建。

## 一个普通学习周

下面是安排示例，不是个人课表；按实际课程和优先级调整。


| 时间 | 动作 |
|---|---|
| 周一 | ECON 课后整理 + 8 道 recall |
| 周二 | CALC 整理 + 做题 + 记错题 |
| 周三 | ECON seminar;课后补充错误 |
| 周四 | 5 道「最近错题」专项练习 |
| 周五 | 完成正常课程,不强行大复习 |
| 周六 | 处理 essay / coursework;AI 检查逻辑和 rubric |
| 周日 | 更新 master-notes + weekly quiz + 定下周弱点 |


## 附录：指令速查表


以下均可直接复制粘贴。

**① 课后整理**
```
处理 [课程] [WeekXX]。根据 lecture、seminar 和我的笔记:整理 revision.md;
列核心概念、公式、易错点和我遗漏的内容;生成 8 道 active recall。
不要直接显示答案。
```

**② 检查回答**
```
检查我的答案。不要完整重讲。只告诉我:对不对、哪里缺东西、哪里理解错。
```

**③ 记录错题**
```
把这个错误记录进 [课程]/mistakes.md。
如果已有同类错误,增加错误次数,不要重复建一条。
```

**④ Seminar 预习**
```
读取明天的 seminar。逐题告诉我考什么、要用什么理论或公式;
不要给完整答案;难题先给一道简单类似题。
```

**⑤ Essay 审稿**
```
根据 rubric 检查我的 draft。不要直接重写。
找出最严重的 5 个问题,按重要程度排序,
并标出逻辑跳跃、证据不足和「只有描述没有分析」的地方。
```

**⑥ 周复盘**
```
读取本周新增内容:告诉我本周学了什么、错了什么、哪些已稳定、
哪些仍薄弱,以及下周最该复习的三个东西。
```

**⑦ Weekly Quiz**
```
给我 15 题 weekly quiz:50% 本周内容、30% 错题、20% 旧知识。
不要先显示答案。
```

**⑧ 考前诊断**
```
读取目前全部课程资料,重点分析 mistakes、seminar、weekly quiz 和 master-notes。
按薄弱程度排序知识点,并据此制定复习计划。
```

**⑨ Notion 周日更新模板**
```
- [ ] 清空已完成任务
- [ ] 检查未来 7 天 DDL
- [ ] 每门课标记:稳定 / 有风险 / 薄弱
- [ ] 从 AI 复盘中抄入 1-3 个下周重点
- [ ] 把最重要的 3 件事放到下周首页

注意:只抄结论和任务,不要复制整份学习笔记。
```

---

## 最后只记住 5 条

1. **Notion 管总览和 DDL**,所有正式学习资料统一放进 UNNC-Year1。
2. **每节课后让 AI 整理**,但 recall 必须你自己做。
3. **做错的东西一定留下记录。**
4. **按错题和薄弱点复习**,不要平均复习全部知识。
5. **AI 负责整理和检查,你负责做题、思考和写作。**
