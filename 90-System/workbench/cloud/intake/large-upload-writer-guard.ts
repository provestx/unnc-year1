import { IntakeError } from "../../lib/intake/errors";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import { withProductionBackupGuardWriter, type ProductionBackupGuardService, type ProductionBackupGuardWriterInput } from "../production-backup-guard";
import { R2LargeUploadStorage } from "./large-upload-storage";
import { dispatchLargeUpload } from "./large-upload-api";
import type { LargeUploadService } from "./large-upload-service";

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

// Install only with the real fixed-group guard and after every other writer of
// the covered database and bucket is enrolled. Reads do not acquire a ticket.
export function createGuardedLargeUploadDispatch(input: {
  guard: ProductionBackupGuardService;
  bucket: R2Bucket;
  admission(principal: TrustedPrincipal): Promise<ProductionBackupGuardWriterInput>;
  beforeWrite(principal: TrustedPrincipal): Promise<void>;
  service(principal: TrustedPrincipal, storage: R2LargeUploadStorage): Promise<LargeUploadService>;
}) {
  if (!input.guard || !input.bucket || typeof input.admission !== "function" ||
      typeof input.beforeWrite !== "function" || typeof input.service !== "function")
    throw new IntakeError("UNAVAILABLE", 503);
  return async (request: Request, principal: TrustedPrincipal): Promise<unknown> => {
    const beforeWrite = () => input.beforeWrite(principal);
    if (request.method === "GET") {
      const storage = new R2LargeUploadStorage(input.bucket, beforeWrite);
      return dispatchLargeUpload(request, principal, await input.service(principal, storage));
    }
    if (request.method !== "POST") throw new IntakeError("INVALID_INPUT");
    const admission = await input.admission(principal);
    return withLargeUploadWriter({ guard: input.guard, admission, bucket: input.bucket, beforeWrite,
      work: async (storage) => dispatchLargeUpload(request, principal, await input.service(principal, storage)) });
  };
}
