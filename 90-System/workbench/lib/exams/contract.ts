import { z } from "zod";
import type { ExamIssue } from "../model-output-diagnostics";
import { validLayout } from "./parts";
export { sectionParts } from "./parts";
import { CONTRACT_VERSION, uuid } from "../stage2-contracts";

const label = z.string().trim().min(1).max(140);
const source = z
  .object({
    versionId: uuid,
    role: z.enum(["mock", "course", "syllabus"]),
    allPages: z.literal(true).optional(),
    readableOnly: z.literal(true).optional(),
    from: z.number().int().min(1).max(2000).optional(),
    to: z.number().int().min(1).max(2000).optional(),
  })
  .strict()
  .refine((s) => (s.from ?? 1) <= (s.to ?? 2000))
  .refine((s) => !s.allPages || (s.from === 1 && s.to !== undefined))
  .refine(
    (s) =>
      !s.readableOnly ||
      (!s.allPages && (s.from !== undefined || s.to !== undefined)),
  );
const inputs = z
  .object({
    courseId: uuid,
    mode: z.enum(["mock", "notes"]),
    sources: z.array(source).min(1).max(12),
  })
  .strict()
  .refine(
    (i) =>
      new Set(i.sources.map((s) => s.versionId)).size === i.sources.length &&
      i.sources.some((s) => s.role === (i.mode === "mock" ? "mock" : "course")),
  );
const section = z
  .object({
    type: label,
    level: z.enum(["foundation", "standard", "stretch"]),
    choice: z.boolean(),
    count: z.number().int().min(1).max(60),
    marks: z.number().int().min(1).max(300),
    instructions: z.string().max(300),
    partMarks: z.array(z.number().int().min(1).max(300)).max(15).optional(),
    optionCount: z.number().int().min(3).max(6).optional(),
  })
  .strict()
  .refine(validLayout);
export const blueprint = z
  .object({
    topics: z.array(label).min(1).max(24),
    rules: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
    excluded: z.string().max(800),
    unknown: z.string().max(800),
    language: label,
    difficulty: z.string().trim().min(1).max(400),
    minutes: z.number().int().min(0).max(600),
    sections: z.array(section).max(20),
  })
  .strict()
  .refine(
    (b) =>
      new Set(b.topics).size === b.topics.length &&
      b.sections.reduce((a, s) => a + s.count, 0) <= 80,
  );
export const printParts = [
  "paper",
  "sheet",
  "key",
  "notes",
  "index",
  "review",
  "formula",
] as const;
export const readExam = z
  .object({
    preview: uuid.optional(),
    coverage: uuid.optional(),
    from: z.coerce.number().int().min(1).max(2000).optional(),
    to: z.coerce.number().int().min(1).max(2000).optional(),
    page: z.coerce.number().int().min(1).max(2000).optional(),
    courseId: uuid.optional(),
    id: uuid.optional(),
    draft: z.coerce.number().int().min(1).max(80).optional(),
    book: z.coerce.number().int().min(1).max(24).optional(),
    part: z.enum(printParts).optional(),
    revision: uuid.optional(),
  })
  .strict()
  .refine(
    (i) =>
      Boolean(i.id) !== Boolean(i.courseId) &&
      (!i.draft || (Boolean(i.id) && !i.part && !i.book)) &&
      (!i.preview || Boolean(i.courseId)) &&
      (Boolean(i.coverage) || (i.from === undefined && i.to === undefined)) &&
      (i.from ?? 1) <= (i.to ?? 2000) &&
      (!i.coverage || (Boolean(i.courseId) && !i.preview && !i.page)) &&
      Boolean(i.part) === Boolean(i.book) &&
      (!i.revision || !!i.id) &&
      (!i.part || Boolean(i.id)),
  );
// Only a bounded source selection crosses the wire. Page text and storage
// references are always resolved by the server.
export const scanExam = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    action: z.literal("scan"),
    courseId: uuid,
    versionId: uuid,
    from: z.number().int().min(1).max(2000),
    to: z.number().int().min(1).max(2000),
  })
  .strict()
  .refine((s) => s.from <= s.to);
export type ScanExam = z.infer<typeof scanExam>;
export type ScanProgress = {
  checked: number;
  readable: number;
  total: number;
  busy: boolean;
};
const command = { contractVersion: z.literal(CONTRACT_VERSION), id: uuid };
export const writeExam = z.discriminatedUnion("action", [
  z.object({ ...command, action: z.literal("create"), input: inputs }).strict(),
  z
    .object({
      ...command,
      action: z.literal("confirm"),
      revision: uuid,
      plan: blueprint,
      count: z.number().int().min(1).max(12),
    })
    .strict(),
  z
    .object({
      ...command,
      action: z.enum(["advance", "cancel", "retry", "recover"]),
      revision: uuid,
    })
    .strict(),
]);
export type Plan = z.infer<typeof blueprint>;
export type Inputs = z.infer<typeof inputs>;
// A position is relative to the original scheduled unit, even during a
// sparse repair. Only numeric locators and known field names leave the server.
export type ExamProblem = {
  issue: ExamIssue;
  slot?: number;
  part?: number;
  field?:
    | "stem"
    | "ask"
    | "options"
    | "answer"
    | "steps"
    | "review"
    | "formulae"
    | "refs"
    | "topics"
    | "rules"
    | "language"
    | "difficulty"
    | "minutes"
    | "sections"
    | "partMarks"
    | "optionCount"
    | "instructions"
    | "marks"
    | "count"
    | "evidence"
    | "plan";
  section?: number;
  item?: number;
  formula?: number;
  source?: number;
  page?: number;
  line?: number;
  span?: [number, number];
};
// Public diagnostics contain no answer, provider text or worked values.
// Book and question numbers are one-based, including across sections.
export type QuestionIssue = {
  book: number;
  number: number;
  reason:
    "no_match" | "multiple_matches" | "changed_conditions" | "wrong_answer";
  source?: number;
  page?: number;
};
export type Batch = {
  id: string;
  revision: string;
  created: number;
  input: Inputs;
  state:
    | "queued"
    | "running"
    | "confirm"
    | "failed"
    | "uncertain"
    | "cancelled"
    | "complete";
  failure?:
    | "invalid"
    | "response"
    | "source"
    | "quota"
    | "service"
    | "blocked"
    | ExamIssue;
  blueprintVersion?: string;
  checkpoint?: {
    attempts: number;
    block?: "content" | "conflict" | "finish" | "tool";
    lastTokens?: number;
    remaining?: number[];
    problems?: ExamProblem[];
  };
  // Server-only decisions on the current ordinal. No provider text or answers.
  repair?: ExamIssue;
  questionIssues?: QuestionIssue[];
  questionVersions?: string[];
  // Repair an already stored paper without overwriting its original rows.
  revising?: true;
  missing?: "chapter" | "questions";
  sources: {
    title: string;
    digest: string;
    // Freeze the set of supplemental pages used at creation, never their text.
    scan?: { pages: number[]; archived: boolean };
    used: number;
    total: number;
    missing: number;
    partial: boolean;
  }[];
  evidence?: { topic: string; ref: Reference }[];
  plan?: Plan;
  count: number;
  done: number;
  formulaBooks?: number[];
  translating?: boolean;
  progress: number;
  total: number;
  attempt?: { id: string; operation: string; since: number; guide?: 2 };
};
export type Chart = {
  caption?: string;
  title: string;
  x: string;
  y: string;
  lines: { name: string; points: [number, number][] }[];
};
export type Reference = {
  source: number;
  page: number;
  unit: string;
  excerpt: string;
};
export type Question = {
  // Zero-based part indices. This is computed locally, never accepted from
  // the model and never included in a paper or response sheet.
  unverifiedParts?: number[];
  topic?: string;
  strategy?: string;
  eliminations?: string[];
  stem: string;
  options: string[];
  chart?: Chart;
  parts: {
    ask: string;
    drawing?: boolean;
    marks: number;
    answer?: string;
    answerZh?: string;
    steps?: { text: string; textZh?: string; marks: number }[];
    review?: string;
    reviewZh?: string;
  }[];
  refs?: Reference[];
  correct?: number;
};
export type Chapter = {
  concepts: {
    heading: string;
    body: string;
    bodyZh?: string;
    example: string;
    exampleZh?: string;
    check: string;
    checkZh?: string;
    focus?: string;
    condition?: string;
    formula?: string;
    pitfall?: string;
    quiz?: { prompt: string; answer: string; reason: string };
    recall?: { prompt: string; answer: string; reason: string };
    /** Derived on reading, never stored in the model receipt. */
    transfer?: { prompt: string; answer: string; reason: string };
    refs: Reference[];
    chart?: Chart;
  }[];
  index: {
    kind: "term" | "formula" | "tool";
    name: string;
    detail: string;
    refs: Reference[];
  }[];
  gaps: string;
};
export type Reading = {
  // Identical on all projections of one immutable mock paper.
  questionVersion?: string;
  formulae?: Chapter["index"];
  chapter?: Chapter;
  overview?: {
    index: Chapter["index"];
    figures: { chart: Chart; refs: Reference[] }[];
  }[];
  questions: Question[];
};
export type Part = (typeof printParts)[number];
export type BatchSummary = Pick<
  Batch,
  "id" | "state" | "created" | "count" | "done" | "questionIssues"
> & { mode: Inputs["mode"]; titles: string[] };
export function schedule(mode: Inputs["mode"], plan: Plan, count: number) {
  if (mode === "notes")
    return plan.topics.map((topic, i) => ({
      book: i + 1,
      topic,
      section: -1,
      start: 0,
      size: 0,
    }));
  return Array.from({ length: count }, (_, i) =>
    plan.sections.flatMap((s, section) => {
      const limit = s.choice ? 6 : 1;
      return Array.from({ length: Math.ceil(s.count / limit) }, (_, j) => ({
        book: i + 1,
        topic: "",
        section,
        start: j * limit,
        size: Math.min(limit, s.count - j * limit),
      }));
    }),
  ).flat();
}
export const score = (b: Plan) =>
  b.sections.reduce((a, s) => a + s.marks * s.count, 0);
