import { renderStudyMath, splitStudyMath } from "../../lib/study-math";
import { z } from "zod";
import {
  examReasons,
  modelOutputDiagnostic,
  unsafeModelOutput,
  type ExamIssue,
} from "../../lib/model-output-diagnostics";

export const correction: Record<ExamIssue, string> = {
  exam_format:
    "Use one complete JSON object. Shorten prose. Escape quotes, newlines and mathematical backslashes.",
  exam_schema:
    "Use the exact field names and types in the requested shape. Omit unused optional fields.",
  exam_reference:
    "Use exact source, page and line numbers from the supplied pages. In notes cite course evidence on every item.",
  exam_math:
    "Use simple valid KaTeX inside dollar delimiters. Spell out currency and keep operators inside the delimiters.",
  exam_chart:
    "Check axes, ordered paired points, slopes and intercepts against the example or task.",
  exam_answer:
    "Recompute every equality and solution from the final givens. Verify distinct choices and their key.",
  exam_language:
    "Match the confirmed language, preserving each number, sign, condition and placeholder.",
  exam_layout:
    "Match the assigned number of questions, options, part marks and step totals exactly.",
  exam_originality:
    "Choose a different scenario and reasoning path from the source and previous questions.",
  exam_scope: "Use the exact assigned topic title and learning objective.",
  exam_leak: "Keep answers and hints out of prompts, charts and paper fields.",
};

// Expose only a closed, user-facing category. Never copy a provider
// diagnostic, arbitrary field name, or sample of rejected text to the batch.
export function blockingCategory(error: unknown) {
  switch (modelOutputDiagnostic(error)?.reason) {
    case "forbidden_text":
      return "content";
    case "json_duplicate_key":
      return "conflict";
    case "envelope_finish":
      return "finish";
    case "envelope_tools":
      return "tool";
  }
}

export function examIssue(error: unknown) {
  if (error instanceof z.ZodError) {
    const path = error.issues[0]?.path ?? [];
    if (path.includes("refs") || path.includes("ref")) return "exam_reference";
    if (path.includes("chart")) return "exam_chart";
    return "exam_schema";
  }
  const reason = modelOutputDiagnostic(error)?.reason;
  if (blockingCategory(error)) return "blocked";
  if (reason?.startsWith("json_") || reason === "output_bound")
    return "exam_format";
  return examReasons.find((value) => value === reason);
}

export function rejectOutput(error: unknown, fallback: ExamIssue): never {
  if (modelOutputDiagnostic(error)) throw error;
  return unsafeModelOutput(
    error instanceof z.ZodError ? (examIssue(error) as ExamIssue) : fallback,
  );
}

// Single-dollar math with padding isn't recognised by the shared display
// parser. Keep currencies intact and only canonicalise a delimited expression
// that both the browser and PDF renderer will actually consume.
function examText(value: string) {
  return splitStudyMath(value)
    .map((p) => {
      if (p.expression) return p.raw;
      return p.raw.replace(
        /(?<![\\$])\$([^$\r\n]{1,3000})\$(?![\d$])/gu,
        (raw, body: string) => {
          const expression = body.trim();
          if (
            !expression ||
            expression === body ||
            !/[\\=+*/^<>_−-]|^[a-z]$|^\d+(?:\.\d+)?$/iu.test(expression) ||
            !renderStudyMath(expression)
          )
            return raw;
          return "$" + expression + "$";
        },
      );
    })
    .join("");
}

type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields =>
  !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown) =>
  typeof v === "string" && /^[1-9]\d{0,5}$/u.test(v.trim()) ? Number(v) : v;

// A few providers quote JSON integers on the planning pass as well.
// Apply exactly the same bounded conversions before strict validation.
// Keep topic titles verbatim, including titles consisting of digits.
function numbers(value: Fields, keys: string[]) {
  for (const key of keys) if (key in value) value[key] = integer(value[key]);
}
export function normalizeExamPlan(raw: unknown) {
  if (!object(raw) || !object(raw.plan)) return raw;
  const unit = structuredClone(raw);
  const plan = unit.plan as Fields;
  if (plan.minutes === "0") plan.minutes = 0;
  else numbers(plan, ["minutes"]);
  if (Array.isArray(plan.sections)) {
    for (const s of plan.sections) {
      if (!object(s)) continue;
      numbers(s, ["count", "marks", "optionCount"]);
      // This free-text field has an empty editable form. Preserve every
      // constraint in a list; leave malformed or oversized values to Zod.
      // checkReply has already inspected the unmodified provider envelope.
      if (s.instructions == null) s.instructions = "";
      else if (
        Array.isArray(s.instructions) &&
        s.instructions.every((item) => typeof item === "string")
      )
        s.instructions = s.instructions.join("\n");
      if (Array.isArray(s.partMarks)) s.partMarks = s.partMarks.map(integer);
      for (const field of ["optionCount", "partMarks"])
        if (s[field] === null) delete s[field];
    }
  }
  if (Array.isArray(unit.evidence)) {
    for (const item of unit.evidence) {
      if (!object(item)) continue;
      if (Array.isArray(plan.topics) && !plan.topics.includes(item.topic))
        numbers(item, ["topic"]);
      if (object(item.ref)) numbers(item.ref, ["source", "page", "line"]);
    }
  }
  return unit;
}

// Normalize only unambiguous representations of provider fields. Do not
// coerce user commands or guess an answer, page, award or quotation. The
// strict schemas and all semantic checks still see every unknown field.
export function normalizeExamUnit(raw: unknown, notes: boolean, guide = false) {
  if (!object(raw)) return raw;
  const unit = structuredClone(raw);
  // Some bilingual replies encode a literal backslash-n at the paragraph
  // boundary. Do not touch reference strings or commands such as \\neq.
  function paragraphs(row: unknown) {
    if (!object(row)) return;
    for (const key of [
      "body",
      "example",
      "check",
      "focus",
      "condition",
      "pitfall",
      "formula",
      "reason",
      "prompt",
      "detail",
      "gaps",
      "answer",
      "review",
      "text",
      "strategy",
      "stem",
      "ask",
    ]) {
      const text = row[key];
      if (typeof text === "string")
        row[key] = examText(
          text.replace(
            /(?<!\\)(?:\\r)?\\n(?=\s|\p{Script=Han}|(?:Chinese|English):)/gu,
            "\n",
          ),
        );
    }
  }
  if (notes && !("questions" in unit) && "exercises" in unit) {
    unit.questions = unit.exercises;
    delete unit.exercises;
  }
  if (notes && object(unit.chapter)) {
    const c = unit.chapter;
    paragraphs(c);
    if (guide && Array.isArray(c.concepts))
      for (const concept of c.concepts) {
        if (!object(concept)) continue;
        const blank = (v: unknown) =>
          v == null || (typeof v === "string" && !v.trim());
        for (const k of [
          "focus",
          "condition",
          "pitfall",
          "formula",
          "recall",
          "quiz",
        ])
          if (blank(concept[k])) delete concept[k];
        if (
          Array.isArray(concept.example) &&
          concept.example.every((v) => typeof v === "string")
        )
          concept.example = concept.example.join("\n");
        if (blank(concept.check)) delete concept.check;
        if (object(concept.check) && !("quiz" in concept)) {
          concept.quiz = concept.check;
          delete concept.check;
        }
        for (const key of ["quiz", "recall"]) {
          const quiz = concept[key];
          if (!object(quiz)) continue;
          if (!("prompt" in quiz) && "question" in quiz) {
            quiz.prompt = quiz.question;
            delete quiz.question;
          }
          if (!("reason" in quiz) && "explanation" in quiz) {
            quiz.reason = quiz.explanation;
            delete quiz.explanation;
          }
          if (
            typeof quiz.answer === "boolean" ||
            (typeof quiz.answer === "number" &&
              Number.isFinite(quiz.answer) &&
              Math.abs(quiz.answer) <= Number.MAX_SAFE_INTEGER)
          )
            quiz.answer = String(quiz.answer);
          paragraphs(quiz);

          // Missing solutions fall back to local retrieval practice, never a guessed answer.
          if (
            Object.keys(quiz).every((k) =>
              ["prompt", "reason", "answer"].includes(k),
            ) &&
            [quiz.prompt, quiz.answer, quiz.reason].some(blank)
          ) {
            delete concept[key];
          } else if (key === "quiz") concept.check ??= quiz.prompt;
        }
        concept.check ??= concept.heading;
      }
    if (!("questions" in unit) && "questions" in c) {
      unit.questions = c.questions;
      delete c.questions;
    }
    c.index ??= [];
    c.gaps ??= "";
    if (Array.isArray(unit.formulae) && !unit.formulae.length)
      delete unit.formulae;
  }
  if (object(unit.questions)) unit.questions = [unit.questions];
  if (!notes && unit.formulae === null) delete unit.formulae;
  function fields(value: unknown) {
    if (!object(value)) return;
    paragraphs(value);
    if (object(value.refs)) value.refs = [value.refs];
    if (Array.isArray(value.refs))
      for (const r of value.refs) {
        if (object(r)) numbers(r, ["source", "page", "line"]);
      }
    if (value.chart === null) delete value.chart;
    if (object(value.chart) && Array.isArray(value.chart.lines))
      for (const line of value.chart.lines) {
        if (!object(line)) continue;
        for (const key of ["xs", "ys"])
          if (Array.isArray(line[key]))
            line[key] = line[key].map((v) =>
              typeof v === "string" &&
              /^-?(?:0|[1-9]\d{0,7})(?:\.\d{1,12})?$/u.test(v)
                ? Number(v)
                : v,
            );
      }
  }
  const chapter = object(unit.chapter) ? unit.chapter : undefined;
  for (const list of [chapter?.concepts, chapter?.index, unit.formulae])
    if (Array.isArray(list)) list.forEach(fields);
  if (Array.isArray(unit.questions))
    for (const q of unit.questions) {
      if (!object(q)) continue;
      fields(q);
      if ("model" in q) {
        // Only a market defines both the shortage target and a price cap.
        // Some notes replies copy "line" from the example envelope. Keep
        // every parameter and all compiler/domain/citation checks intact.
        const m = q.model;
        // A vertex does not depend on the display radius. As for vertex
        // choices, use one unit on each side only for the illustrative graph.
        if (
          guide &&
          object(m) &&
          m.type === "quadratic" &&
          Array.isArray(m.values) &&
          m.values.length === 3 &&
          Array.isArray(m.targets) &&
          m.targets.length === 1 &&
          m.targets[0] === "vertex"
        )
          m.values.push(1);
        if (
          guide &&
          object(m) &&
          m.type === "line" &&
          Number.isSafeInteger(m.cap) &&
          Array.isArray(m.targets) &&
          m.targets.length === 1 &&
          m.targets[0] === "shortage" &&
          typeof q.topic === "string" &&
          /ceiling|price cap|shortage|最高限价|价格上限|短缺/iu.test(q.topic)
        )
          m.type = "market";
        continue;
      }
      for (const key of ["strategy", "eliminations", "correct"])
        if (q[key] === null) delete q[key];
      q.options ??= [];
      for (const key of ["options", "eliminations"]) {
        const items = q[key];
        if (Array.isArray(items))
          q[key] = items.map((x) => (typeof x === "string" ? examText(x) : x));
      }
      if ("correct" in q)
        q.correct =
          typeof q.correct === "string" && /^[A-F]$/u.test(q.correct)
            ? q.correct.charCodeAt(0) - 64
            : integer(q.correct);
      if (Array.isArray(q.parts))
        for (const part of q.parts) {
          if (!object(part)) continue;
          if (
            guide &&
            Array.isArray(part.refs) &&
            Array.isArray(q.refs) &&
            JSON.stringify(part.refs) === JSON.stringify(q.refs)
          )
            delete part.refs;
          paragraphs(part);
          part.marks = integer(part.marks);
          if (Number.isSafeInteger(part.answer))
            part.answer = String(part.answer);
          if (Array.isArray(part.steps))
            for (const step of part.steps)
              if (object(step)) {
                paragraphs(step);
                step.marks = integer(step.marks);
              }
        }
    }
  return unit;
}
