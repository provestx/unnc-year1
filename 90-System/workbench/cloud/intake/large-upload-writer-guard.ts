import { IntakeError } from "../../lib/intake/errors";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  withProductionBackupGuardWriter,
  type ProductionBackupGuardService,
  type ProductionBackupGuardWriterInput,
  type ProductionBackupWriterGate,
} from "../production-backup-guard";
import { R2LargeUploadStorage } from "./large-upload-storage";
import { dispatchLargeUpload } from "./large-upload-api";
import { LargeUploadService } from "./large-upload-service";
import { currentBackupExecutionGate } from "../production-backup-execution";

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
  work(
    storage: R2LargeUploadStorage,
    gate: ProductionBackupWriterGate,
  ): Promise<T>;
}): Promise<T> {
  const roles = new Set(
    input.admission?.resources?.map((resource) => resource.role),
  );
  if (
    !roles.has("source-database") ||
    !roles.has("source-originals") ||
    !input.bucket ||
    typeof input.beforeWrite !== "function" ||
    typeof input.work !== "function"
  )
    throw new IntakeError("UNAVAILABLE", 503);
  return withProductionBackupGuardWriter(
    input.guard,
    input.admission,
    async (gate) =>
      input.work(
        new R2LargeUploadStorage(input.bucket, input.beforeWrite, gate),
        gate,
      ),
  );
}

// Install only with the real fixed-group guard and after every other writer of
// the covered database and bucket is enrolled. Reads do not acquire a ticket.
export function createGuardedLargeUploadDispatch(input: {
  guard: ProductionBackupGuardService;
  bucket: R2Bucket;
  isolatedOriginals?: boolean;
  admission(
    principal: TrustedPrincipal,
  ): Promise<ProductionBackupGuardWriterInput>;
  beforeWrite(principal: TrustedPrincipal): Promise<void>;
  service(
    principal: TrustedPrincipal,
    storage: R2LargeUploadStorage,
    beforeDatabaseDispatch?: () => void,
  ): Promise<LargeUploadService>;
}) {
  if (
    !input.guard ||
    !input.bucket ||
    typeof input.admission !== "function" ||
    typeof input.beforeWrite !== "function" ||
    typeof input.service !== "function"
  )
    throw new IntakeError("UNAVAILABLE", 503);
  return async (
    request: Request,
    principal: TrustedPrincipal,
  ): Promise<unknown> => {
    const beforeWrite = () => input.beforeWrite(principal);
    if (request.method === "GET") {
      const storage = new R2LargeUploadStorage(
        input.bucket,
        beforeWrite,
        undefined,
        input.isolatedOriginals,
      );
      return dispatchLargeUpload(
        request,
        principal,
        await input.service(principal, storage),
      );
    }
    if (request.method !== "POST") throw new IntakeError("INVALID_INPUT");
    // Construct the trusted service before acquiring a ticket. Any attempted
    // D1/R2 dispatch during construction fails closed because no gate exists.
    let currentGate: ProductionBackupWriterGate | null = null;
    const deferredGate = {
      run<T>(work: () => Promise<T>): Promise<T> {
        if (!currentGate) throw new IntakeError("UNAVAILABLE", 503);
        return currentGate.run(work);
      },
    };
    const storage = new R2LargeUploadStorage(
      input.bucket,
      beforeWrite,
      deferredGate,
      input.isolatedOriginals,
    );
    const marker = () => {
      if (!currentGate) throw new IntakeError("UNAVAILABLE", 503);
      currentGate.markExternalDispatch();
    };
    const service = await input.service(principal, storage, marker);
    const inherited = currentBackupExecutionGate(input.guard);
    if (inherited) {
      currentGate = inherited;
      try {
        return await dispatchLargeUpload(request, principal, service);
      } finally {
        currentGate = null;
      }
    }
    const admission = await input.admission(principal);
    const roles = new Set(
      admission?.resources?.map((resource) => resource.role),
    );
    if (!roles.has("source-database") || !roles.has("source-originals"))
      throw new IntakeError("UNAVAILABLE", 503);
    return withProductionBackupGuardWriter(
      input.guard,
      admission,
      async (gate) => {
        currentGate = gate;
        try {
          const publication = new URL(request.url).pathname.endsWith(
            "/large-publish",
          );
          if (
            service instanceof LargeUploadService &&
            service.tracksDispatch(storage, marker, publication)
          )
            gate.allowNoWriteRelease();
          return await dispatchLargeUpload(request, principal, service);
        } finally {
          currentGate = null;
        }
      },
    );
  };
}
