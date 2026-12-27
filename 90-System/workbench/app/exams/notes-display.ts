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
    const got = add(recall, c.recall);
    if (!add(apply, c.quiz) && !got) add(recall, retrieval(c, body, english));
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
