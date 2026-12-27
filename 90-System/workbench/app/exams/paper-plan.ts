import {
  score,
  type Batch,
  type Part,
  type Plan,
  type Question,
  type Reading,
  type Reference,
} from "../../lib/exams/contract";
import { examLanguage } from "../../lib/exams/language";

// Older blueprints mix authoring directions and candidate instructions.
// Filter only the paper's display copy. Keep the original for editing,
// generation, mark allocation and layout validation.
function candidateText(text: string) {
  let authoring = false,
    compact = false;
  return text
    .split(/(?<=[.!?])(?=\s)|(?<=[。！？;；\n])/u)
    .filter((clause) => {
      const s = clause.trim().normalize("NFKC");
      const continuation =
        authoring &&
        /^(?:provide|include|write)\s+(?:explanations and notes|notes and explanations|worked answers)\s+in (?:English and Chinese|Chinese and English)[.;!]?$/iu.test(
          s,
        );
      authoring =
        /^(?:please\s+)?(?:write|generate|create|draft|set)\s+(?:(?:English|Chinese|bilingual)\s+questions|questions in (?:English|Chinese))[.;!]?$/iu.test(
          s,
        );
      const scenario = compact && /^no custom scenario[.;!]?$/iu.test(s);
      compact =
        /^(?:use|generate)\s+(?:the\s+|a\s+)?compact\s+[a-z]+\s+model\b.*\b(?:targets?\s*["'“\[]|integer parameters\b)/iu.test(
          s,
        );
      return !(authoring || continuation || compact || scenario);
    })
    .join("")
    .trim();
}

export function documentPlan(
  batch: Batch,
  part: Part,
  reading?: Reading,
): Plan {
  const plan = batch.plan!;
  if (part !== "paper" || batch.input.mode !== "mock") return plan;
  const choiceOnly =
    plan.sections.length > 0 && plan.sections.every((s) => s.choice);
  const prompts =
    reading?.questions
      .flatMap((q) => [q.stem, ...q.options, ...q.parts.map((p) => p.ask)])
      .join(" ") ?? "";
  const figures =
    reading?.questions.some((q) => q.chart) ||
    /\b(?:axes|axis|curves?|diagrams?|graphs?)\b|坐标轴|曲线|图示/iu.test(
      prompts,
    );
  const money =
    /[£€¥]|\$\s*\d+(?=[ ,.;]|$)|\b(?:dollars?|pounds?|pence|USD|GBP|CNY)\b|金额|英镑|美元|人民币/iu.test(
      prompts,
    );
  const instructions = (value: string) => {
    const text = candidateText(value);
    if (!choiceOnly) return text;
    return text
      .split(/(?<=[.!?])(?=\s)|(?<=[。！？;；\n])/u)
      .filter((clause) => {
        if (
          !figures &&
          /\b(?:axes|axis|curves?|diagrams?|graphs?)\b|坐标轴|曲线|图示/iu.test(
            clause,
          )
        )
          return false;
        if (
          !money &&
          /\b(?:currency|monetary|dollars?|pounds?|pence)\b|货币|金额|英镑|美元/iu.test(
            clause,
          )
        )
          return false;
        return !/\b(?:draw|sketch|label|plot|show (?:all |your |the )?(?:steps?|work(?:ing|ings)?|calculations?|reasoning|method)|explain your|justify|written response|short answer|essay|marks? each|minutes?)\b|作图|画出|绘制|标注坐标|写出|展示|演算|计算过程|说明理由|简答|论述|分钟|每题\s*\d+\s*分/iu.test(
          clause,
        );
      })
      .join("")
      .trim();
  };
  const rules = plan.rules?.map(instructions).filter(Boolean) ?? [];
  if (
    choiceOnly &&
    !rules.some((s) =>
      /(?:select|choose|mark)\s+(?:exactly\s+)?one\b|单选|只选|仅选/iu.test(s),
    )
  )
    rules.unshift(
      examLanguage(plan.language) === "zh"
        ? "每题只选一项，在答题卡上标明答案。"
        : "Choose one option for each question. Mark it on the answer sheet.",
    );
  return {
    ...plan,
    rules,
    sections: plan.sections.map((section) => ({
      ...section,
      instructions: instructions(section.instructions),
    })),
  };
}

export function timeBudget(plan: Plan, marks: number) {
  const minutes = Math.round((10 * plan.minutes * marks) / score(plan)) / 10;
  return "作答预算 " + (minutes || "不足 0.1") + " 分钟";
}
// Preserve the provider's study advice but distinguish a practice estimate
// from the candidate's actual time allocation in this version of the paper.
export function reviewAdvice(text: string, label = "解题策略") {
  const estimate =
    /(?:\d|[一二三四五六七八九十两半])\s*(?:分钟|mins?\b|minutes?\b)/iu.test(
      text,
    );
  return label + (estimate ? "与熟练参考用时" : "") + "　" + text;
}
export function answerLetter(q: Question) {
  return q.unverifiedParts?.includes(0)
    ? "待核对"
    : String.fromCharCode(64 + q.correct!);
}
export function sourceNote(batch: Batch, r: Reference) {
  const role = batch.input.sources?.[r.source - 1]?.role;
  return role === "mock"
    ? "原题定位（题型参考）"
    : role === "syllabus"
      ? "范围参考"
      : "概念参考";
}
export function sourceQuote(batch: Batch, r: Reference) {
  // Original samples are indexed by a bounded line, which may straddle
  // unrelated exercises. Don't present a clipped list of options as proof.
  if (
    batch.input.sources?.[r.source - 1]?.role === "mock" ||
    /(?:^|\s)(?:[A-F][.)、:]|\([A-F]\)|(?:Q(?:uestion)?\s*)?\d{1,3}[.)、:])\s/iu.test(
      r.excerpt,
    )
  )
    return "";
  return "“" + r.excerpt + "”";
}
export function valueNote(q: Question) {
  return /\d/u.test(
    [q.stem, ...q.parts.map((p) => p.ask), ...q.options].join(" "),
  )
    ? "新编数值以本题题设为准，原页仅供参考。"
    : "";
}
export function currentEdition(batch: Batch, book: number, reading: Reading) {
  const version = batch.questionVersions?.[book - 1];
  return (
    (batch.input.mode !== "mock" || Boolean(reading.questionVersion)) &&
    !batch.questionIssues?.some((i) => i.book === book) &&
    (!version || reading.questionVersion === version)
  );
}
