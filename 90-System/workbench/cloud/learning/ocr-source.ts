import { z } from "zod";
import { aiDraftSchema } from "../../lib/stage2-contracts";
import { requestHash } from "../../lib/intake/primitives";
import { INTAKE_AI_LIMITS } from "../../lib/intake/validation";
import { LearningError, type SqlCheck } from "../../lib/learning/domain";
import { D1OcrRevisionStore, type OcrRevision } from "./ocr-revision";
import {
  verifyOcrVisualCheckpoint,
  type OcrVisualCheckpoint,
} from "./ocr-visual-state";
import type { PrivateOriginalSnapshot } from "./private-source";

export const ocrResultSchema = z
  .object({
    pages: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(2000),
            unit: z.literal("page"),
            text: z.string().max(32000),
          })
          .strict(),
      )
      .min(1)
      .max(2000),
    draft: aiDraftSchema,
  })
  .strict();
const denied = (): never => {
  throw new LearningError("SOURCE_UNAVAILABLE", 403);
};
export const isPrivateOcrSelection = (revision: string) =>
  /^private-ocr-v1:[a-f0-9]{64}$/.test(revision);

// Preview/library reads must not deny the original when an OCR row cannot be
// joined. Commit and practice selection still use readCompletedOcrSource.
export async function peekCompletedOcrSource(
  db: D1Database,
  source: PrivateOriginalSnapshot,
): Promise<Awaited<ReturnType<typeof readCompletedOcrSource>>> {
  try {
    return await readCompletedOcrSource(db, source);
  } catch (error) {
    if (error instanceof LearningError && error.code === "SOURCE_UNAVAILABLE")
      return null;
    throw error;
  }
}

export async function readCompletedOcrSource(
  db: D1Database,
  source: PrivateOriginalSnapshot,
): Promise<{
  revision: OcrRevision;
  digest: string;
  pages: z.infer<typeof ocrResultSchema>["pages"];
  questions: NonNullable<z.infer<typeof aiDraftSchema>["recallQuestions"]>;
  checks: SqlCheck[];
} | null> {
  const revision = await new D1OcrRevisionStore(db).byVersion(
    source.ownerId,
    source.version.materialVersionId,
  );
  if (!revision || revision.state !== "complete") return null;
  const state = revision.checkpoint as
    (OcrVisualCheckpoint & { result?: unknown }) | null;
  if (
    !state ||
    !state.plan ||
    !(await verifyOcrVisualCheckpoint(revision, state)) ||
    state.plan.batches.some((batch) => batch.state !== "complete") ||
    revision.workDeadline !== null ||
    revision.intakeId !== source.row.intakeId ||
    revision.receiptId !== source.receipt.receiptId ||
    revision.originalId !== source.original.original.originalId ||
    revision.originalSha256 !== source.receipt.serverSha256 ||
    revision.originalByteLength !== source.receipt.byteLength ||
    revision.pageCount !== source.version.pageCount ||
    (await requestHash(source.pages)) !== revision.sourceHash
  )
    return denied();
  const result = ocrResultSchema.safeParse(state.result);
  if (
    !result.success ||
    result.data.pages.length !== revision.pageCount ||
    result.data.pages.some((page, index) => page.page !== index + 1) ||
    !result.data.pages.some((page) => page.text.trim()) ||
    result.data.pages.reduce((total, page) => total + page.text.length, 0) >
      INTAKE_AI_LIMITS.parsedCharacters
  )
    return denied();
  const questions = result.data.draft.recallQuestions ?? [];
  for (const question of questions)
    for (const evidence of question.sources) {
      const page = result.data.pages[evidence.page - 1];
      if (
        !page ||
        (evidence.unit ?? "page") !== "page" ||
        !evidence.excerpt.trim() ||
        !page.text.includes(evidence.excerpt)
      )
        return denied();
    }
  const digest = await requestHash({
    domain: "private-ocr-source-v1",
    ownerId: revision.ownerId,
    versionId: revision.versionId,
    receiptId: revision.receiptId,
    originalId: revision.originalId,
    originalSha256: revision.originalSha256,
    sourceHash: revision.sourceHash,
    revisionId: revision.revisionId,
    plan: state.plan,
    result: result.data,
  });
  return {
    revision,
    digest,
    pages: result.data.pages,
    questions,
    checks: [
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_ocr_revisions WHERE owner_id=? AND revision_id=? AND row_revision=? AND state='complete' AND payload=?) THEN 1 ELSE 0 END",
        bindings: [
          revision.ownerId,
          revision.revisionId,
          revision.rowRevision,
          JSON.stringify(revision),
        ],
      },
    ],
  };
}
