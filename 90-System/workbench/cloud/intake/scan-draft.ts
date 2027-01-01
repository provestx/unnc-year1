import { z } from "zod";
import { classificationSchema } from "../../lib/stage2-contracts";
import { modelOutputDiagnostic } from "../../lib/model-output-diagnostics";
import { literalEvidenceMatcher } from "../../lib/intake/evidence";
import { withOptionalRecallWarning } from "../../lib/intake/optional-recall";
import {
  emptyVisualDraft,
  validateVisualDraft,
  type DraftInput,
} from "../../lib/intake/validation";

// Map only typographic variants in a Chinese heading. Never delete a word
// boundary, sign or digit. The caller stores a slice of the actual page.
function heading(text: string) {
  let key = "";
  const positions: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (/\s/u.test(char)) {
      const start = i;
      while (i + 1 < text.length && /\s/u.test(text[i + 1])) i++;
      if (
        /\p{Script=Han}/u.test(text[start - 1] ?? "") &&
        /\p{Script=Han}/u.test(text[i + 1] ?? "")
      )
        continue;
      positions.push(start);
      key += " ";
      continue;
    }
    const index = "，：；！？（）".indexOf(char);
    key += index < 0 ? char : ",:;!?()"[index];
    positions.push(i);
  }
  return { key, positions };
}

function scanQuote(text: string, excerpt: string) {
  const literal = literalEvidenceMatcher(text)(excerpt);
  if (literal) return literal;
  if (!/\p{Script=Han}/u.test(excerpt)) return null;
  const page = heading(text),
    needle = heading(excerpt.trim()).key;
  const start = page.key.indexOf(needle);
  if (!needle || start < 0 || page.key.indexOf(needle, start + 1) !== -1)
    return null;
  const slice = text.slice(
    page.positions[start],
    page.positions[start + needle.length - 1] + 1,
  );
  return heading(slice).key === needle ? slice : null;
}

// Only recover classification errors after the complete response passed
// raw size, unsafe-text, visual shape and page-order checks. Keep all other
// fields intact so the strict validator can check them again.
const recoverableDraft = z
  .object({
    warnings: z.array(z.string().min(1).max(500)).max(20),
  })
  .passthrough();

async function validateWithClassification(raw: unknown, input: DraftInput) {
  try {
    return await validateVisualDraft(raw, input);
  } catch (error) {
    const diagnostic = modelOutputDiagnostic(error);
    if (!diagnostic) throw error;
    const { reason, schemaPath } = diagnostic;
    const mismatch =
      reason === "evidence_excerpt" &&
      schemaPath === "classification.evidence.[].excerpt";
    const badSuggestion =
      reason === "business_title" ||
      reason === "business_course" ||
      (reason === "business_schema" &&
        (schemaPath === "classification" ||
          schemaPath?.startsWith("classification.")));
    if (!mismatch && !badSuggestion) throw error;
    const output = raw as {
      visualPages: Array<{ page: number; text: string }>;
      draft: unknown;
    };
    const parsed = recoverableDraft.safeParse(output.draft);
    if (!parsed.success) throw error;
    const draft = parsed.data;
    if (mismatch) {
      const proposal = classificationSchema.safeParse(draft.classification);
      if (!proposal.success) throw error;
      let restored = true;
      for (const ref of proposal.data.evidence) {
        const page = output.visualPages.find((p) => p.page === ref.page);
        if (!page || (ref.unit ?? "page") !== "page" || !ref.excerpt.trim())
          throw error;
        const quote = scanQuote(page.text.trim(), ref.excerpt);
        if (!quote || quote.length > 500) restored = false;
        else ref.excerpt = quote;
      }
      if (restored)
        return validateVisualDraft(
          { ...output, draft: { ...draft, classification: proposal.data } },
          input,
        );
    }
    // Never keep a course, deadline or claim on the strength of a discarded
    // classification. Any independently supported tasks still need review.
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
    draft.warnings = withOptionalRecallWarning(
      draft.warnings,
      mismatch
        ? "部分页面的分类依据与原文不符，已舍弃该部分分类建议。请核对资料类型。"
        : "部分页面的分类信息不完整，已保留识别文字。请核对资料类型。",
    );
    return validateVisualDraft({ ...output, draft }, input);
  }
}

// Optional suggestions can fail together. Once the original visual and safety
// checks have passed, keep only the original pages and validate them again.
export async function validateScanDraft(raw: unknown, input: DraftInput) {
  const image =
    input.document?.sourceUnit === "image" &&
    input.document.unitCount === 1 &&
    !input.visualBatch &&
    !input.generationIntent;
  const scan =
    input.visualBatch && input.document?.mediaType === "application/pdf";
  if (
    (!image && !scan) ||
    input.archivedOcrRevisionId ||
    input.extractedPages.some((p) => p.text.trim())
  )
    return validateVisualDraft(raw, input);
  try {
    return image
      ? await validateVisualDraft(raw, input)
      : await validateWithClassification(raw, input);
  } catch (error) {
    const diagnostic = modelOutputDiagnostic(error);
    if (
      !diagnostic ||
      ![
        "business_schema",
        "business_confidence",
        "business_course",
        "business_title",
        "business_task",
        "business_deadline",
        "business_question",
        "evidence_blank",
        "evidence_page",
        "evidence_unit",
        "evidence_excerpt",
      ].includes(diagnostic.reason)
    )
      throw error;
    const draft = emptyVisualDraft();
    const original = raw as {
      visualPages: unknown;
      draft?: { schemaVersion?: unknown };
    };
    if (original.draft?.schemaVersion !== draft.schemaVersion) throw error;
    draft.classification.title = image ? "图片资料" : "扫描资料";
    draft.warnings = [
      image
        ? "已识别图片文字。请确认标题和课程后再保存。"
        : "部分页面的整理建议无法核实，已保留页面文字，请核对分类。",
    ];
    return validateVisualDraft(
      { visualPages: original.visualPages, draft },
      input,
    );
  }
}

// Keep the existing receipt shape so the merge and archive paths can recheck
// page order and source text without asking the model for a draft per batch.
export async function validateTranscription(
  output: Record<string, unknown>,
  input: DraftInput,
) {
  const draft = emptyVisualDraft();
  draft.classification.title = "扫描资料";
  draft.warnings = ["仅提取了页面文字，请核对资料标题和分类。"];
  return validateVisualDraft({ ...output, draft }, input);
}
