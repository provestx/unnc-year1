import { uuid, sha256 } from "../../lib/stage2-contracts";
import {
  LearningError,
  selectionSchema,
  type LearningCommitGuard,
} from "../../lib/learning/domain";
import type { AccessIdentityPort } from "../access/identity";
import { resolveLearningSource, learningSourceFingerprint } from "./source";
import {
  isPrivateOriginalSelection,
  isPrivatePageSelection,
  readPrivateOriginalSnapshot,
  privateOriginalQuestionSet,
  privateOriginalPageSourceSet,
  privateOcrQuestionSet,
  privateOriginalSnapshotChecks,
} from "./private-source";
import { isPrivateOcrSelection, readCompletedOcrSource } from "./ocr-source";

export function createD1LearningCommitGuard(
  db: D1Database,
  identity: AccessIdentityPort,
  options: { materialLifecycle?: boolean } = {},
): LearningCommitGuard {
  return {
    async checks(principal, source, signal) {
      const active = () => {
        if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503);
      };
      active();
      const identityChecks = await identity.transactionChecks(
        principal,
        signal,
      );
      active();
      if (!identityChecks.length) throw new LearningError("UNAVAILABLE", 503);
      if (source === null) return identityChecks;
      if (
        principal.kind !== "account" ||
        principal.dataOwner !== principal.accountId ||
        !uuid.safeParse(principal.accountId).success ||
        !selectionSchema.safeParse(source.selection).success ||
        !sha256.safeParse(source.fingerprint).success
      )
        throw new LearningError("SOURCE_UNAVAILABLE", 403);

      if (
        isPrivateOriginalSelection(source.selection.setRevision) ||
        isPrivateOcrSelection(source.selection.setRevision) ||
        isPrivatePageSelection(source.selection.setRevision)
      ) {
        const snapshot = await readPrivateOriginalSnapshot(
          db,
          principal.accountId,
          source.selection.materialVersionId,
          { ...options, preferQuestions: true, signal },
        );
        active();
        if (!snapshot) throw new LearningError("SOURCE_UNAVAILABLE", 403);
        const ocr = isPrivateOcrSelection(source.selection.setRevision)
          ? await privateOcrQuestionSet(db, snapshot, signal)
          : null;
        const pageOcr =
          isPrivatePageSelection(source.selection.setRevision) &&
          source.selection.setRevision !==
            "private-pages-v1:" + snapshot.sourceDigest
            ? await readCompletedOcrSource(db, snapshot)
            : null;
        const set = isPrivateOcrSelection(source.selection.setRevision)
          ? (ocr?.set ?? null)
          : isPrivatePageSelection(source.selection.setRevision)
            ? await privateOriginalPageSourceSet(
                pageOcr
                  ? {
                      ...snapshot,
                      pages: pageOcr.pages,
                      sourceDigest: pageOcr.digest,
                    }
                  : snapshot,
                signal,
              )
            : await privateOriginalQuestionSet(snapshot);
        active();
        const verified = await resolveLearningSource(
          {
            async availability() {
              return {
                materialVersionId: snapshot.version.materialVersionId,
                receiptId: snapshot.receipt.receiptId,
                available: true,
                initialQuestions: set ? "ready" : "unavailable",
              };
            },
            async initialQuestions() {
              return set;
            },
            async learningSourceRevision() {
              return snapshot.lifecycleRevision;
            },
          },
          principal,
          source.selection,
          signal,
        );
        active();
        if (
          verified.fingerprint !== source.fingerprint ||
          (await learningSourceFingerprint(
            source.selection,
            source.questions,
            source.qualificationRevision ?? null,
          )) !== source.fingerprint
        )
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
        return [
          ...identityChecks,
          ...privateOriginalSnapshotChecks(snapshot, options),
          ...(ocr?.checks ?? pageOcr?.checks ?? []),
        ];
      }

      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    },
  };
}
