import { IntakeError } from "../../lib/intake/errors";
import { withProductionBackupGuardWriter, type ProductionBackupGuardService, type ProductionBackupGuardWriterInput } from "../production-backup-guard";
import { R2LargeUploadStorage } from "./large-upload-storage";

// Candidate for an installed, server-owned guard. Hold the durable writer
// ticket over the WHOLE service operation, including its D1 transitions and
// all R2 writes. A failure leaves the ticket pending for reconciliation.
// The caller must use this for every writer of both configured resources;
// work must await every D1 dispatch before returning, including on failure.
// this adapter alone neither installs the guard nor grants restore authority.
export async function withLargeUploadWriter<T>(input: {
  guard: ProductionBackupGuardService;
  admission: ProductionBackupGuardWriterInput;
  bucket: R2Bucket;
  beforeWrite(): Promise<void>;
  work(storage: R2LargeUploadStorage): Promise<T>;
}): Promise<T> {
  const roles = new Set(input.admission?.resources?.map((resource) => resource.role));
  if (!roles.has("source-database") || !roles.has("source-originals") ||
      !input.bucket || typeof input.beforeWrite !== "function" || typeof input.work !== "function")
    throw new IntakeError("UNAVAILABLE", 503);
  return withProductionBackupGuardWriter(input.guard, input.admission, async (gate) =>
    input.work(new R2LargeUploadStorage(input.bucket, input.beforeWrite, gate)));
}
