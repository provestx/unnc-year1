import {
  LearningError,
  initialSetSchema,
  type Selection,
  type VerifiedSource,
} from "../../lib/learning/domain";
import { requestHash } from "../../lib/intake/primitives";
import type {
  TrustedPrincipal,
  MaterialPort,
} from "../../lib/stage2-contracts";

// MaterialPort itself verifies receipts, current exact-version permission and
// clean-page question evidence. This adapter never accepts caller-supplied text.
export async function resolveLearningSource(
  materials: Pick<MaterialPort, "eligibility" | "initialQuestions">,
  actor: TrustedPrincipal,
  selection: Selection,
): Promise<VerifiedSource> {
  const eligibility = await materials.eligibility(
    actor,
    selection.materialVersionId,
  );
  const parsed = initialSetSchema.safeParse(
    await materials.initialQuestions(actor, selection.materialVersionId),
  );
  if (
    !eligibility.eligible ||
    eligibility.materialVersionId !== selection.materialVersionId ||
    !parsed.success ||
    parsed.data.materialVersionId !== selection.materialVersionId ||
    parsed.data.setId !== selection.setId ||
    parsed.data.revision !== selection.setRevision
  )
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const questions = selection.questionIds.map((id) =>
    parsed.data.questions.find((q) => q.questionId === id),
  );
  if (questions.some((q) => !q))
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const safeQuestions = questions as VerifiedSource["questions"];
  return {
    selection: structuredClone(selection),
    questions: structuredClone(safeQuestions),
    fingerprint: await requestHash({ selection, questions: safeQuestions }),
  };
}
