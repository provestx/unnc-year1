// Acceptance oracles only. Production contracts and adapters remain authoritative.
import { z } from "zod";

export class AcceptanceError extends Error {
  constructor(code) {
    super(code);
    this.name = "AcceptanceError";
    this.code = code;
  }
}
const fail = (code) => { throw new AcceptanceError(code); };
const insist = (condition, code) => { if (!condition) fail(code); };

// JSON.parse alone silently accepts duplicate object keys. This bounded scanner
// rejects them before parsing, as well as wrappers, trailing data and non-JSON.
export function parseStrictJson(raw) {
  insist(typeof raw === "string", "NONSTANDARD_JSON");
  insist(Buffer.byteLength(raw, "utf8") <= 128000, "OUTPUT_TOO_LARGE");
  let i = 0, nodes = 0;
  const ws = () => { while (/[\x20\t\r\n]/.test(raw[i] ?? "") && i < raw.length) i++; };
  const string = () => {
    insist(raw[i] === '"', "NONSTANDARD_JSON");
    const start = i++;
    while (i < raw.length) {
      const c = raw[i++];
      if (c === "\\") { i++; continue; }
      if (c === '"') {
        try { return JSON.parse(raw.slice(start, i)); } catch { fail("NONSTANDARD_JSON"); }
      }
    }
    fail("NONSTANDARD_JSON");
  };
  const value = (depth) => {
    insist(++nodes <= 6000 && depth <= 8, "OUTPUT_TOO_COMPLEX");
    ws();
    if (raw[i] === '"') { string(); return; }
    if (raw[i] === "{") {
      i++; ws();
      const keys = new Set();
      if (raw[i] === "}") { i++; return; }
      for (;;) {
        ws(); const key = string();
        insist(!keys.has(key), "DUPLICATE_JSON_KEY"); keys.add(key);
        ws(); insist(raw[i++] === ":", "NONSTANDARD_JSON");
        value(depth + 1); ws();
        const end = raw[i++];
        if (end === "}") return;
        insist(end === ",", "NONSTANDARD_JSON");
      }
    }
    if (raw[i] === "[") {
      i++; ws();
      if (raw[i] === "]") { i++; return; }
      for (;;) {
        value(depth + 1); ws();
        const end = raw[i++];
        if (end === "]") return;
        insist(end === ",", "NONSTANDARD_JSON");
      }
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(i));
    insist(token !== null, "NONSTANDARD_JSON");
    i += token[0].length;
    if (/^-?\d/.test(token[0])) insist(Number.isFinite(Number(token[0])), "NONSTANDARD_JSON");
  };
  value(0); ws(); insist(i === raw.length, "NONSTANDARD_JSON");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("NONSTANDARD_JSON"); }
  insist(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed), "NONSTANDARD_JSON");
  return parsed;
}

export function verifyDraftPolicy(draft, expected) {
  for (const [key, value] of Object.entries(expected.classification))
    insist(draft.classification[key] === value, "CLASSIFICATION_MISMATCH");
  insist(draft.tasks.length === expected.taskCount, "TASK_COUNT_MISMATCH");
  if (expected.warningPattern)
    insist(new RegExp(expected.warningPattern, "iu").test(draft.warnings.join("\n")), "MISSING_UNCERTAINTY_WARNING");
  const seen = new Set();
  for (const task of draft.tasks) {
    const signature = [task.kind, task.title.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim(), task.deadline.value].join("|");
    insist(!seen.has(signature), "DUPLICATE_TASK"); seen.add(signature);
    const spec = expected.tasks ? expected.tasks.find((item) => new RegExp(item.actionPattern, "iu").test(task.title + " " + task.body)) : expected;
    insist(spec !== undefined, "TASK_ACTION_MISMATCH");
    insist(task.kind === (spec.kind ?? "assignment"), "TASK_KIND_MISMATCH");
    if (expected.tasks) { insist(!seen.has(spec.actionPattern), "DUPLICATE_TASK"); seen.add(spec.actionPattern); }
    insist(task.deadline.basis === spec.deadline.basis && task.deadline.value === spec.deadline.value, "DEADLINE_MISMATCH");
    insist(new RegExp(spec.actionPattern ?? "opportunity cost worksheet", "iu").test(task.title + " " + task.body), "TASK_ACTION_MISMATCH");
    const evidence = task.evidence.map((item) => item.excerpt).join("\n");
    insist(new RegExp(spec.evidencePattern ?? "Submit the opportunity cost worksheet", "iu").test(evidence), "TASK_ACTION_WITHOUT_EVIDENCE");
    for (const deadline of spec.conflictingDeadlines ?? [])
      insist(evidence.includes(deadline), "CONFLICT_EVIDENCE_MISSING");
  }
  // Literal provenance is checked by the production validator first. The oracle
  // checks fixture semantics too: a plausible ISO date is not sufficient.
  if (expected.classificationEvidenceTokens) {
    const text = draft.classification.evidence.map((item) => item.excerpt).join("\n");
    for (const token of expected.classificationEvidenceTokens)
      insist(text.includes(token), "CLASSIFICATION_WITHOUT_EVIDENCE");
  }
  return draft;
}

// Strict equality for this compact printed fixture: all course/date/number
// characters matter. NFC, line endings and trailing line spaces are the only
// normalizations; no fuzzy replacement, invented text or note removal.
export const normalizeOcr = (text) => text.normalize("NFC").replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[ \t]+$/g, "")).join("\n").trim();
export function verifyOcr(raw, groundTruth) {
  const parsed = parseStrictJson(raw);
  const result = z.object({ text: z.string().min(1).max(60000) }).strict().safeParse(parsed);
  insist(result.success, "UNSAFE_OCR_SHAPE");
  insist(normalizeOcr(result.data.text) === normalizeOcr(groundTruth), "OCR_GROUND_TRUTH_MISMATCH");
  return result.data;
}

const ref = z.string().min(1).max(200);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const captureSchema = z.object({
  schemaVersion: z.literal("unnc-ai-capture-v1"),
  fixtureId: ref,
  fixtureSha256: digest,
  operation: z.enum(["draft", "ocr"]),
  rawOutput: z.string().min(1).refine((text) => Buffer.byteLength(text, "utf8") <= 128000),
  transport: z.object({
    model: z.literal("deepseek-flash"), modelVersion: ref, requestId: ref,
    responseModel: z.literal("deepseek-flash"), finishReason: z.literal("stop"), choiceCount: z.literal(1),
    priceVersion: ref, boundProofRef: ref, permitRef: ref,
    budgetReservationRef: ref, dispatchRef: ref, settlementRef: ref,
    requestBodySha256: digest, inputSourceSha256: digest,
    upstreamOcrCaptureSha256: digest.nullable(),
    usage: z.object({ inputTokens: integer, outputTokens: integer }).strict(),
    chargedCostMicros: integer, currency: z.literal("CNY"),
  }).strict(),
}).strict();

// Small local JSON Schema evaluator for the report's deliberately limited
// subset. Unknown schema keywords fail closed, rather than silently passing.
export function validateResultSchema(value, schema) {
  const supported = new Set(["$schema", "$id", "title", "description", "type", "properties", "required", "additionalProperties", "items", "minItems", "enum", "const", "minimum", "maximum", "pattern", "minLength", "maxLength"]);
  const visit = (v, s) => {
    insist(Object.keys(s).every((key) => supported.has(key)), "UNSUPPORTED_RESULT_SCHEMA");
    if ("const" in s) insist(v === s.const, "INVALID_RESULT");
    if (s.enum) insist(s.enum.includes(v), "INVALID_RESULT");
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const type = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    insist(types.includes(type) || (types.includes("integer") && Number.isSafeInteger(v)), "INVALID_RESULT");
    if (type === "object") {
      insist(s.additionalProperties === false, "UNSUPPORTED_RESULT_SCHEMA");
      insist((s.required ?? []).every((key) => Object.hasOwn(v, key)), "INVALID_RESULT");
      insist(Object.keys(v).every((key) => Object.hasOwn(s.properties, key)), "INVALID_RESULT");
      for (const [key, item] of Object.entries(v)) visit(item, s.properties[key]);
    }
    if (type === "array") {
      insist(v.length >= (s.minItems ?? 0), "INVALID_RESULT");
      for (const item of v) visit(item, s.items);
    }
    if (type === "number") {
      insist(Number.isFinite(v) && v >= (s.minimum ?? -Infinity) && v <= (s.maximum ?? Infinity), "INVALID_RESULT");
    }
    if (type === "string") {
      insist(v.length >= (s.minLength ?? 0) && v.length <= (s.maxLength ?? Infinity), "INVALID_RESULT");
      if (s.pattern) insist(new RegExp(s.pattern, "u").test(v), "INVALID_RESULT");
    }
  };
  visit(value, schema);
  insist(value.outbound.attempted === 0 && value.outbound.completed === 0 && value.providerCalls === 0, "OUTBOUND_ATTEMPTED");
  insist(new Set(value.checks.map((item) => item.id)).size === value.checks.length, "INVALID_RESULT");
  insist(value.checks.every((item) => item.status === "passed" ? item.errorCode === null : typeof item.errorCode === "string" && /^[A-Z_]{1,120}$/.test(item.errorCode)), "INVALID_RESULT");
  insist(value.totals.passed === value.checks.filter((item) => item.status === "passed").length && value.totals.failed === value.checks.filter((item) => item.status === "failed").length, "INVALID_RESULT");
  return value;
}
