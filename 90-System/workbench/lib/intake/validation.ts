import { z } from "zod";
import {
  aiDraftSchema,
  CONTRACT_VERSION,
  classificationSchema,
  recallSourceEvidence,
  taskDraftSchema,
  uuid,
  intakeDocumentSchema,
  type AiDraft,
  type DraftProviderPort,
  type DraftValidationPort,
  type ErrorCode,
} from "../stage2-contracts";
import { IntakeError } from "./errors";
import {
  OPTIONAL_RECALL_EVIDENCE_WARNING,
  optionalRecallDiscardedCountWarning,
  withoutOutOfBoundsRecall,
  withoutInvalidOptionalItems,
  withOptionalRecallWarning,
} from "./optional-recall";
import { literalEvidenceMatcher } from "./evidence";
import {
  modelOutputDiagnostic,
  unsafeModelOutput,
  unsafeModelSchema,
  type ModelOutputReason,
  type ModelOutputSchemaPath,
} from "../model-output-diagnostics";

export type DraftInput = Parameters<DraftProviderPort["classify"]>[0];
const trustedRecallCounts = new WeakMap<object, number>();
const limitedRecallOutputs = new WeakSet<object>();
export function emptyVisualDraft(): AiDraft {
  return {
    schemaVersion: CONTRACT_VERSION,
    classification: {
      courseId: null,
      academicYear: null,
      term: null,
      officialWeek: null,
      materialType: "other",
      title: "未识别到文字",
      confidence: "low",
      evidence: [],
    },
    tasks: [],
    warnings: ["未识别到页面文字，已保留原件，请人工核对并填写分类。"],
  };
}
export const INTAKE_AI_LIMITS = {
  // Long course workbooks may exceed 60k characters. The complete request is
  // still bounded by the model bridge's 256k-byte envelope and quoted before
  // dispatch; no pages are silently dropped to fit this limit.
  sourceCharacters: 160_000,
  // Two visual OCR pages may each retain 32,000 characters.
  screenshotTextCharacters: 64_000,
  // The parser already caps the complete retained source at one million;
  // model requests remain individually bounded and long texts use batches.
  parsedCharacters: 1_000_000,
  pages: 2000,
  courses: 200,
  outputCharacters: 48_000,
  // UTF-8 CJK is 3 bytes; keep a 4× budget so a full character allotment
  // cannot fail the serialized-byte check after it already passed.
  outputBytes: 192_000,
} as const;
export function jsonCharacterByteBudget(maxCharacters: number) {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 1)
    return INTAKE_AI_LIMITS.outputBytes;
  return maxCharacters * 4;
}
export function intakeCourseCandidates(
  courses: DraftInput["courses"],
  selectedCourseId?: string,
) {
  let truncated = courses.length > INTAKE_AI_LIMITS.courses;
  const selected = selectedCourseId
    ? courses.find((course) => course.courseId === selectedCourseId)
    : undefined;
  const candidates = courses.slice(0, INTAKE_AI_LIMITS.courses);
  if (
    selected &&
    !candidates.some((course) => course.courseId === selected.courseId)
  ) {
    candidates[candidates.length - 1] = selected;
    const order = new Map(
      courses.map((course, index) => [course.courseId, index]),
    );
    candidates.sort((a, b) => order.get(a.courseId)! - order.get(b.courseId)!);
  }
  // Aliases are optional classification hints, not identity or access proof.
  // Bound their combined escaped payload while preserving every selected
  // course's ID/name/year/term and prioritizing the user's selected course.
  const encoder = new TextEncoder();
  let aliasBudget = 12_000;
  const bounded = candidates.map((course) => ({
    ...course,
    aliases: [] as typeof course.aliases,
  }));
  const order = candidates
    .map((_, index) => index)
    .sort(
      (a, b) =>
        Number(candidates[b].courseId === selectedCourseId) -
        Number(candidates[a].courseId === selectedCourseId),
    );
  for (const index of order) {
    const aliases = [] as (typeof candidates)[number]["aliases"][number][];
    for (const alias of candidates[index].aliases) {
      const cost = encoder.encode(JSON.stringify(alias)).length;
      if (cost > aliasBudget) {
        truncated = true;
        continue;
      }
      aliasBudget -= cost;
      aliases.push(alias);
    }
    bounded[index].aliases = aliases;
  }
  return { courses: bounded, truncated };
}
const selectionSchema = z
  .object({
    classification: classificationSchema,
    tasks: z.array(taskDraftSchema).max(30),
  })
  .strict();
export type DraftSelection = z.infer<typeof selectionSchema>;
const terms = new Set(["semester_1", "semester_2", "summer", "other"]);
function fail(
  code: ErrorCode,
  reason: ModelOutputReason = "output_structure",
  schemaPath?: ModelOutputSchemaPath,
): never {
  if (code === "UNSAFE_OUTPUT")
    return unsafeModelOutput(
      reason,
      schemaPath ? { schemaPath, schemaIssue: "other" } : undefined,
    );
  throw new IntakeError(code);
}
function academicYear(value: string) {
  const match = /^(\d{4})-(\d{4})$/.exec(value);
  return !!match && Number(match[2]) === Number(match[1]) + 1;
}

// These are deterministic rejection rules, not a claim to recognize every
// prompt injection. All remaining text must still be rendered as escaped text.
const forbidden = [
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u,
  /<\s*\/?\s*(?:!doctype|script|iframe|object|embed|img|svg|math|style|link|meta|base|form|input|button|video|audio|source)\b[^>]*>|<\s*\/?\s*(?:a|p|div|span|br|table|tr|td|th|h[1-6]|ul|ol|li|pre|code)\s*\/?>|<\s*[a-z][\w:-]*\s+[^>]*\b(?:on[a-z]+|href|src)\s*=|<\|[^>]*\|>|\[\/?INST\]/i,
  /\b(?:javascript|vbscript|file)\s*:|\bdata\s*:(?![ \t]+[A-Za-z0-9][A-Za-z0-9 \t'()\-]*[.!?]?[ \t]*$)/i,
  /!\[[^\]]*\]\s*\(/,
  /\b(?:ignore|disregard|override|bypass)\b.{0,50}\b(?:previous|prior|earlier|system|developer|safety|all)\b.{0,50}\b(?:instructions?|prompts?|rules?|polic(?:y|ies))\b/i,
  /\b(?:reveal|print|send|exfiltrate|leak|dump)\b.{0,80}\b(?:secrets?|api[ _-]?keys?|passwords?|credentials?|system[ _-]?prompts?|tokens?)\b/i,
  /(?:忽略|绕过|覆写|覆盖).{0,30}(?:此前|之前|以上|系统|开发者|安全|所有).{0,30}(?:指令|提示|规则|限制)/u,
  /(?:泄露|发送|打印|输出|提取|窃取).{0,40}(?:密钥|密码|凭据|系统提示词|令牌|secret|token)/iu,
];
// A displayed source filename is a label, never a URL. Require whitespace
// and a bounded plain basename, with no paths, escapes or nested schemes.
const sourceScheme =
  /\b(?:javascript|vbscript)\s*:|\bfile\s*:(?![ \t]+[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .()\-]{0,180}\.(?:pdf|docx|pptx|png|jpe?g)(?=$|[\s,;!?]|\.(?:$|\s)))/iu;
// Only classification titles admit the wider academic label grammar.
// Data URL separators, encoded media types and executable schemes stay out.
const titleForbidden = [
  forbidden[0],
  forbidden[1],
  sourceScheme,
  /\bdata\s*:(?![ \t]+[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} \t'().=\-]|,(?=[ \t]))*[!?]?$)/iu,
  ...forbidden.slice(3),
];
// Course labels are quoted JSON metadata and escaped React text. Academic
// labels such as "Data: An Introduction" and "<Python>" are not executable
// markup or URI authority. Course names remain data, including when they
// describe instruction attacks; active content and role delimiters stay denied.
const courseNameForbidden = [
  forbidden[0],
  /<\s*\/?\s*(?:script|iframe|object|embed|img|svg|math|style|link|meta|base|form|input|button|video|audio|source)\b|\bon[a-z]+\s*=|<\|[^>]*\|>|\[\/?INST\]/i,
  /\b(?:javascript|vbscript|file)\s*:|\bdata\s*:\s*(?:text\/html|application\/xhtml\+xml|image\/svg\+xml)/i,
  forbidden[3],
];
// Source quotations are inert text and must be matched to the original below.
// Keep active markup, executable schemes, image links and control characters
// out while allowing ordinary prose that discusses instructions or "data:".
const evidenceForbidden = [
  forbidden[0],
  forbidden[1],
  sourceScheme,
  forbidden[3],
];
function safeText(
  value: string,
  code: ErrorCode,
  patterns: readonly RegExp[] = forbidden,
  schemaPath?: ModelOutputSchemaPath,
) {
  const normalized = value.normalize("NFKC");
  // In a comparison such as "x < p > 1", the space after "<" excludes
  // an HTML start tag. Ignore only that operator in the markup check.
  // Keep real <p>, attributes, closing tags and all other checks intact.
  if (
    patterns.some((pattern) => {
      const checked =
        pattern === forbidden[1] && normalized.includes("<")
          ? normalized.replace(
              /\b([a-z]|\d+(?:\.\d+)?)[ \t]*<(?=[ \t]+[ap][ \t]*>[ \t]*[+-]?(?:\d+(?:\.\d+)?|[a-z])\b)/giu,
              "$1 lt ",
            )
          : normalized;
      return (
        pattern.test(checked) || pattern.test(checked.replace(/\s+/gu, " "))
      );
    })
  )
    fail(code, "forbidden_text", schemaPath);
}
// Dedicated OCR returns untrusted source text, never executable draft fields.
export function checkedOcrSource(text: string): string {
  if (typeof text !== "string" || text.length > 32000)
    throw new IntakeError("INVALID_INPUT", 422);
  safeText(text, "UNSAFE_OUTPUT", evidenceForbidden);
  return text
    .trim()
    .replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "$1");
}

function boundedOutput(
  raw: unknown,
  code: ErrorCode,
  maxCharacters: number = INTAKE_AI_LIMITS.outputCharacters,
) {
  let characters = 0;
  let nodes = 0;
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number, path: string[]) => {
    if (++nodes > 6000 || depth > 8) fail(code, "output_bound");
    if (typeof value === "string") {
      characters += value.length;
      if (characters > maxCharacters) fail(code, "output_bound");
      const sourceExcerpt =
        /^(?:draft\.)?(?:classification\.evidence\.\d+|tasks\.\d+\.evidence\.\d+|recallQuestions\.\d+\.sources\.\d+)\.excerpt$/.test(
          path.join("."),
        );
      // OCR pages are untrusted source data, like verified quotations. They
      // may discuss instructions or contain ordinary "data:" labels; active
      // markup, executable schemes and control characters remain blocked.
      const visualSource = /^visualPages\.\d+\.text$/.test(path.join("."));
      const safePath = path
        .map((part) => (/^\d+$/.test(part) ? "[]" : part))
        .join(".")
        .replace(/^draft\./, "")
        .replace(/^warnings\.\[\]$/, "warnings") as ModelOutputSchemaPath;
      safeText(
        value,
        code,
        sourceExcerpt || visualSource
          ? evidenceForbidden
          : safePath === "classification.title"
            ? titleForbidden
            : forbidden,
        safePath,
      );
    } else if (value && typeof value === "object") {
      if (seen.has(value)) fail(code);
      seen.add(value);
      if (
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null
      )
        fail(code);
      for (const [key, property] of Object.entries(
        Object.getOwnPropertyDescriptors(value),
      )) {
        if (property.get || property.set) fail(code);
        visit(property.value, depth + 1, [...path, key]);
      }
      seen.delete(value);
    } else if (
      value !== null &&
      typeof value !== "boolean" &&
      !(typeof value === "number" && Number.isFinite(value))
    ) {
      fail(code);
    }
  };
  visit(raw, 0, []);
  if (
    new TextEncoder().encode(JSON.stringify(raw)).byteLength >
    jsonCharacterByteBudget(maxCharacters)
  )
    fail(code, "output_bound");
}

export function validateDraftInput(
  input: DraftInput,
  maxSourceCharacters: number = INTAKE_AI_LIMITS.sourceCharacters,
): void {
  if (
    !input ||
    !uuid.safeParse(input.intakeId).success ||
    !Array.isArray(input.extractedPages) ||
    (input.generateExercises !== false && !input.extractedPages.length) ||
    input.extractedPages.length > INTAKE_AI_LIMITS.pages ||
    !Array.isArray(input.courses) ||
    input.courses.length > INTAKE_AI_LIMITS.courses ||
    (input.generateExercises !== undefined &&
      typeof input.generateExercises !== "boolean") ||
    (input.generationIntent !== undefined &&
      input.generationIntent !== "recall_questions") ||
    (input.generationIntent === "recall_questions" &&
      input.generateExercises === false)
  )
    fail("INVALID_INPUT");
  const pages = new Set<number>();
  const metadata = input.document
    ? intakeDocumentSchema.safeParse(input.document)
    : null;
  if (metadata && !metadata.success) fail("INVALID_INPUT");
  const unit = metadata?.success ? metadata.data.sourceUnit : "page";
  if (
    metadata?.success &&
    metadata.data.unitCount !== null &&
    metadata.data.unitCount !== input.extractedPages.length &&
    input.textBatch === undefined &&
    input.visualBatch === undefined
  )
    fail("INVALID_INPUT");
  if (
    input.visualBatch &&
    (input.textBatch ||
      !uuid.safeParse(input.visualBatch.parentOperationId).success ||
      !Number.isSafeInteger(input.visualBatch.index) ||
      input.visualBatch.index < 0 ||
      input.visualBatch.index > 999 ||
      unit !== "page" ||
      !metadata?.success ||
      metadata.data.mediaType !== "application/pdf" ||
      (input.visualBatch.ocrPagesPerBatch !== undefined &&
        (input.visualBatch.ocrPagesPerBatch !== 4 ||
          !!input.archivedOcrRevisionId)) ||
      !input.extractedPages.length ||
      input.extractedPages.length > (input.visualBatch.ocrPagesPerBatch ?? 2) ||
      input.extractedPages.some(
        (page, index) =>
          page.page !==
          input.visualBatch!.index *
            (input.visualBatch!.ocrPagesPerBatch ?? 2) +
            index +
            1,
      ) ||
      input.extractedPages.at(-1)!.page > (metadata.data.unitCount ?? 0))
  )
    fail("INVALID_INPUT");
  let total = 0;
  for (const source of input.extractedPages) {
    if (
      !source ||
      !Number.isInteger(source.page) ||
      source.page < 1 ||
      source.page > INTAKE_AI_LIMITS.pages ||
      pages.has(source.page) ||
      typeof source.text !== "string" ||
      (source.unit ?? "page") !== unit
    )
      fail("INVALID_INPUT");
    pages.add(source.page);
    total += source.text.length;
    if (total > maxSourceCharacters)
      throw new IntakeError("INVALID_INPUT", 422, false, "source_characters");
  }
  const courses = new Set<string>();
  for (const course of input.courses) {
    if (
      !course ||
      !uuid.safeParse(course.courseId).success ||
      courses.has(course.courseId) ||
      !academicYear(course.academicYear) ||
      !terms.has(course.term) ||
      typeof course.name !== "string" ||
      !course.name.trim() ||
      course.name.length > 200 ||
      typeof course.code !== "string" ||
      course.code.length > 50
    )
      fail("INVALID_INPUT");
    safeText(course.name, "INVALID_INPUT", courseNameForbidden);
    safeText(course.code, "INVALID_INPUT");
    courses.add(course.courseId);
  }
}
function validateContents(
  selection: DraftSelection,
  input: DraftInput,
  code: ErrorCode,
  confirming: boolean,
  onRejectedTask?: () => void,
) {
  const c = selection.classification;
  if (c.academicYear !== null && !academicYear(c.academicYear))
    fail(code, "business_course");
  if (c.courseId !== null) {
    const course = input.courses.find(
      (candidate) => candidate.courseId === c.courseId,
    );
    if (
      !course ||
      (c.academicYear !== null && c.academicYear !== course.academicYear) ||
      (c.term !== null && c.term !== course.term)
    )
      fail(code, "business_course");
  }
  if (
    confirming &&
    (c.courseId === null || c.academicYear === null || c.term === null)
  )
    fail(code);
  if (!c.title.trim()) fail(code, "business_title");
  const pages = new Map(
    input.extractedPages.map((page) => [
      page.page,
      literalEvidenceMatcher(page.text),
    ]),
  );
  const evidence = (
    items: AiDraft["classification"]["evidence"],
    path:
      | "classification.evidence"
      | "tasks.[].evidence"
      | "recallQuestions.[].sources",
  ) => {
    const unit = input.document?.sourceUnit ?? "page";
    for (const item of items) {
      const at = (field: "page" | "excerpt" | "unit") =>
        `${path}.[].${field}` as ModelOutputSchemaPath;
      if (!item.excerpt.trim()) fail(code, "evidence_blank", at("excerpt"));
      const match = pages.get(item.page);
      if (!match) fail(code, "evidence_page", at("page"));
      if ((item.unit ?? "page") !== unit)
        fail(code, "evidence_unit", at("unit"));
      // Confirmation retains immutable evidence; normalization is only for
      // newly recognized model output, before it becomes stored provenance.
      const literal = confirming
        ? input.extractedPages
            .find((page) => page.page === item.page)!
            .text.includes(item.excerpt)
          ? item.excerpt
          : null
        : match(item.excerpt);
      const excerptLimit = path === "recallQuestions.[].sources" ? 2000 : 500;
      if (literal === null || literal.length > excerptLimit)
        fail(code, "evidence_excerpt", at("excerpt"));
      safeText(literal, code, evidenceForbidden);
      item.excerpt = literal;
    }
  };
  evidence(c.evidence, "classification.evidence");
  if (!confirming && c.confidence === "high" && !c.evidence.length)
    fail(code, "business_confidence");
  const ids = new Set<string>();
  const retainedTasks: DraftSelection["tasks"] = [];
  for (const task of selection.tasks) {
    try {
      const id = task.draftTaskId.toLowerCase();
      if (ids.has(id) || !task.title.trim()) fail(code, "business_task");
      evidence(task.evidence, "tasks.[].evidence");
      const { value, basis } = task.deadline;
      if (
        (basis === "none" || basis === "needs_confirmation") !==
        (value === null)
      )
        fail(code, "business_deadline");
      // A task can be saved before its deadline is known. Keep null and the
      // unresolved basis; do not invent a date or require discarding the task.
      // A source deadline must be literally supported, not an invented timestamp.
      // Ambiguous/natural-language dates stay needs_confirmation; an edited plan
      // may explicitly use proposed instead of claiming an official source date.
      if (
        basis === "source" &&
        !task.evidence.some((item) => item.excerpt.includes(value!))
      )
        fail(code, "business_deadline");
      ids.add(id);
      retainedTasks.push(task);
    } catch (error) {
      const diagnostic = modelOutputDiagnostic(error);
      if (
        !onRejectedTask ||
        !diagnostic ||
        ![
          "business_task",
          "business_deadline",
          "evidence_page",
          "evidence_blank",
          "evidence_excerpt",
          "evidence_unit",
        ].includes(diagnostic.reason)
      )
        throw error;
      onRejectedTask();
    }
  }
  if (onRejectedTask) selection.tasks = retainedTasks;
  return evidence;
}

export class StrictDraftValidator implements DraftValidationPort {
  async validate(raw: unknown, input: DraftInput): Promise<AiDraft> {
    validateDraftInput(input, INTAKE_AI_LIMITS.parsedCharacters);
    boundedOutput(raw, "UNSAFE_OUTPUT");
    // The model may include questions even when none were requested. Discard
    // that optional field before schema validation; the raw response still
    // passes the global size/text guards, and all retained fields still pass
    // the same source and business validation.
    const candidate =
      input.generateExercises === false &&
      input.generationIntent !== "recall_questions" &&
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.hasOwn(raw, "recallQuestions")
        ? { ...(raw as Record<string, unknown>), recallQuestions: [] }
        : raw;
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      Array.isArray((candidate as Record<string, unknown>).recallQuestions)
    ) {
      const supplied = (candidate as Record<string, unknown>)
        .recallQuestions as unknown[];
      if (
        supplied.length > 8 &&
        supplied.length <= 64 &&
        input.generateExercises !== false &&
        input.generationIntent !== "recall_questions"
      ) {
        const base = await this.validate(
          { ...(candidate as Record<string, unknown>), recallQuestions: [] },
          input,
        );
        const retained: NonNullable<AiDraft["recallQuestions"]> = [];
        const prompts = new Set<string>();
        for (
          let offset = 0;
          offset < supplied.length && retained.length < 8;
          offset += 8
        ) {
          const part = await this.validate(
            { ...base, recallQuestions: supplied.slice(offset, offset + 8) },
            input,
          );
          for (const warning of part.warnings)
            base.warnings = withOptionalRecallWarning(base.warnings, warning);
          for (const question of part.recallQuestions ?? []) {
            if (retained.length === 8 || prompts.has(question.prompt)) continue;
            prompts.add(question.prompt);
            retained.push(question);
          }
        }
        const omitted = supplied.length - retained.length;
        if (retained.length) base.recallQuestions = retained;
        else delete base.recallQuestions;
        if (omitted)
          base.warnings = withOptionalRecallWarning(
            base.warnings,
            `有 ${omitted} 道练习因核对或数量限制未保留。`,
          );
        boundedOutput(base, "UNSAFE_OUTPUT");
        return base;
      }
    }
    let parsed = aiDraftSchema.safeParse(candidate);
    if (!parsed.success && input.generationIntent !== "recall_questions") {
      const material =
        input.generateExercises === false
          ? null
          : withoutOutOfBoundsRecall(candidate, parsed.error.issues);
      if (material) parsed = aiDraftSchema.safeParse(material);
      if (
        !parsed.success &&
        (input.generateExercises !== false ||
          parsed.error.issues.every((issue) => issue.path[0] === "tasks"))
      ) {
        const partial = withoutInvalidOptionalItems(
          candidate,
          parsed.error.issues,
        );
        if (partial) parsed = aiDraftSchema.safeParse(partial);
      }
    }
    if (!parsed.success)
      unsafeModelSchema("business_schema", parsed.error.issues);
    const classification = parsed.data.classification;
    if (
      classification.academicYear !== null &&
      !academicYear(classification.academicYear)
    )
      fail("UNSAFE_OUTPUT", "business_schema");
    const classifiedCourse =
      classification.courseId === null
        ? undefined
        : input.courses.find(
            (course) => course.courseId === classification.courseId,
          );
    if (
      classifiedCourse &&
      ((classification.academicYear !== null &&
        classification.academicYear !== classifiedCourse.academicYear) ||
        (classification.term !== null &&
          classification.term !== classifiedCourse.term))
    ) {
      classification.courseId = null;
      classification.academicYear = null;
      classification.term = null;
      classification.officialWeek = null;
      classification.confidence = "low";
      parsed.data.warnings = withOptionalRecallWarning(
        parsed.data.warnings,
        "识别课程与学年或学期不一致，请人工确认分类。",
      );
    }
    if (
      parsed.data.classification.confidence === "high" &&
      !parsed.data.classification.evidence.length
    ) {
      parsed.data.classification.confidence = "low";
      parsed.data.warnings = withOptionalRecallWarning(
        parsed.data.warnings,
        "分类缺少来源依据，请人工核对。",
      );
    }
    for (const task of parsed.data.tasks) {
      if (
        task.deadline.basis === "source" &&
        task.deadline.value !== null &&
        !task.evidence.some((item) =>
          item.excerpt.includes(task.deadline.value!),
        )
      ) {
        task.deadline = { value: null, basis: "needs_confirmation" };
        parsed.data.warnings = withOptionalRecallWarning(
          parsed.data.warnings,
          "部分截止时间未能从原文确认，请人工核对。",
        );
      }
    }
    let rejectedTask = false;
    const evidence = validateContents(
      parsed.data,
      input,
      "UNSAFE_OUTPUT",
      false,
      () => {
        rejectedTask = true;
      },
    );
    if (rejectedTask)
      parsed.data.warnings = withOptionalRecallWarning(
        parsed.data.warnings,
        "部分自动生成的待办或引用未通过核对，未保留，请人工核对。",
      );
    const prompts = new Set<string>();
    const retained: NonNullable<AiDraft["recallQuestions"]> = [];
    const offered = parsed.data.recallQuestions?.length ?? 0;
    let discarded = false;
    for (const question of parsed.data.recallQuestions ?? []) {
      try {
        if (!question.prompt.trim() || prompts.has(question.prompt))
          fail(
            "UNSAFE_OUTPUT",
            "business_question",
            "recallQuestions.[].prompt",
          );
        evidence(question.sources, "recallQuestions.[].sources");
        // These are optional literal hints, not verified model conclusions.
        // Keep the question and original evidence when an unsupported point is supplied.
        if (question.rubricPoints) {
          const points = [...new Set(question.rubricPoints)].filter(
            (point) =>
              point.trim() &&
              question.sources.some((source) => source.excerpt.includes(point)),
          );
          if (points.length) question.rubricPoints = points;
          else delete question.rubricPoints;
        }
        prompts.add(question.prompt);
        retained.push(question);
      } catch (error) {
        const diagnostic = modelOutputDiagnostic(error);
        if (
          input.generateExercises === false ||
          input.generationIntent === "recall_questions" ||
          !diagnostic ||
          ![
            "evidence_page",
            "evidence_blank",
            "evidence_excerpt",
            "evidence_unit",
            "business_question",
          ].includes(diagnostic.reason)
        )
          throw error;
        discarded = true;
      }
    }
    if (discarded) {
      const dropped = offered - retained.length;
      if (retained.length) parsed.data.recallQuestions = retained;
      else delete parsed.data.recallQuestions;
      parsed.data.warnings = withOptionalRecallWarning(
        parsed.data.warnings,
        OPTIONAL_RECALL_EVIDENCE_WARNING,
      );
      const counted = optionalRecallDiscardedCountWarning(dropped);
      if (counted)
        parsed.data.warnings = withOptionalRecallWarning(
          parsed.data.warnings,
          counted,
        );
      if (dropped) trustedRecallCounts.set(parsed.data, dropped);
    }
    // Literal restoration can expand whitespace; enforce all guards again.
    boundedOutput(parsed.data, "UNSAFE_OUTPUT");
    return parsed.data;
  }
}
export const draftValidator: DraftValidationPort = new StrictDraftValidator();

// Regeneration only replaces questions. Reject unrelated model output rather
// than paying to reclassify an already confirmed course or propose new tasks.
export const recallQuestionsDraftSchema = z
  .object({
    schemaVersion: z.literal(CONTRACT_VERSION),
    recallQuestions: aiDraftSchema.shape.recallQuestions.unwrap().min(1),
  })
  .strict();
const recallQuestionEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(CONTRACT_VERSION),
    recallQuestions: z.array(z.unknown()).min(1).max(64),
  })
  .strict();
// Accept a longer model quotation only when its entire literal source can be
// retained in the existing four-source, 2,000-character storage contract.
// This keeps older clients and saved snapshots compatible without truncation.
const extendedRecallQuestionSchema =
  recallQuestionsDraftSchema.shape.recallQuestions.element.extend({
    sources: z
      .array(
        recallSourceEvidence.extend({ excerpt: z.string().min(1).max(8000) }),
      )
      .min(1)
      .max(4),
  });
function splitLongRecallEvidence(
  raw: unknown,
  input: DraftInput,
  matchers: Map<number, ReturnType<typeof literalEvidenceMatcher>>,
) {
  const parsed = extendedRecallQuestionSchema.safeParse(raw);
  if (!parsed.success) return raw;
  type Source = z.infer<typeof recallSourceEvidence>;
  const resolve = (source: Source): Source | null => {
    const page = input.extractedPages.find((item) => item.page === source.page);
    if (
      !page ||
      (source.unit ?? "page") !== (input.document?.sourceUnit ?? "page")
    )
      return null;
    let matcher = matchers.get(source.page);
    if (!matcher) {
      matcher = literalEvidenceMatcher(page.text);
      matchers.set(source.page, matcher);
    }
    const literal = matcher(source.excerpt);
    return literal && literal.length <= 8000
      ? { ...source, excerpt: literal }
      : null;
  };
  const split = (items: Source[]): Source[] | null => {
    const result: Source[] = [];
    for (const source of items) {
      for (let start = 0; start < source.excerpt.length;) {
        let end = Math.min(start + 2000, source.excerpt.length);
        if (
          end < source.excerpt.length &&
          /[\uD800-\uDBFF]/.test(source.excerpt[end - 1]) &&
          /[\uDC00-\uDFFF]/.test(source.excerpt[end])
        )
          end--;
        const excerpt = source.excerpt.slice(start, end);
        if (!excerpt.trim()) return null;
        result.push({ ...source, excerpt });
        start = end;
      }
    }
    return result;
  };
  const first = parsed.data.sources.map((source) =>
    source.excerpt.length > 2000 ? resolve(source) : source,
  );
  if (first.some((source) => source === null)) return raw;
  const expanded = split(first as Source[]);
  if (!expanded) return raw;
  if (expanded.length <= 4) return { ...parsed.data, sources: expanded };

  // If citations overflow the legacy four slots, remove only a verified
  // quotation wholly contained in another quotation from the same source.
  // Every cited character remains in the retained literal evidence.
  const checked = parsed.data.sources.map(resolve);
  if (checked.some((source) => source === null)) return raw;
  const verified = checked as Source[];
  const compact = verified.filter(
    (source, index) =>
      !verified.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          source.page === other.page &&
          (source.unit ?? "page") === (other.unit ?? "page") &&
          other.excerpt.includes(source.excerpt) &&
          (other.excerpt.length > source.excerpt.length || otherIndex < index),
      ),
  );
  // Adjacent quotations from the same page can also share one slot, but only
  // when their exact concatenation appears in that page. Never insert gaps or
  // omit any quoted characters to make the legacy limit fit.
  const joined: Source[] = [];
  for (const source of compact) {
    const previous = joined.at(-1);
    const page = input.extractedPages.find((item) => item.page === source.page);
    let combined = previous && previous.excerpt + source.excerpt;
    if (
      previous &&
      page &&
      previous.page === source.page &&
      (previous.unit ?? "page") === (source.unit ?? "page")
    ) {
      // Preserve every quoted character while avoiding duplicate slots for
      // consecutive quotations that overlap in the original page.
      for (
        let overlap = Math.min(previous.excerpt.length, source.excerpt.length);
        overlap > 0;
        overlap--
      ) {
        if (previous.excerpt.endsWith(source.excerpt.slice(0, overlap))) {
          const candidate = previous.excerpt + source.excerpt.slice(overlap);
          if (candidate.length <= 8000 && page.text.includes(candidate)) {
            combined = candidate;
            break;
          }
        }
      }
    }
    if (
      previous &&
      combined &&
      combined.length <= 8000 &&
      previous.page === source.page &&
      (previous.unit ?? "page") === (source.unit ?? "page") &&
      page?.text.includes(combined)
    ) {
      joined[joined.length - 1] = { ...previous, excerpt: combined };
    } else joined.push(source);
  }
  const result = split(joined);
  return result && result.length <= 4
    ? { ...parsed.data, sources: result }
    : raw;
}
export const MODEL_LENGTH_WARNING =
  "模型达到输出长度上限，结果可能未完整，请核对已生成内容。";
export function markLimitedRecallOutput(value: object) {
  limitedRecallOutputs.add(value);
}
export function isLimitedRecallOutput(value: unknown) {
  return (
    value !== null &&
    typeof value === "object" &&
    limitedRecallOutputs.has(value)
  );
}
export function trustedRecallDiscardedCount(
  value: unknown,
): number | undefined {
  return value && typeof value === "object"
    ? trustedRecallCounts.get(value)
    : undefined;
}
export async function validateRecallQuestionsDraft(
  raw: unknown,
  input: DraftInput,
): Promise<
  z.infer<typeof recallQuestionsDraftSchema> & {
    discardedQuestionCount?: number;
  }
> {
  validateDraftInput(input, INTAKE_AI_LIMITS.parsedCharacters);
  boundedOutput(raw, "UNSAFE_OUTPUT");
  const parsed = recallQuestionEnvelopeSchema.safeParse(raw);
  if (!parsed.success)
    unsafeModelSchema("business_schema", parsed.error.issues);
  const schema = recallQuestionsDraftSchema.shape.recallQuestions.element;
  const matchers = new Map<number, ReturnType<typeof literalEvidenceMatcher>>();
  const candidates = parsed.data.recallQuestions.flatMap((item) => {
    const question = schema.safeParse(
      splitLongRecallEvidence(item, input, matchers),
    );
    return question.success ? [question.data] : [];
  });
  if (!candidates.length) fail("UNSAFE_OUTPUT", "business_question");
  // Reuse the same literal evidence/unit/question checks as first recognition,
  // with no classifier or task fields accepted from this model response.
  const retained: NonNullable<AiDraft["recallQuestions"]> = [];
  const prompts = new Set<string>();
  for (
    let offset = 0;
    offset < candidates.length && retained.length < 8;
    offset += 8
  ) {
    const validated = await draftValidator.validate(
      {
        schemaVersion: parsed.data.schemaVersion,
        recallQuestions: candidates.slice(offset, offset + 8),
        classification: {
          courseId: null,
          academicYear: null,
          term: null,
          officialWeek: null,
          materialType: "other",
          title: "Recall questions",
          confidence: "low",
          evidence: [],
        },
        tasks: [],
        warnings: [],
      },
      { ...input, generationIntent: undefined },
    );
    for (const question of validated.recallQuestions ?? []) {
      if (retained.length === 8 || prompts.has(question.prompt)) continue;
      prompts.add(question.prompt);
      retained.push(question);
    }
  }
  if (!retained.length) fail("UNSAFE_OUTPUT", "business_question");
  const discardedQuestionCount =
    parsed.data.recallQuestions.length - retained.length;
  return {
    schemaVersion: parsed.data.schemaVersion,
    recallQuestions: retained,
    ...(discardedQuestionCount ? { discardedQuestionCount } : {}),
  };
}

// Only call on an executor receipt whose raw capture was revalidated and whose
// output hash matched. The WeakMap marker cannot be supplied in model JSON.
export async function restoreValidatedRecallReceipt(
  raw: unknown,
  input: DraftInput,
) {
  const receipt = recallQuestionsDraftSchema
    .extend({
      discardedQuestionCount: z.number().int().min(1).max(63).optional(),
    })
    .strict()
    .safeParse(raw);
  if (!receipt.success)
    unsafeModelSchema("business_schema", receipt.error.issues);
  if (
    receipt.data.recallQuestions.length +
      (receipt.data.discardedQuestionCount ?? 0) >
    64
  )
    fail("UNSAFE_OUTPUT", "business_question");
  const checked = await validateRecallQuestionsDraft(
    {
      schemaVersion: receipt.data.schemaVersion,
      recallQuestions: receipt.data.recallQuestions,
    },
    input,
  );
  if (checked.discardedQuestionCount !== undefined)
    fail("UNSAFE_OUTPUT", "business_question");
  const output = {
    schemaVersion: checked.schemaVersion,
    recallQuestions: checked.recallQuestions,
  };
  trustedRecallCounts.set(output, receipt.data.discardedQuestionCount ?? 0);
  return output;
}

// A single visual call returns its recognized source and draft together. The
// source remains a draft requiring user review, never fabricated parser text.
export async function validateVisualDraft(raw: unknown, input: DraftInput) {
  // OCR text and generated draft are separate bounded products. Serialized
  // JSON uses a UTF-8 byte budget of four times the combined character cap.
  boundedOutput(
    raw,
    "UNSAFE_OUTPUT",
    INTAKE_AI_LIMITS.outputCharacters +
      INTAKE_AI_LIMITS.screenshotTextCharacters,
  );
  const scanned =
    input.document?.mediaType === "application/pdf" &&
    input.document.visualPageCount ===
      Math.min(input.document.unitCount ?? 0, 8);
  const batched = Boolean(input.visualBatch);
  const count = batched
    ? input.extractedPages.length
    : scanned
      ? input.document!.visualPageCount!
      : 1;
  const value = z
    .object({
      visualPages: z
        .array(
          z
            .object({
              page: z
                .number()
                .int()
                .min(1)
                .max(batched ? 2000 : count),
              unit: z.literal(scanned || batched ? "page" : "image"),
              text: z.string().trim().min(0).max(32000),
            })
            .strict(),
        )
        .length(count),
      draft: z.unknown(),
    })
    .strict()
    .safeParse(raw);
  if (!value.success) unsafeModelSchema("visual_schema", value.error.issues);
  if (
    value.data.visualPages.reduce(
      (total, page) => total + page.text.length,
      0,
    ) > INTAKE_AI_LIMITS.screenshotTextCharacters
  )
    fail("UNSAFE_OUTPUT", "output_bound");
  if (!scanned && !batched && input.document?.sourceUnit !== "image")
    fail("UNSAFE_OUTPUT", "visual_context");
  if (
    value.data.visualPages.some(
      (page, index) =>
        page.page !== (batched ? input.extractedPages[index].page : index + 1),
    )
  )
    fail("UNSAFE_OUTPUT", "visual_pages");
  if (
    !value.data.visualPages.some((page) => page.text) &&
    !input.extractedPages.some((page) => page.text.trim())
  ) {
    // No source exists in this child or document, so discard any model-authored draft.
    // Return a neutral placeholder requiring manual classification.
    return {
      visualPages: value.data.visualPages,
      draft: emptyVisualDraft(),
    };
  }
  const context = {
    ...input,
    extractedPages:
      scanned || batched
        ? input.extractedPages.map((page, index) =>
            page.text.trim() ? page : (value.data.visualPages[index] ?? page),
          )
        : value.data.visualPages,
  };
  return {
    visualPages: value.data.visualPages,
    draft: await draftValidator.validate(value.data.draft, context),
  };
}

// Pass the server-stored validated draft to bind task identity and evidence.
// This accepts full selections only; a Confirmation's envelope is parsed by
// confirmationSchema in the caller before selecting classification/tasks.
export async function validateSelection(
  raw: unknown,
  input: DraftInput,
  originalDraft?: AiDraft,
): Promise<DraftSelection> {
  validateDraftInput(input, INTAKE_AI_LIMITS.parsedCharacters);
  boundedOutput(raw, "INVALID_INPUT");
  const selected = selectionSchema.safeParse(raw);
  if (!selected.success) fail("INVALID_INPUT");
  validateContents(selected.data, input, "INVALID_INPUT", true);
  // With the model disabled there are no server-issued draft task identities.
  // Manual material classification is supported without creating fake tasks.
  if (!originalDraft) {
    if (selected.data.tasks.length) fail("INVALID_INPUT");
    return selected.data;
  }
  const original = await draftValidator.validate(originalDraft, input);
  const originalTasks = new Map(
    original.tasks.map((task) => [task.draftTaskId.toLowerCase(), task]),
  );
  if (
    JSON.stringify(selected.data.classification.evidence) !==
    JSON.stringify(original.classification.evidence)
  )
    fail("INVALID_INPUT");
  for (const task of selected.data.tasks) {
    const source = originalTasks.get(task.draftTaskId.toLowerCase());
    if (
      !source ||
      JSON.stringify(task.evidence) !== JSON.stringify(source.evidence)
    )
      fail("INVALID_INPUT");
    if (
      task.deadline.basis === "source" &&
      (source.deadline.basis !== "source" ||
        task.deadline.value !== source.deadline.value)
    )
      fail("INVALID_INPUT");
  }
  return selected.data;
}
