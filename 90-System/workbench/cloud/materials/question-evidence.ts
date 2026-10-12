import { uuid } from "../../lib/stage2-contracts";
import {
  questionEvidenceVerifier,
  type QuestionEvidenceVerifier,
  type TrustedInitialQuestionEvidence,
} from "./service";

// Read-only proof adapter. Only an independently verified persisted row can
// enable a question set; credentials or a matching question revision cannot.
export function createD1QuestionEvidenceVerifier(
  db: D1Database,
): QuestionEvidenceVerifier {
  return {
    async verify(version, manifest, questions) {
      const verifier = questionEvidenceVerifier(
        async (materialVersionId, manifestRevision) => {
          try {
            const result = await db
              .prepare(
                `SELECT proof_id,version_id,manifest_revision,set_revision,revision,payload
                 FROM material_question_proofs
                 WHERE version_id=? AND manifest_revision=? AND set_revision=? AND state='verified'`,
              )
              .bind(materialVersionId, manifestRevision, questions.revision)
              .all<{
                proof_id: string;
                version_id: string;
                manifest_revision: string;
                set_revision: string;
                revision: string;
                payload: string;
              }>();
            if (!result.success || result.results.length !== 1) return null;
            const row = result.results[0];
            if (
              !uuid.safeParse(row.proof_id).success ||
              !uuid.safeParse(row.revision).success ||
              row.version_id !== materialVersionId ||
              row.manifest_revision !== manifestRevision ||
              row.set_revision !== questions.revision ||
              typeof row.payload !== "string"
            )
              return null;
            // The existing verifier strictly validates this unknown JSON and
            // binds its hash, page hashes and excerpts to the requested set.
            return JSON.parse(row.payload) as TrustedInitialQuestionEvidence;
          } catch {
            return null;
          }
        },
      );
      return verifier.verify(version, manifest, questions);
    },
  };
}
