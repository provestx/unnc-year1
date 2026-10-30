<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 工作台双向审查链路与上传管道过度防御审计报告与弹性改造建议 (Pipeline Resilience Audit)

> [!IMPORTANT]
> 本报告对学习工作台（`90-System/workbench/`）中的**资料上传链路（Material Intake Pipeline）**与**批改双向审查链路（Grading Review Pipeline）**进行了端到端的全代码排查。
> 审计确认：系统内部存在**严重的防御过当（Over-defensive Engineering）**，大量零容忍的机械式静态规则不仅**误伤了大量正常的数学不等式、代码课件与作业日期**，更在批改环节触发了**“无法重试、无法查看、无法删除”的三重永久死锁**。

---

## 一、 核心审计发现摘要

```mermaid
flowchart TD
    subgraph 批改链路死锁["批改审查链路致命断点"]
        G1["模型输出格式有微小瑕疵（如含2个问号/minor误判）"]
        G2["strictGradeValidator 抛出 422 UNSAFE_OUTPUT"]
        G3["后端 catch 未将 422 识别为可重试错误，落入 unknown 状态"]
        G4["三重锁死：①报告打不开 ②重试被409拒绝 ③archiveBlockedByGrade 禁止删除"]
        G1 --> G2 --> G3 --> G4
    end

    subgraph 上传链路误杀["资料上传链路过度拦截"]
        I1["课件含数学不等式 x < a and y > b 或代码 vector<int>"]
        I2["Prose 黑名单正则误判为非法 HTML 标签"]
        I3["截止时间强求课件原文包含完整带时区 ISO 字符串"]
        I4["课件直接被标记为'处理失败'（422 UNSAFE_OUTPUT）"]
        I1 --> I2 --> I4
        I3 --> I4
    end
```

---

## 二、 批改审查链路深度剖析（为什么“批改报告下不来”？）

### 1. 致命缺陷：422 校验失败触发 Session“三重死锁”
* **代码实据**：
  * 校验层：[lib/learning/validation.ts#L100](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/validation.ts#L100)
  * 服务调度层：[cloud/learning/service.ts#L2050-L2100](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/learning/service.ts#L2050-L2100)
  * 归档守卫层：[lib/learning/domain.ts#L268-L278](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts#L268-L278)
* **死锁形成机制**：
  1. 当大模型返回的 JSON 在后置校验中因哪怕一条非关键规则不合规时，`strictGradeValidator` 抛出 `LearningError("UNSAFE_OUTPUT", 422)`；
  2. 外层 `catch (error)` 捕获该错误。由于它既不是 `DailyUsageError` 也不是底层连接错误，系统认定其为未决投递（`outcome: "unknown"`），进而将 `job.state` 固化为 `"unknown"`，并将 `job.delivery` 保持为 `"possibly_sent"`；
  3. **死锁一（报告无法查看）**：前端读取到 `job.state === "unknown"`，页面永久停留在“*模型投递或结果待确认，不会自动重发*”，报告无法展示；
  4. **死锁二（重试被强行拦截）**：若用户点击“重试批改”，后端的 `requestGrade` 执行守卫：
     ```ts
     if (old.job?.state === "unknown") throw new LearningError("GRADE_UNCERTAIN", 409);
     ```
     重试直接被 HTTP 409 拒之门外；
  5. **死锁三（甚至无法归档或删除）**：用户想要放弃本轮重新开一轮，点击删除，系统执行 [archiveBlockedByGrade](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts#L268)：
     ```ts
     export function archiveBlockedByGrade(job) {
       return !!job && ["queued", "running", "validated", "unknown"].includes(job.state);
     }
     ```
     只要状态是 `unknown`，强行禁止删除！
* **危害结论**：**一次微小的输出格式校验不通过，会让该练习变成“不可看、不可重试、不可清理”的系统死僵尸！**

---

### 2. Zod Refine 强类型绑架：严苛剥夺“笔误判错”的表意空间
* **代码位置**：[lib/learning/domain.ts#L215-L225](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts#L215-L225)
* **规则代码**：
  ```ts
  .refine(
    (v) =>
      (v.verdict === "correct" && v.errorKind === "none") ||
      (v.verdict === "partial" && v.errorKind !== "none") ||
      (v.verdict === "incorrect" && v.errorKind === "core"),
  )
  ```
* **过度审查分析**：
  * 系统绝对禁止 `verdict === "incorrect" && errorKind === "minor"`；
  * 如果学生计算题因为漏写单位或末尾算错导致答案错误，模型给出评语并合理判定为“错误”，但性质属于“轻微计算失误（minor）”而非“核心概念未掌握（core）”；
  * **后果**：该 Zod Refine 校验直接失败报 422，随后立刻触发上述第 1 点的“三重死锁”，整批练习报废。

---

### 3. 理解小测出题强行限制“有且仅有一个问号”
* **代码位置**：[lib/learning/validation.ts#L158-L162](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/validation.ts#L158-L162)
* **规则代码**：
  ```ts
  (item.nextPrompt.match(/[?？]/gu)?.length ?? 0) !== 1 || !/[?？]\s*$/u.test(item.nextPrompt)
  ```
* **过度审查分析**：
  * 若模型出题为两句：“*什么是沉没成本？在投资决策中为什么需要忽略它？*”（问号数量为 2）；
  * 或者结尾带补充要求：“*请解释为什么（结合材料分析）*”（句末以括号结束，非问号）；
  * **后果**：直接抛出 `422 UNSAFE_OUTPUT`，判定整份输出非法并丢弃。

---

### 4. 来源引用数组（Sources）强序列化对比
* **代码位置**：[lib/learning/validation.ts#L145-L150](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/validation.ts#L145-L150)
* **规则代码**：
  ```ts
  canonical(item.sources) !== canonical(question.sources)
  ```
* **过度审查分析**：
  * 要求大模型输出的 `sources` 数组经过 JSON 键排序序列化后，必须与原题的引用完全一致；
  * 若大模型在回传时不小心调换了两页引用的先后顺序，或者因类型转换漏掉了 `unit` 属性，序列化比对立即失败，触发 422 拦截。

---

### 5. 多题批改时的 8192 Output Token 物理截断
* **代码位置**：[cloud/production-model-ports.ts#L115](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/production-model-ports.ts#L115)
* **过度限制分析**：
  * `outputTokens` 设死为 8192；
  * 当一次练习包含 10~15 道题目时，每题均要求输出完整的 feedback、nextPrompt、allPoints（最多12条）、missingPoints 以及 2~3 组排程理由；
  * Token 很容易在中途耗尽，导致 JSON 在末尾被物理切断，引发底层 `SyntaxError`，批改彻底失败。

---

## 三、 资料上传链路过度审查剖析（为什么“资料传不上去”？）

### 1. 正文黑名单正则（Prose Blacklist）误伤理科公式与代码
* **代码位置**：[lib/intake/validation.ts#L65-L80](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts#L65-L80)
* **规则代码**：
  ```ts
  const forbidden = [
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u,
    /<\s*\/?\s*[a-z!][^>]*>|<\|[^>]*\|>|\[\/?INST\]/i, // 危险！
    /\b(?:javascript|vbscript|data|file)\s*:/i,
    /!\[[^\]]*\]\s*\(/,
    ...
  ];
  ```
* **过度审查分析**：
  * `boundedOutput` 在解析课件时，会对模型摘抄的**每一个原文证据（Evidence Literal）**递归调用 `safeText()`；
  * **数学与经济学不等式**：课件中只要有 `x < a and y > b`，会直接被正则匹配为 `< a and y >`！
  * **计算机课件代码**：包含 `<stdio.h>`、`<iostream>`、`vector<int>`、`List<String>`、`Map<K, V>` 或 HTML 课件标签；
  * **后果**：直接触发 `fail(code, "forbidden_text")`，**整份课件被标记为“处理失败（422）”，完全无法上传！**
  * *(注：在 `learning/validation.ts#L18` 的源码注释中，开发者曾自述：“Do not reuse intake's prose blacklist: inequalities, code and security quotations are valid teaching content”，然而该黑名单却一直残留在上传模块中！)*

---

### 2. 截止时间必须是完整 ISO 字符串（`business_deadline` 误伤）
* **代码位置**：[lib/intake/validation.ts#L311-L314](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts#L311-L314)
* **规则代码**：
  ```ts
  if (basis === "source" && !task.evidence.some((item) => item.excerpt.includes(value!)))
    fail(code, "business_deadline");
  ```
* **过度审查分析**：
  * `value` 是一个标准的完整 ISO 时间（如 `2026-11-02T15:00:00+08:00`）；
  * 真实的 PPT/Syllabus 原文只会印“*Due: 2 Nov 3pm*”或“*Week 5 Friday 15:00*”；
  * 模型提取了时间并标准化为 ISO 存入 `value`，同时标记来源依据为 `source`；
  * 后端代码在原文摘录中字面搜不到这个带时区的 ISO 字符串，判定为虚假证据，整份上传被扼杀。

---

### 3. 课件单元类型不匹配直接抛异常（`evidence_unit` 报错）
* **代码位置**：[lib/intake/validation.ts#L262](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts#L262)
* **过度审查分析**：
  * 上传 PPTX 时（系统定义 `unit: "slide"`），模型有时习惯性输出了 `unit: "page"`；
  * 后端明明已经获知源文件是 PPTX，却不做自动纠偏，而是直接抛出 `fail(code, "evidence_unit")` 中断上传！

---

### 4. 高置信度但未填摘录证据直接崩溃（`business_confidence` 报错）
* **代码位置**：[lib/intake/validation.ts#L280](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/validation.ts#L280)
* **规则代码**：`if (!confirming && c.confidence === "high" && !c.evidence.length) fail(...)`
* **过度审查分析**：
  * 如果模型对分类很有把握标了 high，但未摘录原文句子，系统直接抛出异常使任务失败，而不是优雅地将置信度降级为 medium。

---

### 5. 格式白名单极窄（排斥学习笔记与转录文本）
* **代码位置**：[lib/intake/parsing.ts#L280-L295](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/parsing.ts#L280-L295)
* **过度限制分析**：
  * `inspectUnchecked` 仅允许 `.pdf`, `.pptx`, `.docx`, `.png`, `.jpg`；
  * 学生随堂整理的 `.md` Markdown 笔记、课堂导出的 `.txt` 转录、实验数据表 `.csv`，一律被当成非法文件抛出 `415 INVALID_INPUT` 拒绝。

---

## 四、 自动导入机制的 8 重冗杂关卡

在 [lib/intake/review.ts](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/review.ts) 中，后台自动处理设有 8 类强制人工审核开关：
1. `CONFIDENCE_MEDIUM`（中等把握即卡住）
2. `CONFIDENCE_LOW`（低把握即卡住）
3. `MODEL_NOTES`（模型返回了哪怕 1 条提示或警告）
4. `SOURCE_EVIDENCE`（证据摘录为空）
5. `COURSE_CONFLICT` / `YEAR_CONFLICT` / `TERM_CONFLICT`
6. `TASK_SELECTION`（哪怕只识别出一条课前预习小建议）

**过度冗杂体现**：只要模型在 warnings 字段里输出了一条善意提示（如“*本材料较短，建议结合教材复习*”），就会触发 `MODEL_NOTES` 强制暂停后台流水线，要求学生必须手动点进详情确认，导致“后台自动处理”名存实亡。

---

## 五、 系统性弹性容错改造方案 (Resilience Blueprint)

针对上述过度审查与死锁漏洞，制定如下系统性重构策略：

### 1. 彻底解开批改死锁（优先度：最高）
* **降解 422 严重度**：后置校验如果仅是输出字段有小瑕疵，将任务状态标为可重试的 `failed` 或自动尝试二次修复，**严禁无差别落入 `unknown` 状态**；
* **松绑归档守卫**：修改 `archiveBlockedByGrade`，允许学生随时归档、清理失败或死锁的练习，把控制权归还学生。

### 2. 校验策略由“直接击毙”转向“服务端自动兼容（Sanitize & Coerce）”
* **单位自动兼容**：上传 PPTX 时若模型输出 `unit: "page"`，服务端自动纠偏为 `"slide"`，不报错；
* **错误等级收敛**：若模型输出 `incorrect + minor`，服务端静默修正为 `core`，不报错；
* **来源数组容错**：只要模型回传的来源包含了原题的引用集合，忽略数组内部的微小次序差异，不报错；
* **放宽问号正则**：追问题目只需包含至少 1 个问号即可，不强制限定“只能有 1 个且必须结尾”。

### 3. 上传链路废除正文 prose 黑名单
* 剥离 `lib/intake/validation.ts` 中针对正文字符串的危险正则 `/<\s*\/?\s*[a-z!][^>]*>/i`；
* 统一采用与批改链路一致的策略（仅转义渲染并在展示层防护，放行包含数学不等式与计算机代码的教学内容）。

### 4. 自然语言截止时间与 ISO 格式解耦
* 调整 `business_deadline` 校验：只要摘录证据证明存在日期事实，允许 `deadline.value` 存储归一化后的标准 ISO 时间，不再强求原文子串完全包含 ISO 字符串。
