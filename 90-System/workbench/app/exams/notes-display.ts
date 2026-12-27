import { examLanguage } from "../../lib/exams/language";
import { splitStudyMath } from "../../lib/study-math";
import type { Batch, Chapter } from "../../lib/exams/contract";
import { unitName } from "./client";

// Keep the full first citation and all quotations and page numbers. A second
// filename line can otherwise push the review reminder onto a page of its own.
export function chapterDisplay(batch: Batch, chapter?: Chapter) {
  const seen = new Set<number>();
  const references = chapter?.concepts.map(({ refs }) =>
    refs.map(({ source, page, unit, excerpt }) => {
      const first = !seen.has(source);
      seen.add(source);
      const label =
        batch.sources.length === 1
          ? first
            ? batch.sources[0].title
            : "同一资料"
          : "资料 " +
            source +
            (first ? " · " + batch.sources[source - 1].title : "");
      return {
        id: "exam-source-" + source,
        first,
        label,
        location: unitName(unit, page),
        excerpt,
      };
    }),
  );
  const gaps = chapter?.gaps?.trim();
  const unknown = batch.plan?.unknown?.trim();
  const warnings: [string, string][] = [];
  // Keep separate caveats, including case-sensitive quantities, verbatim.
  if (gaps && gaps === unknown) warnings.push(["资料未说明，请先核实", gaps]);
  else {
    if (gaps) warnings.push(["缺少依据", gaps]);
    if (unknown) warnings.push(["待核实", unknown]);
  }
  return { references, warnings };
}

type Concept = Chapter["concepts"][number];
type Check = NonNullable<Concept["quiz"]>;
const han = /\p{Script=Han}/u;

// Legacy chapters often repeat entire paragraphs. Keep unique givens,
// equations and step labels in the original when the translation omits them.
function concise(original: string, translation?: string) {
  const text = translation ? original + "\n" + translation : original;
  const at = text.search(/(?:\n|\.\s+)(?=\s*\p{Script=Han})/u);
  if (at < 1 || han.test(text.slice(0, at))) return text;
  const first = text.slice(0, at);
  if (/[:：<>—]|\w\.\w{2,5}\b/u.test(first)) return text;
  const second = text.slice(at).replace(/^[.\s]+/u, "");
  const facts = first.match(/\d+(?:\.\d+)?/gu) ?? [];
  if (
    facts.some((n) => !second.includes(n)) ||
    splitStudyMath(first).some((p) => p.expression && !second.includes(p.raw))
  )
    return text;
  return second;
}

function steps(text: string) {
  // Only break prose. A display equation may contain punctuation or line breaks.
  let current = "";
  const rows: string[] = [];
  const flush = () => {
    const s = current
      .trim()
      .replace(
        /^(?:step\s*\d+|步骤\s*\d+|第[一二三四五六七八九十\d]+步)[.、:：)\s]+/iu,
        "",
      );
    if (s) rows.push(s);
    current = "";
  };
  const detailed = text.split("\n").length > 2;
  for (const part of splitStudyMath(text)) {
    if (part.expression) {
      current += part.raw;
      continue;
    }
    const chunks = part.raw.split(
      detailed ? /\n+/u : /\n+|(?<=[。！？])|(?<=[.!?]) +(?=[A-Z])/u,
    );
    chunks.forEach((s, i) => {
      if (i) flush();
      current += s;
    });
  }
  flush();
  return rows;
}

// Recall a fact the chapter actually states. Never promote free-form legacy
// hints or a question with its solution attached to a standalone quiz.
function retrieval(c: Concept, body: string, english: boolean): Check {
  const lines = steps(body);
  const selected =
    (!english && lines.find((s) => han.test(s))) || lines[0] || body;
  const statement = english ? selected : concise(selected);
  const example = english ? c.example : concise(c.example, c.exampleZh);
  // Use the actual given amounts as a scenario when the explanation
  // describes the quantities. Do not strip prices from the source example.
  const relation =
    /^(.{2,32}?)(?:取决于|是指|定义为|等于)([^。！？\n]{2,60})。?$/u.exec(
      statement,
    );
  if (!english && relation && !statement.includes("$"))
    return {
      prompt: "填空。" + statement.replace(relation[1], "________"),
      answer: relation[1],
      reason: example,
    };
  if (!english && c.heading.includes("·") && han.test(statement)) {
    const name = c.heading.split("·").at(-1)!.trim();
    if (name.length > 1 && statement.includes(name))
      return {
        prompt: "填空。" + statement.replace(name, "________"),
        answer: name,
        reason: example,
      };
  }
  const rule =
    /^(.{2,24}?(?:的斜率|的价格|的数量|的截距))((?:不随|随|保持|恒为).{2,35})[。.]$/u.exec(
      statement,
    );
  if (!english && rule && !statement.includes("$"))
    return {
      prompt: rule[1] + "如何变化？请给出理由。",
      answer: rule[2] + "。",
      reason: example,
    };
  const math = splitStudyMath(statement).find((s) => s.expression);
  if (
    math &&
    statement.replace(math.raw, "").trim().length > 5 &&
    !statement.replace(math.raw, "").includes(math.raw)
  ) {
    return {
      prompt:
        (english ? "Fill in the missing expression. " : "补全下列关系式。") +
        statement.replace(math.raw, "________"),
      answer: math.raw,
      reason: c.condition || c.focus || statement,
    };
  }
  return {
    prompt: english
      ? "State the main result for “" +
        c.heading +
        "” and illustrate it with an example."
      : "请用一句话说明「" + c.heading + "」的核心结论，并举一例说明。",
    answer: statement,
    reason: example,
  };
}

// Vary repeated true/false prompts using a relationship explicitly taught
// in this chapter. The question supplies its own notation and assumptions.
function formulaRecall(c: Concept, en: boolean): Check | undefined {
  const f = c.formula ?? "";
  const text = (zh: string, english: string) => (en ? english : zh);
  if (/y_2-y_1/u.test(f) && /x_2-x_1/u.test(f))
    return {
      prompt: text(
        "直线经过 $(x_1,y_1)$ 与 $(x_2,y_2)$，$x_1\\ne x_2$。补全斜率公式 $m=$ ______，说明分子和分母怎样保持方向一致。",
        "A line contains $(x_1,y_1)$ and $(x_2,y_2)$ with $x_1\\ne x_2$. Complete $m=$ ______. Explain the subtraction order.",
      ),
      answer: "$m=(y_2-y_1)/(x_2-x_1)$",
      reason: text(
        "从第一点到第二点，横向变化是 $x_2-x_1$，纵向变化是 $y_2-y_1$。只反转其中一个差会改变斜率的符号。",
        "Take both changes from the first point to the second. Reversing just one difference changes the sign.",
      ),
    };
  if (/a\(x-h\)\^2/u.test(f) && /h=-/u.test(f))
    return {
      prompt: text(
        "把 $ax^2+bx+c$ 写成 $a(x-h)^2+k$，其中 $a\\ne0$。补全 $h=$ ______。用一次项系数解释符号。",
        "Write $ax^2+bx+c$ as $a(x-h)^2+k$, with $a\\ne0$. Complete $h=$ ______. Check the linear coefficient.",
      ),
      answer: "$h=-b/(2a)$",
      reason: text(
        "展开后一次项为 $-2ahx$，比较系数得 $-2ah=b$。",
        "The linear term is $-2ahx$, hence $-2ah=b$.",
      ),
    };
  if (/P=a-bQ/u.test(f) && /P=c\+dQ/u.test(f))
    return {
      prompt: text(
        "竞争市场反需求为 $P=a-bQ$，反供给为 $P=c+dQ$，$a>c\\ge0$、$b,d>0$。填空并说明理由。均衡数量 $Q^*=$ ______。",
        "Inverse demand is $P=a-bQ$ and supply $P=c+dQ$, with $a>c\\ge0$ and $b,d>0$. Complete $Q^*=$ ______ and justify.",
      ),
      answer: "$Q^*=(a-c)/(b+d)$",
      reason: text(
        "同一数量对应同一价格。由 $a-bQ=c+dQ$ 得 $(b+d)Q=a-c$。",
        "Equate both prices at the same quantity. From $a-bQ=c+dQ$ obtain $(b+d)Q=a-c$.",
      ),
    };
  if (/Q_d\(P_c\)-Q_s\(P_c\)/u.test(f) && /短缺|shortage/iu.test(f))
    return {
      prompt: text(
        "最高限价 $P_c$ 生效时，每周需求量为 $Q_d(P_c)$，供给量为 $Q_s(P_c)$，所有供给都售出。短缺量为 ______，成交量为 ______。",
        "At a binding ceiling $P_c$, weekly demand is $Q_d(P_c)$ and supply is $Q_s(P_c)$. All supply sells. Shortage = ______. Sales = ______.",
      ),
      answer: "$Q_d(P_c)-Q_s(P_c)$, $Q_s(P_c)$",
      reason: text(
        "成交的每一单位满足一单位需求。剩余需求构成短缺，短缺量与成交量相加等于需求量。",
        "Subtract the units sold from desired purchases. Shortage plus sales equals demand.",
      ),
    };
}

// One projection shared by online reading, printing and the downloadable PDF.
export function studyGuide(batch: Batch, chapter: Chapter) {
  const language = examLanguage(batch.plan?.language ?? "");
  const english = language === "en";
  const short = (s: string, zh?: string) => (english ? s : concise(s, zh));
  const recall: Check[] = [],
    apply: Check[] = [];
  const seen = new Set<string>();
  const add = (into: Check[], q?: Check) => {
    if (!q || seen.has(q.prompt)) return false;
    seen.add(q.prompt);
    into.push(q);
    return true;
  };
  let needFormula = chapter.concepts.filter((c) => c.recall).length >= 3;
  let challenged = false;
  const units = chapter.concepts.map((c) => {
    const body = short(c.body, c.bodyZh);
    const first = steps(body)[0];
    const focus =
      c.focus ||
      (first?.length <= 170 &&
      !/[:：—<>]/u.test(first) &&
      !/\w\.\w{2,5}\b/u.test(first)
        ? first
        : c.heading);
    const example = steps(short(c.example, c.exampleZh));
    const terms =
      language === "bilingual"
        ? chapter.index
            .filter(
              (i) =>
                i.kind === "term" &&
                !c.heading.toLowerCase().includes(i.name.toLowerCase()) &&
                c.body.toLowerCase().includes(i.name.toLowerCase()),
            )
            .map((i) => i.name)
            .slice(0, 3)
        : [];
    let prompt = c.recall;
    if (prompt && needFormula) {
      const fill = formulaRecall(c, english);
      if (fill) {
        prompt = fill;
        needFormula = false;
      }
    } else if (
      prompt &&
      !english &&
      !challenged &&
      /^不成立/u.test(prompt.answer) &&
      /^(?:判断|命题)/u.test(prompt.prompt)
    ) {
      const claim = prompt.prompt
        .replace(/^(?:判断(?:命题|并说明理由)?|命题)[：:]\s*/u, "")
        .replace(/(?:该命题)?是否成立[？?]$/u, "");
      if (!/[?？]/u.test(claim)) {
        prompt = {
          prompt: "指出下面说法的错误，并用条件或反例修正。" + claim,
          answer: prompt.reason,
          reason: "",
        };
        challenged = true;
      }
    }
    const got = add(recall, prompt);
    const quiz =
      c.quiz && c.checkZh && c.check === c.quiz.prompt
        ? { ...c.quiz, prompt: short(c.quiz.prompt, c.checkZh) }
        : c.quiz;
    if (!add(apply, quiz) && !got) add(recall, retrieval(c, body, english));
    return {
      heading: c.heading,
      focus,
      condition: c.condition,
      body: body === focus ? "" : body,
      formula: c.formula,
      example,
      pitfall: c.pitfall,
      transfer: c.transfer,
      chart: c.chart,
      terms,
    };
  });
  const formulas = chapter.index.filter((i) => i.kind === "formula");
  return { english, units, checks: [...recall, ...apply], formulas };
}
