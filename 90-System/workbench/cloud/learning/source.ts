import { uuid } from "../../lib/stage2-contracts";
import {
  LearningError,
  initialSetSchema,
  type Selection,
  type VerifiedSource,
} from "../../lib/learning/domain";
import { bytesHash, canonical, requestHash } from "../../lib/intake/primitives";
import type {
  TrustedPrincipal,
  MaterialPort,
} from "../../lib/stage2-contracts";

// MaterialPort itself verifies receipts, current exact-version permission and
// clean-page question evidence. This adapter never accepts caller-supplied text.
export function assertLearningSourceSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503, true);
}

export async function resolveLearningSource(
  materials: Pick<
    MaterialPort,
    | "availability"
    | "initialQuestions"
    | "learningSourceRevision"
    | "learningSourceSnapshot"
  >,
  actor: TrustedPrincipal,
  selection: Selection,
  signal?: AbortSignal,
): Promise<VerifiedSource> {
  assertLearningSourceSignal(signal);
  const snapshot = materials.learningSourceSnapshot
    ? await materials.learningSourceSnapshot(
        actor,
        selection.materialVersionId,
        signal,
      )
    : undefined;
  assertLearningSourceSignal(signal);
  if (snapshot === null) throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const availability = snapshot
    ? snapshot.availability
    : await materials.availability(actor, selection.materialVersionId);
  assertLearningSourceSignal(signal);
  const pageSelection = /^private-pages-v1:[a-f0-9]{64}$/.test(
    selection.setRevision,
  );
  if (
    !availability.available ||
    availability.materialVersionId !== selection.materialVersionId ||
    (!pageSelection && availability.initialQuestions !== "ready")
  )
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const parsed = initialSetSchema.safeParse(
    snapshot
      ? pageSelection
        ? ((await snapshot.loadUnderstandingPages?.()) ??
          snapshot.understandingQuestions)
        : snapshot.initialQuestions
      : await materials.initialQuestions(actor, selection.materialVersionId),
  );
  assertLearningSourceSignal(signal);
  if (
    !availability.available ||
    availability.materialVersionId !== selection.materialVersionId ||
    !parsed.success ||
    parsed.data.materialVersionId !== selection.materialVersionId ||
    parsed.data.setId !== selection.setId ||
    parsed.data.revision !== selection.setRevision
  )
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const questionsById = new Map<
    string,
    (typeof parsed.data.questions)[number]
  >();
  for (const question of parsed.data.questions)
    if (!questionsById.has(question.questionId))
      questionsById.set(question.questionId, question);
  const questions = selection.questionIds.map((id) => questionsById.get(id));
  if (questions.some((q) => !q))
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  const safeQuestions = questions as VerifiedSource["questions"];
  await assertLearningSourceText(
    safeQuestions,
    parsed.data.provenance === "private_original" ||
      parsed.data.provenance === "private_ocr" ||
      parsed.data.provenance === "private_pages",
  );
  assertLearningSourceSignal(signal);
  const qualificationRevision =
    snapshot?.qualificationRevision ??
    (snapshot
      ? null
      : ((await materials.learningSourceRevision?.(
          actor,
          selection.materialVersionId,
        )) ?? null));
  assertLearningSourceSignal(signal);
  const fingerprint = await learningSourceFingerprint(
    selection,
    safeQuestions,
    qualificationRevision,
  );
  assertLearningSourceSignal(signal);
  return {
    selection: structuredClone(selection),
    questions: structuredClone(safeQuestions),
    ...(qualificationRevision ? { qualificationRevision } : {}),
    fingerprint,
  };
}

// Hashes alone do not give a grading model the material it must assess. Text is
// resolved on the server, covered by the source fingerprint and checked again
// after every fresh source read, including the egress check before sending.
export async function assertLearningSourceText(
  questions: VerifiedSource["questions"],
  required = false,
) {
  // Repeated excerpts within this one verification share a digest. No content
  // or authorization result is retained across requests or owners.
  const digests = new Map<string, Promise<string>>();
  for (const question of questions) {
    const text = question.sourceText;
    if (!text) {
      if (required) throw new LearningError("SOURCE_UNAVAILABLE", 403);
      continue;
    }
    if (
      text.length !== question.sources.length ||
      text.some((entry, index) => {
        const reference = {
          page: entry.page,
          excerptHash: entry.excerptHash,
          ...(entry.unit ? { unit: entry.unit } : {}),
        };
        return canonical(reference) !== canonical(question.sources[index]);
      })
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    for (const entry of text) {
      let digest = digests.get(entry.text);
      if (!digest) {
        digest = bytesHash(new TextEncoder().encode(entry.text));
        digests.set(entry.text, digest);
      }
      if ((await digest) !== entry.excerptHash)
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
    }
  }
}

export async function learningSourceFingerprint(
  selection: Selection,
  questions: VerifiedSource["questions"],
  qualificationRevision: string | null = null,
) {
  if (
    qualificationRevision !== null &&
    !uuid.safeParse(qualificationRevision).success
  )
    throw new LearningError("SOURCE_UNAVAILABLE", 403);
  return requestHash({
    selection,
    questions,
    ...(qualificationRevision ? { qualificationRevision } : {}),
  });
}
