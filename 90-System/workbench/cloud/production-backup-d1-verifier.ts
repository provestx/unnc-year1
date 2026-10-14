// <!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupDatabaseImage,
  type BackupMutationGate,
  type BackupObjectReference,
} from "./production-backup";
import {
  createD1BackupPort,
  type D1ApplicationSnapshot,
  type D1BackupLimits,
} from "./production-backup-adapters";
import type {
  LegacyAssetsNativeWrite,
  LegacyAssetsProducerScope,
} from "./production-legacy-assets-producer";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";
import { sha256, uuid } from "../lib/stage2-contracts";

// Application image verification only. Fixed existing bindings and a held
// native gate are supplied by the guard service, never by an RPC caller.
// No restore, schema creation, repair, lease release or production admission.
// Implicit rowid and sqlite_sequence are outside this application image.
export type ProductionBackupD1VerifierOptions = {
  source: { db: D1Database; resourceId: string; limits: D1BackupLimits };
  target: { db: D1Database; resourceId: string; limits: D1BackupLimits };
  referenceProjector(snapshot: D1ApplicationSnapshot):
    | Promise<{
        objectReferences: readonly BackupObjectReference[];
        jobReferences: readonly string[];
      }>
    | {
        objectReferences: readonly BackupObjectReference[];
        jobReferences: readonly string[];
      };
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
  gate: BackupMutationGate;
};
export type ProductionBackupD1VerificationInput = {
  write: LegacyAssetsNativeWrite;
  scope: LegacyAssetsProducerScope;
  scopeHash: string;
};
export type NativeD1RestoreIntent = {
  format: "unnc-native-d1-restore-intent-v1";
  operationId: string;
  scopeHash: string;
  writeId: string;
  resourceId: string;
  namespace: null;
  condition: "create-only";
  requestHash: string;
  sourceResourceId: string;
  snapshotSha256: string;
  beforeSnapshotSha256: string;
  epoch: ReleaseMaintenanceSnapshot;
};
export type ProductionBackupD1VerifiedRestore = Omit<
  NativeD1RestoreIntent,
  "format"
> & {
  format: "unnc-native-d1-restored-application-v1";
  outcome: "applied";
  afterSnapshotSha256: string;
  foreignKeyViolations: 0;
  grantsProductionAdmission: false;
};
export interface ProductionBackupD1Verifier {
  prepare(
    input: ProductionBackupD1VerificationInput,
  ): Promise<NativeD1RestoreIntent>;
  verify(
    intent: NativeD1RestoreIntent,
    input: ProductionBackupD1VerificationInput,
  ): Promise<ProductionBackupD1VerifiedRestore>;
}

const label = z.string().min(1).max(200);
const namespace = z
  .object({
    prefix: z.string().min(1).max(500),
    evidenceRef: z.string().min(1).max(500),
  })
  .strict();
const tuple = z
  .object({ resourceId: label, namespace: namespace.nullable() })
  .strict();
const scopeSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-scope-v1"),
    operationId: uuid,
    snapshotSha256: sha256,
    artifactRef: z.string().min(1).max(1024),
    source: tuple.extend({ version: label }),
    target: tuple.extend({ version: label }),
    repository: tuple,
    epoch: releaseSnapshotSchema,
    resources: z
      .array(tuple.extend({ role: label }))
      .min(7)
      .max(69),
  })
  .strict();
const writeSchema = z
  .object({
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: z.null(),
    requestHash: sha256,
    condition: z.literal("create-only"),
  })
  .strict();
const intentSchema = z
  .object({
    format: z.literal("unnc-native-d1-restore-intent-v1"),
    operationId: uuid,
    scopeHash: sha256,
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: z.null(),
    condition: z.literal("create-only"),
    requestHash: sha256,
    sourceResourceId: label,
    snapshotSha256: sha256,
    beforeSnapshotSha256: sha256,
    epoch: releaseSnapshotSchema,
  })
  .strict();
const verifiedSchema = intentSchema
  .omit({ format: true })
  .extend({
    format: z.literal("unnc-native-d1-restored-application-v1"),
    outcome: z.literal("applied"),
    afterSnapshotSha256: sha256,
    foreignKeyViolations: z.literal(0),
    grantsProductionAdmission: z.literal(false),
  })
  .strict();
const encoder = new TextEncoder();
const encode = (value: unknown) => encoder.encode(canonical(value));
function fail(
  code: ProductionBackupError["code"] = "CAPTURE_INCOMPLETE",
): never {
  throw new ProductionBackupError(code);
}
function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: ProductionBackupError["code"] = "CAPTURE_INCOMPLETE",
): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fail(code);
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function copy<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return fail();
  }
}
function same(
  a: unknown,
  b: unknown,
  code: ProductionBackupError["code"] = "ARTIFACT_MISMATCH",
) {
  if (canonical(a) !== canonical(b)) fail(code);
}
function applicationSnapshot(
  image: BackupDatabaseImage,
): D1ApplicationSnapshot {
  const decode = (raw: Uint8Array) =>
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  return {
    schema: decode(image.schemaBytes),
    tables: image.tables.map((table) => ({
      name: table.name,
      columns: [...table.columns],
      rows: decode(table.rowsBytes),
    })),
    foreignKeyViolations: image.foreignKeyViolations,
  };
}
// Exactly the existing aggregate restore-database request, including references.
function wireImage(image: BackupDatabaseImage) {
  return {
    ...image,
    schemaBytes: [...image.schemaBytes],
    tables: image.tables.map((table) => ({
      ...table,
      rowsBytes: [...table.rowsBytes],
    })),
  };
}

export function createProductionBackupD1Verifier(
  options: ProductionBackupD1VerifierOptions,
): ProductionBackupD1Verifier {
  if (
    !options ||
    typeof options.referenceProjector !== "function" ||
    typeof options.epoch !== "function" ||
    typeof options.gate?.run !== "function"
  )
    fail("INVALID_PORT");
  const sourceRaw = options.source?.db,
    targetRaw = options.target?.db;
  const sourceResourceId = parse(
    label,
    options.source?.resourceId,
    "INVALID_PORT",
  );
  const targetResourceId = parse(
    label,
    options.target?.resourceId,
    "INVALID_PORT",
  );
  if (sourceRaw === targetRaw || sourceResourceId === targetResourceId)
    fail("RESOURCE_ALIAS");
  function bind(raw: D1Database) {
    if (
      !raw ||
      typeof raw.prepare !== "function" ||
      typeof raw.batch !== "function"
    )
      fail("INVALID_PORT");
    return Object.freeze({
      prepare: raw.prepare.bind(raw),
      batch: raw.batch.bind(raw),
    }) as D1Database;
  }
  const sourceDb = bind(sourceRaw),
    targetDb = bind(targetRaw);
  const project = options.referenceProjector.bind(options);
  const projectExisting = (snapshot: D1ApplicationSnapshot) =>
    snapshot.schema.length === 0 && snapshot.tables.length === 0
      ? { objectReferences: [], jobReferences: [] }
      : project(snapshot);
  const epoch = options.epoch.bind(options);
  const run = options.gate.run.bind(options.gate);
  const source = createD1BackupPort({
    db: sourceDb,
    resourceId: sourceResourceId,
    limits: { ...options.source.limits },
    referenceProjector: projectExisting,
  });
  const target = createD1BackupPort({
    db: targetDb,
    resourceId: targetResourceId,
    limits: { ...options.target.limits },
    referenceProjector: projectExisting,
  });
  const emptySnapshotSha = digest(
    encode({ schema: [], tables: [], foreignKeyViolations: 0 }),
  );
  async function context(raw: ProductionBackupD1VerificationInput) {
    if (
      !raw ||
      Object.keys(raw).sort().join("\0") !==
        ["scope", "scopeHash", "write"].join("\0")
    )
      fail();
    const scope = freeze(parse(scopeSchema, copy(raw.scope)));
    const write = freeze(parse(writeSchema, copy(raw.write)));
    const scopeHash = parse(sha256, raw.scopeHash);
    if (scopeHash !== (await digest(encode(scope)))) fail("ARTIFACT_MISMATCH");
    if (scope.epoch.state !== "closed" || scope.epoch.manifestHash === null)
      fail("OPEN_OR_CHANGED_EPOCH");
    if (
      new Set(scope.resources.map((resource) => resource.role)).size !==
      scope.resources.length
    )
      fail();
    for (const [role, resourceId] of [
      ["source-database", sourceResourceId],
      ["target-database", targetResourceId],
    ]) {
      const declared = scope.resources.find(
        (resource) => resource.role === role,
      );
      const jobsRole =
        role === "source-database" ? "source-jobs" : "target-jobs";
      if (
        !declared ||
        declared.resourceId !== resourceId ||
        declared.namespace !== null ||
        scope.resources.some(
          (resource) =>
            resource.resourceId === resourceId &&
            resource.role !== role &&
            (resource.role !== jobsRole || resource.namespace !== null),
        )
      )
        fail("ARTIFACT_MISMATCH");
    }
    if (
      write.resourceId !== targetResourceId ||
      write.writeId !== `restore-database:${write.requestHash}`
    )
      fail("ARTIFACT_MISMATCH");
    async function checkEpoch() {
      const actual = parse(releaseSnapshotSchema, await epoch());
      if (actual.state !== "closed" || actual.manifestHash === null)
        fail("OPEN_OR_CHANGED_EPOCH");
      same(actual, scope.epoch, "OPEN_OR_CHANGED_EPOCH");
    }
    const gate: BackupMutationGate = Object.freeze({
      run: <T>(work: () => Promise<T>) =>
        run(async () => {
          await checkEpoch();
          // Epoch IO can await. Re-enter the held gate immediately at dispatch.
          const value = await run(work);
          await checkEpoch();
          return value;
        }),
    });
    await gate.run(async () => undefined);
    return { scope, scopeHash, write, gate };
  }
  async function capture(port: typeof source, gate: BackupMutationGate) {
    const image = await port.capture(gate);
    const wire = wireImage(image),
      snapshot = applicationSnapshot(image);
    const requestHash = await digest(encode(wire)),
      snapshotSha256 = await digest(encode(snapshot));
    await gate.run(async () => undefined);
    return { wire, snapshot, requestHash, snapshotSha256 };
  }
  function sourceMatches(
    actual: Awaited<ReturnType<typeof capture>>,
    ctx: Awaited<ReturnType<typeof context>>,
  ) {
    if (!actual.snapshot.schema.length || !actual.snapshot.tables.length)
      fail();
    if (
      actual.snapshotSha256 !== ctx.scope.snapshotSha256 ||
      actual.requestHash !== ctx.write.requestHash
    )
      fail("ARTIFACT_MISMATCH");
  }
  function empty(actual: Awaited<ReturnType<typeof capture>>) {
    return (
      actual.snapshot.schema.length === 0 &&
      actual.snapshot.tables.length === 0 &&
      actual.wire.objectReferences.length === 0 &&
      actual.wire.jobReferences.length === 0
    );
  }
  function binding(
    ctx: Awaited<ReturnType<typeof context>>,
    beforeSnapshotSha256: string,
  ): NativeD1RestoreIntent {
    return freeze(
      parse(intentSchema, {
        format: "unnc-native-d1-restore-intent-v1",
        operationId: ctx.scope.operationId,
        scopeHash: ctx.scopeHash,
        ...ctx.write,
        sourceResourceId,
        snapshotSha256: ctx.scope.snapshotSha256,
        beforeSnapshotSha256,
        epoch: ctx.scope.epoch,
      }),
    );
  }
  return Object.freeze({
    async prepare(input: ProductionBackupD1VerificationInput) {
      const ctx = await context(input);
      const initialSource = await capture(source, ctx.gate);
      sourceMatches(initialSource, ctx);
      const initialTarget = await capture(target, ctx.gate);
      if (!empty(initialTarget)) fail("TARGET_NOT_EMPTY");
      const finalSource = await capture(source, ctx.gate),
        finalTarget = await capture(target, ctx.gate);
      same(initialSource.wire, finalSource.wire, "OPEN_OR_CHANGED_EPOCH");
      if (!empty(finalTarget)) fail("TARGET_NOT_EMPTY");
      same(initialTarget.wire, finalTarget.wire, "OPEN_OR_CHANGED_EPOCH");
      const intent = binding(ctx, await emptySnapshotSha);
      if (encode(intent).byteLength > 4096) fail("CAPTURE_LIMIT");
      await ctx.gate.run(async () => undefined);
      return intent;
    },
    async verify(
      rawIntent: NativeD1RestoreIntent,
      input: ProductionBackupD1VerificationInput,
    ) {
      const intent = freeze(parse(intentSchema, copy(rawIntent)));
      if (encode(intent).byteLength > 4096) fail("CAPTURE_LIMIT");
      const ctx = await context(input);
      same(intent, binding(ctx, await emptySnapshotSha));
      const initialSource = await capture(source, ctx.gate);
      sourceMatches(initialSource, ctx);
      const initialTarget = await capture(target, ctx.gate);
      same(initialTarget.wire, initialSource.wire, "CAPTURE_INCOMPLETE");
      const finalSource = await capture(source, ctx.gate),
        finalTarget = await capture(target, ctx.gate);
      same(initialSource.wire, finalSource.wire, "OPEN_OR_CHANGED_EPOCH");
      same(initialTarget.wire, finalTarget.wire, "CAPTURE_INCOMPLETE");
      same(finalTarget.wire, finalSource.wire, "CAPTURE_INCOMPLETE");
      const verified = freeze(
        parse(verifiedSchema, {
          ...intent,
          format: "unnc-native-d1-restored-application-v1",
          outcome: "applied",
          afterSnapshotSha256: finalTarget.snapshotSha256,
          foreignKeyViolations: 0,
          grantsProductionAdmission: false,
        }),
      );
      await ctx.gate.run(async () => undefined);
      return verified;
    },
  });
}
