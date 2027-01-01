import { IntakeError } from "../lib/intake/errors";
import { withOptionalRecallWarning } from "../lib/intake/optional-recall";
import { jsonCharacterByteBudget } from "../lib/intake/validation";
import { unwrapJsonStringLayers } from "../lib/learning/decode-grade-json";
import {
  modelOutputDiagnostic,
  unsafeModelOutput,
  type ModelOutputReason,
} from "../lib/model-output-diagnostics";

export const GRADE_MODEL_JSON_MAX_BYTES = jsonCharacterByteBudget(48_000);
export const INTAKE_MODEL_JSON_MAX_BYTES = jsonCharacterByteBudget(
  48_000 + 64_000,
);
export const INTAKE_MODEL_RESPONSE_MAX_BYTES = 524_288;
export const GRADE_MODEL_RESPONSE_MAX_BYTES = 256_000;
const unsafe = (): never => unsafeModelOutput("json_structure");
const insist: (
  condition: unknown,
  reason?: ModelOutputReason,
) => asserts condition = (condition, reason = "json_structure") => {
  if (!condition) unsafeModelOutput(reason);
};

// Adapted from the reviewed acceptance scanner. Decode keys before comparing
// them, so escaped spellings cannot hide duplicates from the business schema.
// This server module has no harness, transport, budget or credential dependency.
export function parseStrictModelJson(
  raw: string,
  maxBytes = 128_000,
  gradingDiagnostics = false,
  maxDepth = 8,
): Record<string, unknown> {
  return scanJson(raw, maxBytes, gradingDiagnostics, maxDepth);
}

// Only the private OCR decoder may collect conflicts. All envelopes, stored
// records, other model domains and the public strict parser reject duplicates.
function scanJson(
  raw: string,
  maxBytes: number,
  gradingDiagnostics: boolean,
  maxDepth: number,
  conflicts?: Set<string>,
  imageUpload = false,
): Record<string, unknown> {
  // The flag keeps the specific syntax class. Intake and grading both need it:
  // collapsing every class to json_structure hides an unexpected end, trailing
  // text, a raw newline, or an illegal escape behind one reason. It does not
  // accept any additional payload, and the diagnostic never contains the text.
  const jsonReason = (reason: ModelOutputReason): ModelOutputReason =>
    gradingDiagnostics ? reason : "json_structure";
  insist(typeof raw === "string");
  insist(new TextEncoder().encode(raw).byteLength <= maxBytes, "json_size");
  let i = 0,
    nodes = 0;
  const ws = () => {
    while (i < raw.length && /[\x20\t\r\n]/.test(raw[i])) i++;
  };
  const string = (): string => {
    insist(raw[i] === '"', jsonReason("json_expected_key"));
    const start = i++;
    while (i < raw.length) {
      const c = raw[i++];
      if (c === "\\") {
        insist(i < raw.length, jsonReason("json_unexpected_end"));
        const escaped = raw[i];
        insist(
          '"\\/bfnrtu'.includes(escaped),
          jsonReason("json_invalid_escape"),
        );
        if (escaped === "u") {
          insist(i + 4 < raw.length, jsonReason("json_unexpected_end"));
          insist(
            /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 1, i + 5)),
            jsonReason("json_invalid_escape"),
          );
        }
        i++;
        continue;
      }
      if (c === '"') {
        try {
          return JSON.parse(raw.slice(start, i));
        } catch {
          unsafeModelOutput(jsonReason("json_invalid_string"));
        }
      }
    }
    return unsafeModelOutput(jsonReason("json_unexpected_end"));
  };
  const value = (depth: number, root = "", section = ""): void => {
    insist(++nodes <= 6000 && depth <= maxDepth, "json_depth");
    ws();
    insist(i < raw.length, jsonReason("json_unexpected_end"));
    if (raw[i] === '"') {
      string();
      return;
    }
    if (raw[i] === "{") {
      i++;
      ws();
      const keys = new Map<string, string>();
      if (raw[i] === "}") {
        i++;
        return;
      }
      for (;;) {
        ws();
        const key = string();
        const duplicate = keys.has(key);
        if (!conflicts) insist(!duplicate, "json_duplicate_key");
        ws();
        insist(raw[i++] === ":", jsonReason("json_expected_colon"));
        ws();
        const start = i;
        const branch = depth === 0 ? key : root;
        const field = depth === 1 ? key : section;
        value(depth + 1, branch, field);
        const encoded = conflicts ? raw.slice(start, i) : "";
        if (duplicate && conflicts) {
          insist(
            branch === "draft" || branch === "visualPages",
            "json_duplicate_key",
          );
          if (keys.get(key) !== encoded) {
            // A conflicting page, page number, version or root is ambiguous.
            // Never pick a winner. Quarantine only a derived suggestion.
            insist(
              branch === "draft" &&
                depth >= 1 &&
                [
                  "classification",
                  "tasks",
                  "recallQuestions",
                  "warnings",
                ].includes(field),
              "json_duplicate_key",
            );
            conflicts.add(field);
          }
        }
        keys.set(key, encoded);
        ws();
        const end = raw[i++];
        if (end === "}") return;
        insist(end === ",", jsonReason("json_expected_separator"));
      }
    }
    if (raw[i] === "[") {
      i++;
      ws();
      if (raw[i] === "]") {
        i++;
        return;
      }
      for (;;) {
        value(depth + 1, root, section);
        ws();
        const end = raw[i++];
        if (end === "]") return;
        insist(end === ",", jsonReason("json_expected_separator"));
      }
    }
    const token =
      /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
        raw.slice(i),
      );
    insist(token !== null, jsonReason("json_invalid_token"));
    i += token[0].length;
    if (/^-?\d/.test(token[0]))
      insist(Number.isFinite(Number(token[0])), "json_number");
  };
  value(0);
  ws();
  // A complete single-image result may be followed by a short human note.
  // Never search for a partial object or choose between structured results.
  // Discard the note only after scanning the full root including escaped keys.
  if (imageUpload && i < raw.length) {
    const tail = raw.slice(i);
    if (
      tail === "```" ||
      (tail.length <= 256 &&
        /^[\p{L}\p{M} \t\n\r，。！？、；,.!;？?（）()]+$/u.test(tail) &&
        !/^(?:true|false|null)$/u.test(tail))
    )
      raw = raw.slice(0, i);
  }
  insist(i === raw.length, jsonReason("json_trailing_text"));
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    unsafe();
  }
  insist(
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed),
    "json_root",
  );
  return parsed as Record<string, unknown>;
}

// Only restore a command that collides with a JSON escape (e.g. form feed in
// frac, tab in times) inside delimited math. Never rewrite doubled slashes,
// literal newlines encoded as \n, arbitrary escape names or Unicode escapes.
export function sanitizeModelJsonEscapes(raw: string): string {
  const commands =
    /^(?:alpha|gamma|delta|epsilon|lambda|mu|pi|sigma|omega|sum|int|infty|cdot|cdots|cos|sin|log|lim|Gamma|Delta|Sigma|Omega|Phi|Psi|LaTeX)(?![A-Za-z])/u;
  const mathCommand =
    /^(?:(?:frac|dfrac|tfrac|sqrt|text|mathrm|mathbf|mathbb|mathcal|binom|begin|end|overline|bar|hat|vec|underbrace|overbrace|boxed)(?=\{)|(?:left|right|times|div|pm|mp|le|leq|ge|geq|neq?|approx|equiv|propto|to|rightarrow|Rightarrow|in|notin|subseteq|cap|cup|partial|nabla|prod|ln|exp|tan|theta|beta|rho|tau|nu|phi|varepsilon|varphi|xi|eta|zeta|forall|exists|quad|qquad|big|Big|ldots|dots)(?![A-Za-z])|[,;!%_{} ])/u;
  let out = "",
    inString = false,
    math = "";
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (!inString) {
      out += char;
      if (char === '"') inString = true;
      continue;
    }
    if (char === '"') {
      inString = false;
      math = "";
      out += char;
      continue;
    }
    if (char === "$" && (!math || math.startsWith("$"))) {
      const delimiter = raw[i + 1] === "$" ? "$$" : "$";
      math = math === delimiter ? "" : delimiter;
      out += delimiter;
      i += delimiter.length - 1;
      continue;
    }
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = raw[i + 1];
    const doubled = next === "\\";
    const bracket = raw[i + (doubled ? 2 : 1)];
    if (bracket && "()[]".includes(bracket) && (!math || math === bracket)) {
      if (bracket === "(" || bracket === "[")
        math = bracket === "(" ? ")" : "]";
      else if (math === bracket) math = "";
      else {
        out += doubled ? "\\\\" : char;
        if (doubled) i++;
        continue;
      }
      out += "\\\\" + bracket;
      i += doubled ? 2 : 1;
    } else if (math && mathCommand.test(raw.slice(i + 1, i + 33))) {
      out += "\\\\";
    } else if (next !== undefined && '"\\/bfnrtu'.includes(next)) {
      out += char + next;
      i++;
    } else if (next !== undefined && commands.test(raw.slice(i + 1, i + 33))) {
      out += "\\\\";
    } else {
      out += char;
    }
  }
  return out;
}

// Only the inner draft is flexible. A single matching wrapper may contain
// one complete object. Never choose between candidates or parse via eval.
function intakeContent(raw: string, normalize?: (content: string) => string) {
  insist(typeof raw === "string");
  insist(
    new TextEncoder().encode(raw).byteLength <= INTAKE_MODEL_JSON_MAX_BYTES,
    "json_size",
  );
  const text = unwrapJsonStringLayers(raw);
  const fence =
    /^(`{3,6}|~{3,6})[\t ]*(?:json|application\/json)?[\t ]*\r?\n([\s\S]*?)\r?\n[\t ]*\1$/iu.exec(
      text,
    );
  const body = fence ? unwrapJsonStringLayers(fence[2]) : text;
  const json = sanitizeModelJsonEscapes(normalize ? normalize(body) : body);
  // Permit a trailing comma after a value, never a missing array element.
  // Walk strings once, including escaped quotes and embedded ",}" text.
  let quoted = false,
    last = "",
    start = 0,
    result = "";
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (!/[ \t\n\r]/u.test(c)) {
      if (c === '"') quoted = true;
      if (c === "," && /[\d"\]}el]/u.test(last)) {
        let next = i + 1;
        while (next < json.length && /[ \t\n\r]/u.test(json[next])) next++;
        if (json[next] === "}" || json[next] === "]") {
          result += json.slice(start, i);
          start = i + 1;
        }
      }
      last = c;
    }
  }
  return result + json.slice(start);
}

export function parseIntakeModelJson(
  raw: string,
  normalize?: (content: string) => string,
): Record<string, unknown> {
  return parseStrictModelJson(
    intakeContent(raw, normalize),
    INTAKE_MODEL_JSON_MAX_BYTES,
    true,
  );
}

export function parseUploadedImageJson(raw: string): Record<string, unknown> {
  return scanJson(
    intakeContent(raw),
    INTAKE_MODEL_JSON_MAX_BYTES,
    true,
    8,
    undefined,
    true,
  );
}

// Only for signed v3 OCR requests. Preserve literal quotes, newlines and
// backslashes. validateVisualDraft checks exact page count, numbers and safety.
export function parsePlainScan(raw: string) {
  insist(
    new TextEncoder().encode(raw).byteLength <= INTAKE_MODEL_JSON_MAX_BYTES,
    "json_size",
  );
  const pages: { page: number; unit: "page"; text: string }[] = [];
  let start = 0;
  for (const match of raw.matchAll(
    /^[ \t]*\[PAGE[ \t]+([1-9]\d*)\][ \t]*$/gim,
  )) {
    const text = raw.slice(start, match.index).trim();
    if (pages.length) pages[pages.length - 1].text = text;
    else insist(!text, "visual_pages");
    insist(pages.length < 8, "visual_pages");
    pages.push({ page: Number(match[1]), unit: "page", text: "" });
    start = match.index + match[0].length;
  }
  insist(pages.length > 0, "visual_pages");
  pages[pages.length - 1].text = raw.slice(start).trim();
  return { visualPages: pages };
}

export function parseScanBatchJson(raw: string): Record<string, unknown> {
  const conflicts = new Set<string>();
  const output = scanJson(
    intakeContent(raw),
    INTAKE_MODEL_JSON_MAX_BYTES,
    true,
    8,
    conflicts,
  );
  if (!conflicts.size) return output;
  insist(
    Array.isArray(output.visualPages) &&
      !!output.draft &&
      typeof output.draft === "object" &&
      !Array.isArray(output.draft),
    "json_duplicate_key",
  );
  const draft = output.draft as Record<string, unknown>;
  if (conflicts.has("classification"))
    draft.classification = {
      courseId: null,
      academicYear: null,
      term: null,
      officialWeek: null,
      title: "扫描资料",
      materialType: "other",
      confidence: "low",
      evidence: [],
    };
  if (conflicts.has("tasks")) draft.tasks = [];
  if (conflicts.has("recallQuestions")) delete draft.recallQuestions;
  if (conflicts.has("warnings")) draft.warnings = [];
  const warnings = draft.warnings;
  insist(
    Array.isArray(warnings) &&
      warnings.length <= 20 &&
      warnings.every(
        (w) => typeof w === "string" && w.length > 0 && w.length <= 500,
      ),
    "json_duplicate_key",
  );
  draft.warnings = withOptionalRecallWarning(
    warnings,
    "部分整理建议前后不一致，已舍弃有冲突的部分，页面文字已保留。",
  );
  return output;
}

// Select only one fully balanced top-level JSON candidate. Strings and escaped
// quotes do not affect nesting; conflicting blocks are never silently chosen.
export function extractModelJson(raw: string): string {
  let text = raw.trim();
  const fences = [...text.matchAll(/^[\t ]*```([A-Za-z]*)[\t ]*\r?$/gmu)];
  if (fences.length) {
    insist(
      fences.length === 2 &&
        /^(?:|json)$/iu.test(fences[0][1]) &&
        fences[1][1] === "",
      "json_structure",
    );
    const before = text.slice(0, fences[0].index);
    const after = text.slice(fences[1].index! + fences[1][0].length);
    insist(!/[{}\[\]`]/u.test(before + after), "json_structure");
    text = text
      .slice(fences[0].index! + fences[0][0].length, fences[1].index)
      .trim();
    insist(text.length > 0, "json_empty");
  }
  // Preserve the existing narrowly reviewed missing-item-brace repair path.
  if (text.startsWith("{") && text.endsWith("}")) return text;
  const candidates: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const initial = text[i];
    insist(text.slice(i, i + 3) !== "```", "json_structure");
    insist(initial !== "}" && initial !== "]", "json_structure");
    if (initial !== "{" && initial !== "[") continue;
    const start = i,
      stack = [initial];
    let quoted = false,
      escaped = false;
    for (i++; i < text.length && stack.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "{" || c === "[") stack.push(c);
      else if (c === "}" || c === "]") {
        const open = stack.pop();
        insist(
          (open === "{" && c === "}") || (open === "[" && c === "]"),
          "json_structure",
        );
      }
    }
    if (stack.length && start === 0 && candidates.length === 0) return text;
    insist(!stack.length && !quoted && !escaped, "json_structure");
    candidates.push(text.slice(start, i));
    i--;
    insist(candidates.length === 1, "json_structure");
  }
  if (!candidates.length) return text;
  insist(candidates.length === 1, "json_structure");
  return candidates[0];
}

// Provider envelopes, intake and durable records still use strict JSON. Only
// grading receives bounded wrapper and unambiguous escape normalization.
export function parseGradeModelJson(
  raw: string,
  maxBytes = GRADE_MODEL_JSON_MAX_BYTES,
): Record<string, unknown> {
  insist(typeof raw === "string");
  insist(new TextEncoder().encode(raw).byteLength <= maxBytes, "json_size");
  let content = unwrapJsonStringLayers(raw);
  insist(content.length > 0, "json_empty");
  const fence =
    /^\s*```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```[\t ]*\s*$/iu.exec(content);
  if (fence) content = unwrapJsonStringLayers(fence[1]);
  insist(content.length > 0, "json_empty");
  const json = sanitizeModelJsonEscapes(extractModelJson(content));
  try {
    return parseStrictModelJson(json, maxBytes, true);
  } catch (originalError) {
    // Observed synthetic failure: the final item, containing report.review,
    // lacks exactly its closing brace before the final items-array bracket.
    // Insert only this structural delimiter; never synthesize fields or values.
    // Strict scanning and the unchanged source/answer validator still apply.
    if (
      modelOutputDiagnostic(originalError)?.reason !== "json_expected_separator"
    )
      throw originalError;
    const ending = /\}\s*\}\s*\](\s*)\}\s*$/u.exec(json);
    if (!ending) throw originalError;
    const bracket = ending.index + ending[0].indexOf("]");
    try {
      const parsed = parseStrictModelJson(
        json.slice(0, bracket) + "}" + json.slice(bracket),
        maxBytes,
        true,
      );
      const last = Array.isArray(parsed.items) ? parsed.items.at(-1) : null;
      const report =
        last && typeof last === "object" && !Array.isArray(last)
          ? (last as Record<string, unknown>).report
          : null;
      const review =
        report && typeof report === "object" && !Array.isArray(report)
          ? (report as Record<string, unknown>).review
          : null;
      if (
        parsed.schemaVersion === "unnc-private-grade-v1" &&
        review &&
        typeof review === "object" &&
        !Array.isArray(review) &&
        Array.isArray((review as Record<string, unknown>).options)
      )
        return parsed;
    } catch {
      // Preserve the original diagnostic; never accept a partially repaired body.
    }
    throw originalError;
  }
}

// Read raw bytes before JSON.parse can erase duplicate keys. The caller's same
// deadline covers both the transport and the streamed body, including cancel.
export async function readModelResponse(
  response: Response,
  signal: AbortSignal,
  maxBytes = 256_000,
): Promise<Record<string, unknown>> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    void response.body?.cancel().catch(() => undefined);
    return unsafeModelOutput("json_size");
  }
  const reader = response.body?.getReader();
  insist(reader);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let bytes = 0,
    raw = "";
  let abort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new IntakeError("UNAVAILABLE", 503, true));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    for (;;) {
      const chunk = await Promise.race([reader.read(), aborted]);
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      insist(bytes <= maxBytes, "json_size");
      raw += decoder.decode(chunk.value, { stream: true });
    }
    raw += decoder.decode();
    return parseStrictModelJson(raw, maxBytes);
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    return unsafeModelOutput("response_encoding");
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function only(
  value: Record<string, unknown>,
  keys: readonly string[],
  reason: ModelOutputReason,
) {
  insist(
    Object.keys(value).every((key) => keys.includes(key)),
    reason,
  );
}

export function modelResponseContent(
  body: Record<string, unknown>,
  expectedModel: string,
  maxCharacters = 48_000,
  allowLength = false,
): string {
  // Auxiliary non-streaming DeepSeek metadata (id/object/created/fingerprint)
  // is optional in synthetic fixtures; model is always required and exact.
  // Usage remains observational: missing/unsupported usage is unknown.
  // https://api-docs.deepseek.com/api/create-chat-completion/
  only(
    body,
    [
      "id",
      "object",
      "created",
      "model",
      "choices",
      "usage",
      "system_fingerprint",
    ],
    "envelope_root_fields",
  );
  insist(body.model === expectedModel, "envelope_model");
  if ("id" in body) insist(typeof body.id === "string", "envelope_metadata");
  if ("object" in body)
    insist(body.object === "chat.completion", "envelope_metadata");
  if ("created" in body)
    insist(
      Number.isSafeInteger(body.created) && (body.created as number) >= 0,
      "envelope_metadata",
    );
  if ("system_fingerprint" in body)
    insist(typeof body.system_fingerprint === "string", "envelope_metadata");
  insist(
    Array.isArray(body.choices) && body.choices.length === 1,
    "envelope_choices",
  );
  const choice: unknown = body.choices[0];
  insist(record(choice), "envelope_choices");
  only(
    choice,
    ["index", "finish_reason", "message", "logprobs"],
    "envelope_choice_fields",
  );
  insist(
    choice.finish_reason === "stop" ||
      (allowLength && choice.finish_reason === "length"),
    "envelope_finish",
  );
  if ("index" in choice) insist(choice.index === 0, "envelope_choices");
  if ("logprobs" in choice)
    insist(choice.logprobs === null, "envelope_choices");
  const message = choice.message;
  insist(record(message), "envelope_message");
  only(
    message,
    ["role", "content", "reasoning_content", "tool_calls"],
    "envelope_message_fields",
  );
  if ("role" in message)
    insist(message.role === "assistant", "envelope_message");
  if ("reasoning_content" in message)
    insist(
      message.reasoning_content === null ||
        (typeof message.reasoning_content === "string" &&
          message.reasoning_content.length <= 128_000 &&
          new TextEncoder().encode(message.reasoning_content).byteLength <=
            128_000),
      "envelope_reasoning",
    );
  if ("tool_calls" in message)
    insist(
      Array.isArray(message.tool_calls) && message.tool_calls.length === 0,
      "envelope_tools",
    );
  insist(
    typeof message.content === "string" &&
      message.content.length <= maxCharacters,
    "envelope_content",
  );
  // Thinking metadata is bounded above but never becomes business content.
  // Legacy disabled-thinking captures may omit it or retain null/empty values.
  return message.content;
}
