<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# 工作台全链路过度严苛与冗杂审查深挖审查报告
> 编写时间：2026-10-30  
> 审查基线：`origin/main`（PR #211 之后最新代码树，涵盖 Stage2 至 Stage9 全部数据结构与服务管道）  
> 关联文档：`90-System/notes/workbench-pipeline-resilience-audit-2026-10-30.md`、`workbench-ux-proposal.md`

---

## 一、 审计背景与核心发现

在前一轮“资料上传与批改双向审查链路韧性审查”中，我们锁定了导致“批改报告下不来”的 422 三重死锁与正文文本过滤误杀数学不等式等核心阻断点。然而，进一步深挖整套系统（涵盖 `90-System/workbench/` 的底层解析器、合同校验、业务 Schema、模型端口与状态机）后发现：

**系统当前充斥着大量打着“防御性编程”与“形式化安全”旗号、实则脱离真实大学学习场景的过度设计与教条主义限制。**

这些审查与限制具有三大共性缺陷：
1. **假想敌错位（Security Misplacement）**：工作台后台仅负责通过 JavaScript 进行只读文本提取与状态记录，本身根本不存在任何宏代码执行引擎或远程代码执行环境，但代码中却将大学课件中正常的 Word 引用域、Excel 嵌入图表、ZIP64 压缩包视为“高危恶意载荷”予以硬编码拒绝。
2. **确定性教条对抗概率性模型（Rigid Determinism vs. LLM Variance）**：对大语言模型输出的格式、标点、问号个数、枚举组合施加了极其苛刻的绝对等值断言（例如要求全句有且仅有一个问号、必须带有“局限性”字段、做错题必须是核心概念错而不能是轻微笔误），一旦出现一个字符的偏差，便抛出 422 致命异常。
3. **闭环死锁与知情权剥夺（Deadlocks & Blackbox Masking）**：系统对错误容忍度为零，一旦后置校验失败，立即将任务打入不可重试、不可查看、不可删除的 `unknown` 僵尸状态；同时 API 层面强行剔除所有具体的错误堆栈与字段提示，使学生与开发者面对“处理失败 / 批改失败”完全处于黑盒摸黑状态。

本报告对整套工作台进行地毯式深挖，将所有过于严苛、冗杂、以及产生严重误伤的审查机制分门别类整理如下，并给出明确的松绑与改造方案。

---

## 二、 资料上传与解析链路（Material Intake & Parsing）的严苛与冗杂限制

### 1. Word (.docx) 域代码与交叉引用的致命误杀
- **相关代码**：
  - [90-System/workbench/lib/intake/parsing.ts#L1060-L1080](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`passiveWordInstruction`)
  - [90-System/workbench/lib/intake/parsing.ts#L1140-L1170](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`passiveWordFields`, `validateOffice`)
- **严苛机制**：
  系统在解析 Word 文档内部的 XML 结构时，对 `w:instrText`（Word 域指令）设立了近乎绝情的白名单：
  ```typescript
  function passiveWordInstruction(instruction: string): boolean {
    return (
      instruction.length <= 256 &&
      (/^[ \t\r\n]*(?:PAGE|NUMPAGES|SECTION|SECTIONPAGES)(?:[ \t\r\n]+\\\*[ \t\r\n]+(?:MERGEFORMAT|Arabic|ROMAN|ALPHABETIC))?[ \t\r\n]*$/i.test(instruction) ||
      /^[ \t\r\n]*TOC[ \t\r\n]+\\o[ \t\r\n]+"[1-9]-[1-9]"[ \t\r\n]+\\h[ \t\r\n]+\\z[ \t\r\n]+\\u[ \t\r\n]*$/i.test(instruction) ||
      /^[ \t\r\n]*PAGEREF[ \t\r\n]+_Toc[0-9]{1,20}[ \t\r\n]+\\h[ \t\r\n]*$/i.test(instruction))
    );
  }
  ```
  在遍历所有节点时，若发现任何不属于上述三种（页码、标准目录、目录页码引用）的域指令，或者发现 `altChunk`、`OLEObject`、`embeddedObject`，直接调用 `throw unsafe()`，向客户端返回 **422 `UNSAFE_OUTPUT`**！
- **真实场景严重误伤**：
  在大学课程大纲（Syllabus）、作业指南（Coursework Brief）、学术论文阅读材料中，Word 域代码无处不在：
  - `DATE` / `TIME`：教师在文档抬头自动插入的当前日期或发布日期域；
  - `SEQ` / `REF`：极其普遍的公式编号、图表编号（Figure 1, Table 2）和正文交叉引用；
  - `HYPERLINK`：老师在作业要求中留下的参考网页或 Portal 链接；
  - `ADDIN ZOTERO_ITEM` / `EN.CITE`：使用 Zotero、Mendeley 或 EndNote 插入的文献引用域；
  - `EQ` / `OLEObject`：用 Word 自带公式编辑器或 MathType 编辑的数学公式；
  - `embeddedObject`：内嵌在作业规范中的 Excel 示例表格。
  **后果**：只要老师发下来的 Word 文档使用了学术写作的标准功能，该文件在工作台上传时必定被判为“不安全（UNSAFE）”而直接失败！而前端提取逻辑本身只是读取 XML 中的 `<w:t>` 纯文本，这些域代码根本无法造成任何安全威胁。

---

### 2. PowerPoint (.pptx) 嵌入图表与 ZIP64 的一刀切封杀
- **相关代码**：
  - [90-System/workbench/lib/intake/parsing.ts#L605-L620](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`unzipOffice`)
  - [90-System/workbench/lib/intake/parsing.ts#L625-L635](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`ZIP64 rejection`)
- **严苛机制**：
  1. `unzipOffice` 中使用正则检查压缩包内部条目名：
     ```typescript
     /(?:^|\/)(?:vbaProject(?:Signature)?\.bin|activeX|embeddings)(?:\/|$)|\.(?:exe|dll)$/i.test(name)
     ```
     只要命中，立即抛出 `throw unsafe()`（422）。
  2. 在检查 ZIP 扩展字段时：
     ```typescript
     if (id === 1 || extra + 4 + size > cursor + 46 + nameSize + extraSize) throw bad();
     ```
     直接把 `id === 1`（ZIP64 扩展信息头）硬编码判定为非法格式（422 `INVALID_INPUT`）。
- **真实场景严重误伤**：
  - 在经管、计算机和工程类课程的 PPT 中，老师在幻灯片中插入一个包含数据的 Excel 柱状图或饼图是标准操作。PowerPoint 会自动在底层 ZIP 的 `ppt/embeddings/` 目录中生成一个 `Microsoft_Excel_Worksheet.xlsx` 或 `oleObject1.bin`。由于上述正则匹配了 `embeddings`，**任何带有内嵌 Excel 图表的 PPT 课件在上传时 100% 触发 `UNSAFE_OUTPUT` 报错！**
  - 当整学期的 Lecture 讲义合并为一个 PPTX（如 100+ 页带图幻灯片）或包含高分辨率插图时，文件体积很容易触发 Office 的 ZIP64 格式保存。由于系统硬拒绝 ZIP64，此类重要讲义直接报 `INVALID_INPUT` 无法导入。

---

### 3. 文件格式白名单过度狭隘与类型歧视
- **相关代码**：
  - [90-System/workbench/lib/intake/parsing.ts#L250-L280](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`inspectUnchecked`)
- **严苛机制**：
  ```typescript
  if (extension === "pdf") return ...;
  if ((extension === "pptx" || extension === "docx") && ...) return ...;
  if (extension === "png" && ...) return ...;
  if (["jpg", "jpeg"].includes(extension) && ...) return ...;
  throw new IntakeError("INVALID_INPUT", 415);
  ```
- **真实场景严重误伤**：
  - **`.md`（Markdown 文件）**：UNNC 学习工作流的主版本和用户自己的课堂笔记全部使用 Markdown 记录，但工作台上传组件直接抛出 415 拒绝；
  - **`.txt` / `.csv`**：很多课程提供的纯文本转录、Python 代码、数据集、教学日程表被完全拒之门外；
  - **`.doc` / `.ppt`**：学校老师经常上传未转换为新版 OOXML 的老课件（Office 97-2003 格式），直接报 415 不支持；
  - **`.webp`**：现代 macOS、iOS 和 Chrome 默认截图或保存的 WebP 图片，直接报 415 不支持。

---

### 4. 纯图片/扫描版 PDF 零容错直接报死
- **相关代码**：
  - [90-System/workbench/lib/intake/parsing.ts#L375](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) (`checkPages`)
- **严苛机制**：
  ```typescript
  if (!allowEmpty && !pages.some((page) => page.text.trim())) throw bad(); // OCR is never silently fabricated.
  ```
- **真实场景严重误伤**：
  老师经常直接分发手写解题板书扫描件、无文本层的影印版讲义或全图型幻灯片。系统提取不到文本层字符时，不是优雅降级提示“该文件为纯图片/扫描件，建议启用视觉识别或 OCR”，而是冷酷地抛出 `throw bad()`（422 `INVALID_INPUT`），用户只能看到“处理失败”。

---

### 5. 证据子串匹配的标点与排版零容错（Literal Evidence Matcher）
- **相关代码**：
  - [90-System/workbench/lib/intake/evidence.ts#L10-L45](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/evidence.ts) (`literalEvidenceMatcher`)
  - [90-System/workbench/lib/intake/validation.ts#L260-L280](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts)
- **严苛机制**：
  `literalEvidenceMatcher` 显式注明：“Never remove word boundaries, punctuation, hyphens or compatibility symbols.”
  它仅处理连续空格的简单折叠，对标点符号施加极其严苛的完全匹配。
- **真实场景严重误伤**：
  大语言模型在提取课件证据引用（excerpt）时，经常会发生微小的 Unicode 标点变异：
  - 将直引号 `' " ` 输出为弯引号 `’ ”`；
  - 将三个英文减号 `---` 输出为中文破折号 `——` 或 en-dash `–`；
  - 将中文全角冒号 `：` 输出为英文半角冒号 `:`；
  - PDF.js 在提取多列排版或斜体公式时，可能会插入换行符或非断行空格（`\u00A0`）。
  一旦发生这些哪怕单个符号的差异，`literalEvidenceMatcher` 立即返回 `null`。在 `validation.ts` 中直接判定为 `evidence_excerpt` 校验失败，抛出 422 `UNSAFE_OUTPUT`，导致整份资料或整道回忆题被直接抹杀。

---

### 6. 任务截止时间（Deadline）的 ISO 校验死循环悖论
- **相关代码**：
  - [90-System/workbench/lib/intake/validation.ts#L295-L315](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts)
  - [90-System/workbench/cloud/intake/deepseek.ts#L80-L100](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/intake/deepseek.ts) (`INTAKE_SYSTEM_PROMPT`)
- **严苛机制与逻辑死结**：
  1. 系统提示词要求模型：“A source deadline must appear as the full ISO timestamp in an evidence excerpt; otherwise use needs_confirmation with null.”
  2. 后端校验代码要求：
     ```typescript
     if (basis === "source" && !task.evidence.some((item) => item.excerpt.includes(value!))) {
       fail(code, "business_deadline");
     }
     ```
  3. **逻辑死结**：
     - 任何大学教授的课件上只会写自然语言时间（如 `"Due: Friday 2 Nov 3pm"` 或 `"Submission by Week 5 Friday 15:00"`），**绝对不可能在 PPT 上打印一个符合 ISO 8601 的机器时间戳字符串 `"2026-11-02T15:00:00+08:00"`**！
     - 如果模型解析出截止时间并生成 ISO 字符串填入 `value`、标注 `basis: "source"`，后端检查 `item.excerpt.includes(value)` 必然返回 `false`，瞬间抛出 422 致命错误；
     - 如果模型听从提示词把 `basis` 改为 `needs_confirmation` 并把 `value` 置为 `null`，那么从课件中辛苦提取出的作业截止时间全部被无情抹去为 `null`。

---

### 7. 自动流（Automatic Intake）名存实亡的虚假流水线
- **相关代码**：
  - [90-System/workbench/cloud/intake/service.ts#L1680-L1705](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/intake/service.ts)
  - [90-System/workbench/lib/intake/review.ts#L20-L40](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/review.ts) (`intakeReviewReasons`)
- **严苛机制**：
  在自动处理流中，后端运行：
  ```typescript
  const reasons = intakeReviewReasons(record.draft.value, course.course);
  if (reasons.length) throw new AutomaticReviewRequired(reasons);
  ```
  而在 `intakeReviewReasons` 中，触发打回的条件极其苛刻：
  ```typescript
  if (c.confidence === "medium") reasons.push("CONFIDENCE_MEDIUM");
  if (draft.warnings.length) reasons.push("MODEL_NOTES");
  if (draft.tasks.length) reasons.push("TASK_SELECTION");
  ```
- **荒谬性**：
  - 只要识别出任何任务（哪怕是一条准备下节课的正常小任务），`draft.tasks.length > 0`，立即被打回人工队列！
  - 只要分类把握不是顶级（中等置信度），立即被打回！
  - 只要模型吐出了一条无关紧要的备注或警告，立即被打回！
  - 现实中 95% 以上包含实际教学内容的课件都会触发上述条件。自动处理流实际上**几乎不可能自动通过**！
  - 更讽刺的是，代码第 1699 行写明：即便极其罕见地全自动通过了，系统硬编码传入 `tasks: []`，**把所有识别出的待办任务全部彻底抹杀丢弃**！

---

## 三、 批改与主动回忆链路（Grading & Learning Pipeline）的过度审查与死锁

### 1. 422 审查失败引发的“三重僵尸死锁”
- **相关代码**：
  - [90-System/workbench/cloud/learning/service.ts#L2060-L2105](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/learning/service.ts)
  - [90-System/workbench/lib/learning/domain.ts#L270-L278](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts) (`archiveBlockedByGrade`)
  - [90-System/workbench/cloud/learning/service.ts#L1878-L1880](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/learning/service.ts)
- **严苛机制与致命死锁链路**：
  1. 当批改模型返回结果后，后置校验器执行 `strictGradeValidator.validate(output, request)`；
  2. 若因下述任何一项过度严苛的 Schema 规则抛出 `LearningError("UNSAFE_OUTPUT", 422)`；
  3. `service.ts` 的 catch 块判定该错误不是 `DailyUsageError` 也不是 `LearningModelFailure`，于是无脑将其定性为 `outcome = "unknown"`，并持久化写入数据库：
     `next.job!.state = "unknown"`；
  4. **一旦处于 `job.state === "unknown"`，学生便陷入永久绝境**：
     - **看不了报告**：前端由于没有 `complete` 结果，页面一直处于等待或错误状态；
     - **无法重试批改**：用户点击重试，`requestGrade` 第一道防线拦截：
       `if (old.job?.state === "unknown") throw new LearningError("GRADE_UNCERTAIN", 409);`；
     - **无法删除练习**：用户发现出错了想把这个练习删掉重新来过，`archiveBlockedByGrade` 拦截：
       `if (job.state === "unknown") return true;`（禁止归档，禁止删除）！
  **后果**：该练习会话变成一个永不磨灭、无法查看、无法重试、无法删除的死锁“僵尸练习”，彻底污染练习历史记录！

---

### 2. 答案判定（Verdict）与错误分类（ErrorKind）的教条绑定
- **相关代码**：
  - [90-System/workbench/lib/learning/domain.ts#L224-L228](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts)
- **严苛机制**：
  ```typescript
  .refine(
    (v) =>
      (v.verdict === "correct" && v.errorKind === "none") ||
      (v.verdict === "partial" && v.errorKind !== "none") ||
      (v.verdict === "incorrect" && v.errorKind === "core"),
  )
  ```
- **学术现实脱节**：
  - 该规则武断地断言：只要答案最终结论是错的（`verdict: "incorrect"`），其错误根源就**必须**是核心概念错误（`errorKind: "core"`）！
  - 在数学推导、宏观经济学模型计算、算法复杂度分析中，学生经常概念理解得非常透彻、解题步骤完全正确，仅仅是在最后一步出现了符号颠倒、简单的加减乘除计算失误（arithmetic slip）导致数值错误。
  - 优秀的教师或智能模型会给出极富人文关怀的评判：判定结果未达标（`incorrect`），但精准指出这只是非核心的微小笔误（`errorKind: "minor"`）。
  - **但在当前系统中，这一合情合理的评判会直接触发 Zod refine 校验失败，抛出 422，把练习推进死锁深渊！**

---

### 3. 引导追问（Guided Prompt）数问号的奇葩正则
- **相关代码**：
  - [90-System/workbench/lib/learning/domain.ts#L48-L62](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts) (`usableGuidedPrompt`)
- **严苛机制**：
  ```typescript
  export function usableGuidedPrompt(prompt: string, original: string): boolean {
    return (
      prompt.length <= 600 &&
      (prompt.match(/[?？]/gu)?.length ?? 0) === 1 &&
      /[?？]\s*$/u.test(prompt) &&
      !/(?:^|[\r\n])\s*(?:\d+[.)、](?=\s)|[①②③④⑤]|(?:参考答案|答案|要点|提示|hint|answer|key points)\s*[:：])/iu.test(prompt)
    );
  }
  ```
- **荒谬误杀**：
  1. **问号计数器误杀**：必须全句“有且仅有 1 个问号”。如果追问为了降低认知负荷，采用递进式两句话：“首先，需求弹性大于 1 意味着什么？在此基础上价格上涨会导致总收益增加还是减少？”（包含 2 个问号）-> **直接废除**！
  2. **句尾问号强迫症**：必须以问号结尾。如果问题带有括号补充说明：“请计算该状态下的边际收益（以美元为单位）。”或者问题最后使用了 Markdown 加粗强调 `**为什么？**`（句尾字符是 `*` 不是 `?`）-> **直接废除**！
  3. **条件陈述误杀**：如果追问前置了一个条件假设：“1. 假设市场处于完全竞争状态；2. 试分析此时厂商的短期供给曲线是什么？” -> 正则把前面的数字条件误认为“列表/答案提示”而**直接废除**！

---

### 4. 前端历史记录反向断言锁死（Summary Refine Bug）
- **相关代码**：
  - [90-System/workbench/lib/learning/client.ts#L150-L162](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/client.ts)
- **严苛机制**：
  在客户端反序列化学习历史摘要时，对 `summary` 对象施加了如下 refine：
  ```typescript
  .refine(
    (summary) =>
      (!summary.hasFeedback || summary.answeredQuestions === summary.totalQuestions) &&
      (!["graded", "needs_correction"].includes(summary.status ?? "") || summary.hasFeedback)
  )
  ```
- **致命逻辑缺陷**：
  - 该规则断言：“只要一份练习中包含了批改反馈（`hasFeedback === true`），那么已回答题目数就必须严格等于总题目数（`answeredQuestions === totalQuestions`）”！
  - 但在实际学习中，一份包含 5 道题的练习，学生答完了前 2 题并请求了阶段性批改，获得反馈后再来做后面的题目。
  - 当学生离开页面重新进入“练习记录”面板时，客户端调用 `client.history()` 接收服务端返回的有效摘要（包含前 2 题的反馈）。结果在前端解析这一步，直接被上述 refine 拦截并抛出 JavaScript 异常！
  - **后果**：整个学习记录列表白屏或报错崩溃，学生连之前的练习列表都无法正常加载。

---

### 5. “帮我理解”强行索要“局限性”（Mandatory Limitation）
- **相关代码**：
  - [90-System/workbench/lib/learning/understanding.ts#L15-L25](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/understanding.ts)
- **严苛机制**：
  ```typescript
  export const understandingExplanationSchema = z
    .object({
      explanation: z.string().trim().min(1).max(1200),
      example: z.string().trim().min(1).max(800),
      limitation: z.string().trim().min(1).max(500),
    })
    .strict();
  ```
- **荒谬性**：
  - 强制规定：任何概念理解的输出，**必须**同时包含非空的 `limitation`（局限性 / 适用边界）！
  - 当学生选中一段数学定理定义（如“欧几里得距离公式”、“二叉搜索树定义”、“供求均衡原理”）点击“帮我理解”时，模型用极其通俗易懂的语言给出了解释和生动例子，但因为数学定义本身是一个自洽的公理体系，模型未专门捏造一段所谓的“limitation”，或者将其置空；
  - 结果 Zod 校验直接判死刑，抛出 422 错误，把“帮我理解”请求彻底打死并推进死锁！

---

### 6. “帮我理解”选区文本的脆弱精确包含检查
- **相关代码**：
  - [90-System/workbench/lib/learning/understanding.ts#L25-L35](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/understanding.ts) (`understandingHasExcerpt`)
  - [90-System/workbench/lib/learning/validation.ts#L95-L105](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/validation.ts)
- **严苛机制**：
  ```typescript
  export function understandingHasExcerpt(
    context: UnderstandingContext,
    questions: readonly { sourceText?: readonly { text: string }[] }[],
  ) {
    return (
      !context.excerpt ||
      questions.some((q) =>
        q.sourceText?.some((s) => s.text.includes(context.excerpt!)),
      )
    );
  }
  ```
- **实际脱节**：
  - 用户在 PDF/网页材料阅读器中用鼠标划词选句时，浏览器原生 Selection API 提取的文本经常带有换行符、行尾连字符去除或连续空格。
  - 而题目预存的 `sourceText` 是服务端 PDF.js 解析出的原始排版文本。
  - 由于采用最死板的 `includes` 精确包含，任何细微的排版空白差异都会导致 `understandingHasExcerpt` 返回 `false`；
  - `exactGradeValidator` 随即判定 `reject("grade_guided_context", "items")`，抛出 422，再次引发三重死锁！

---

### 7. 作答条件（Condition）“一旦参考提示，永久不得翻身”
- **相关代码**：
  - [90-System/workbench/app/learning/RecallAnswerPage.tsx#L697-L712](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx)
- **严苛机制**：
  ```tsx
  <option
    value="independent"
    disabled={session.answers.some(
      (a) =>
        a.questionId === question.questionId &&
        (a.grade || a.condition === "hinted"),
    )}
  >
    独立作答
  </option>
  ```
- **违背人文关怀与学习规律**：
  - 学习是一个从“需要查书看提示”到“逐渐内化并能独立作答”的渐进成长过程。
  - 当前代码逻辑极其惩罚性：只要学生在某一题目的作答历史中，曾经有一次勾选了“参考了提示”（`condition === "hinted"`），**系统在之后的重答中永久性禁用了“独立作答”选项**！
  - 学生经过刻苦复习、终于可以脱稿独立答出完美答案时，系统却剥夺了他们标记为“独立作答”的权利，严重挫伤学习积极性。

---

### 8. 复习推荐选项个数的机械强求（Review Options Schema）
- **相关代码**：
  - [90-System/workbench/lib/learning/review.ts#L6-L18](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/review.ts)
- **严苛机制**：
  ```typescript
  export const reviewOptionsSchema = z
    .array(
      z.object({
        afterDays: z.number().int().min(1).max(30),
        localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        durationMinutes: z.number().int().min(1).max(60),
        reason: z.string().trim().min(1).max(300),
      }).strict(),
    )
    .min(2)
    .max(3)
  ```
- **荒谬性**：
  - 硬性要求模型给出的复习计划必须是“恰好 2 个或 3 个选项”。
  - 如果模型根据当前遗忘曲线和学生的掌握情况，给出了 1 个最精准的核心复习窗口（如“明天早上 09:00 进行 15 分钟强化”），校验直接报错失败！
  - 迫使模型为了迎合 Schema 不得不在输出中胡乱塞入多余的假选项。

---

## 四、 认知与操作摩擦中的冗杂限制（UX & Operational Friction）

### 1. 错误信息的完全黑盒化剥离（Zero-Information Masking）
- **相关代码**：
  - [90-System/workbench/cloud/stage2-router.ts#L205-L220](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/stage2-router.ts) (`errorResponse`)
- **机制与弊端**：
  ```typescript
  function errorResponse(error: unknown, requestId: string) {
    // No exception text, model output or caller-owned error body crosses the API.
    return privateResponse(
      Response.json({
        contractVersion: CONTRACT_VERSION,
        code,
        requestId,
      }, { status: known ? error.status : 500 }),
    );
  }
  ```
  - 注释赫然写着“没有异常文本、模型输出或调用方错误体跨越 API”；
  - 无论是因为 Word 里包含了未注册的域代码、还是因为数学不等式触发了 HTML 正则、或是模型少给了一个局限性字段，前端拿到的永远只有一个赤裸裸的 `{ code: "UNSAFE_OUTPUT", requestId: "..." }`；
  - 没有任何字段定位（Schema Path）、没有失败原因、没有任何可操作的修复建议。学生只能对着屏幕上的“处理失败”或“批改失败”抓狂，开发者也无法从网络面板快速定位问题。

---

### 2. “我不会”作答的字符洁癖阻断
- **相关代码**：
  - [90-System/workbench/lib/learning/domain.ts#L165](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts)
- **机制与弊端**：
  ```typescript
  .refine((value) => value.answerKind !== "dont_know" || value.answer === "")
  ```
  - 要求：当 `answerKind === "dont_know"` 时，`answer` 字段必须严格等于空字符串 `""`！
  - 如果学生在答题框里敲了几个字或者尝试输入草稿，随后发现实在做不出来，点击了“我不会”按钮；若前端提交时没有强制把输入框清空（或者用户输入了不可见空白符），后端立刻抛出 422 `INVALID_INPUT` 拒绝保存！连承认“我不会”都要面临严苛的字符洁癖审查。

---

## 五、 根因剖析：为什么会出现这些过度严苛的审查？

深挖代码演进与设计痕迹，上述过度严苛的审查源于三个根深蒂固的技术认知偏差：

1. **“防御性编程”演变为“进攻性拒止”**：
   开发者在防范 Prompt Injection（提示词注入）、XSS（跨站脚本）和 Zip Slip 时，陷入了极端的“宁可错杀一万，绝不漏掉一个”的形式化误区。工作台的本质是一个学习支持系统，展示内容均在受保护的单人上下文或沙箱中渲染。但现行代码却把大学课程材料中自然的数学公式、排版标点、Word 引用当成了注入攻击来无差别歼灭。

2. **用“严格单向状态机”处理具有高度不确定性的 AI 交互**：
   大语言模型是概率性的，自然语言和现实文档具有天然的丰富多样性。但系统在接入层却采用了极其死板、零容错的单向状态机与 Zod 强类型断言。只要有一丝不契合，就直接抛出不可恢复的致命异常，并将持久化状态推入不可删除的死锁，缺乏基本的降级容错机制（Graceful Degradation）。

3. **人文关怀原则在代码实现层面的严重脱节**：
   项目总纲明确要求“一切进步要为了做到更好的人文关怀”。然而系统在实现中却处处呈现出“对用户充满惩戒性与怀疑”的特征：一次参考提示永久剥夺独立标签、批改出错永久封死练习无法删除、错误原因彻底黑盒保密。这不仅没有给予学生从容、包容、被理解的学习体验，反而制造了巨大的心理挫败感与认知负荷。

---

## 六、 审查松绑与系统韧性改造行动清单（Roadmap）

为了彻底根除上述阻断与冗杂审查，恢复系统的人文关怀与高可用性，建议按如下三个优先级展开系统性改造：

### P0：解除死锁与致命误杀（立即实施，阻断级修复）
1. **打破批改“三重死锁”**：
   - 修改 [cloud/learning/service.ts#L2070-L2085](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/learning/service.ts)，当 `strictGradeValidator` 抛出 `UNSAFE_OUTPUT` 或 Schema 校验失败时，将 `outcome` 归类为 `"reported"`，状态设为 `job.state = "failed"`，允许用户查看具体失败原因并点击“重试批改”；
   - 放宽 [lib/learning/domain.ts#L270](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts) `archiveBlockedByGrade`：解除对 `state === "unknown"` 或失败状态的归档/删除封锁，将决定权还给用户。
2. **解除 Word / PPTX 正常学术内容的误杀**：
   - 在 [lib/intake/parsing.ts#L1060](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) 中，放行 Word 的所有非宏域代码（允许 `DATE`, `REF`, `SEQ`, `HYPERLINK`, `ADDIN`, `EQ` 等），仅在提取纯文本时读取其内部的 `<w:t>` 文本；
   - 移除 [lib/intake/parsing.ts#L615](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts) 对 `embeddings` 的一刀切封杀，允许正常的 Excel 嵌入图表存在；支持基本的 ZIP64 解压或提供降级解析。
3. **剔除正文过滤对数学不等式与泛型代码的误杀**：
   - 彻底移除 [lib/intake/validation.ts#L65](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts) 中对正文与文本证据施加的 `/< \s*\/?\s*[a-z!][^>]*>/i` 正则校验，与 `learning/validation.ts` 对齐（仅在前端渲染时进行标准 React 转义）。

### P1：放宽业务 Schema 与模型输出弹性（近期落地，体验级修复）
1. **解耦答案判定与错误类型**：
   - 修改 [lib/learning/domain.ts#L224](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts)，允许 `verdict: "incorrect"` 搭配 `errorKind: "minor"`，支持对轻微计算失误的人性化评判。
2. **松绑引导追问与选区匹配**：
   - 废除 [lib/learning/domain.ts#L50](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts) 的“唯一问号与句尾问号”强制检查，改为文本长度与非空基础校验；
   - 在 [lib/learning/understanding.ts#L25](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/understanding.ts) 中对划词选区引入空白/标点归一化模糊匹配，防止跨行断词导致 422。
3. **“帮我理解”移除强制 limitation 要求**：
   - 将 `limitation` 改为可选字段 `.optional()`，尊重数学公理与无需阐述局限性的纯粹基础概念。
4. **修复客户端学习历史 Summary Refine**：
   - 移除 [lib/learning/client.ts#L155](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/client.ts) 中强制要求“有反馈必须全答完”的反人类断言，支持阶段性答题与批改记录展示。

### P2：提升系统透明度与交互从容感（中远期优化，人文关怀构建）
1. **透传有价值的错误诊断信息**：
   - 改造 [cloud/stage2-router.ts#L210](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/stage2-router.ts)，在向客户端返回错误时附带 `schemaPath`、`reason` 以及对用户友好的排查指引，不再一黑到底。
2. **恢复作答条件的动态选择自由**：
   - 移除 [app/learning/RecallAnswerPage.tsx#L707](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx) 的单向禁用锁定，允许学生随着掌握度提高自由标记“独立作答”，正向激励学习成长。
3. **放宽输入与格式门禁**：
   - 增加对 `.md`, `.txt`, `.csv` 的原生上传解析支持；
   - 优化 `dont_know` 逻辑，点击“我不会”时前端自动清空或后端自动忽略草稿文本，不再因残留空白报 422。
