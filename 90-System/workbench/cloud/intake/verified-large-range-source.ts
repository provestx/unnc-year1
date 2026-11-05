import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser } from "./ports";
import type {
  LargeOriginal,
  R2LargeUploadStorage,
  VerifiedOriginal,
} from "./large-upload-storage";

// Only a caller which has checked account authority and obtained the existing
// immutable R2 proof may construct this source. The storage rechecks the proof
// and object version on every range request.
export function verifiedLargeRangeSource(
  storage: R2LargeUploadStorage,
  original: LargeOriginal,
  proof: VerifiedOriginal,
  signal: AbortSignal,
): Parameters<NonNullable<DocumentParser["parseRange"]>>[0] {
  let calls = 0,
    total = 0;
  return {
    byteLength: original.byteLength,
    serverSha256: original.serverSha256,
    async read(offset, length) {
      if (
        signal.aborted ||
        ++calls > 4096 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        (total += length) > 512 * 1024 * 1024
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      const value = await storage.readOriginalRange(
        original,
        proof,
        offset,
        length,
        signal,
      );
      if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
      return value;
    },
  };
}
