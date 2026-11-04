import {
  ProductionBackupError,
  createProtectedProductionBackupCoordinator,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupDatabaseImage,
  type BackupDatabasePort,
  type BackupMutationGate,
  type BackupResourceIdentity,
  type BackupStoragePort,
  type ProtectedProductionBackupPorts,
  type ProductionBackupSummary,
} from "./production-backup";
import {
  createD1BackupPort,
  type D1ApplicationSnapshot,
  type D1BackupLimits,
  type DurableOutboxBackupLimits,
} from "./production-backup-adapters";
import {
  createApplicationBackupProjection,
  type ApplicationBackupCoverage,
  type ApplicationBackupProjectionOptions,
  type ApplicationBackupCoverageProof,
} from "./production-backup-projection";
import {
  createProductionLegacyAssetsProducer,
  type ProductionLegacyAssetsProducerOptions,
} from "./production-legacy-assets-producer";

// Server composition only. No resource, key, native fence or admission provider
// is installed here. Stored records contain summaries, never rows or bodies.
type Side = {
  database: { db: D1Database; resourceId: string; limits: D1BackupLimits };
  originals: BackupStoragePort;
  clean: BackupStoragePort;
  jobsLimits: DurableOutboxBackupLimits;
};
export type ProductionBackupAggregateStore = {
  identity: BackupResourceIdentity;
  read(operationId: string): Promise<Uint8Array | null>;
  compareAndSwap(
    operationId: string,
    previousSha256: string | null,
    next: Uint8Array,
  ): Promise<"applied" | "conflict">;
};
export type ProductionBackupAggregateOptions = {
  source: Side;
  target: Side;
  artifact: Omit<
    ProtectedProductionBackupPorts["artifact"],
    "largeOriginals"
  > & {
    largeOriginals?: {
      source: R2Bucket;
      target: R2Bucket;
      maxTotalBytes: number;
    };
  };
  projection: Omit<ApplicationBackupProjectionOptions, "legacyAssets">;
  assets: Omit<ProductionLegacyAssetsProducerOptions, "additionalResources">;
  persistence: ProductionBackupAggregateStore;
  maxRecordBytes: number;
};
export type ProductionBackupAggregateSummary = {
  format: "unnc-production-backup-aggregate-v1";
  operationId: string;
  sourceRevision: string;
  scopeHash: string;
  snapshotSha256: string;
  core: ProductionBackupSummary;
  application: ApplicationBackupCoverage;
  aggregateSha256: string;
  grantsProductionAdmission: false;
};
type PreparedRecord = {
  format: "unnc-production-backup-prepared-v1";
  phase: "core-prepared";
  operationId: string;
  sourceRevision: string;
  scopeHash: string;
  snapshotSha256: string;
  core: ProductionBackupSummary;
  grantsProductionAdmission: false;
  preparedSha256: string;
};
declare const brand: unique symbol;
export type ProductionBackupAggregateProof = { readonly [brand]: true };
const proofs = new WeakMap<
  object,
  { owner: object; summary: ProductionBackupAggregateSummary }
>();
const encode = (v: unknown) => new TextEncoder().encode(canonical(v));
function fail(code: ProductionBackupError["code"] = "INVALID_PROOF"): never {
  throw new ProductionBackupError(code);
}
export function productionBackupAggregateProofSummary(
  proof: ProductionBackupAggregateProof,
) {
  const saved = proofs.get(proof);
  if (!saved) fail();
  return structuredClone(saved.summary);
}
function snapshot(image: BackupDatabaseImage): D1ApplicationSnapshot {
  const decode = (v: Uint8Array) =>
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(v));
  return {
    schema: decode(image.schemaBytes),
    tables: image.tables.map((t) => ({
      name: t.name,
      columns: [...t.columns],
      rows: decode(t.rowsBytes),
    })),
    foreignKeyViolations: image.foreignKeyViolations,
  };
}
function alias(a: BackupResourceIdentity, b: BackupResourceIdentity) {
  return a.handle === b.handle || a.resourceId === b.resourceId;
}
function disjoint(a: BackupResourceIdentity, b: BackupResourceIdentity) {
  const x = a.namespace?.prefix,
    y = b.namespace?.prefix;
  return x && y && !x.startsWith(y) && !y.startsWith(x);
}
export function createProductionBackupAggregate(
  raw: ProductionBackupAggregateOptions,
) {
  if (
    !raw?.source ||
    !raw.target ||
    !raw.assets ||
    !raw.artifact ||
    !raw.persistence
  )
    fail("INVALID_PORT");
  const handles = new WeakMap<object, object>(),
    bindings = new WeakMap<object, D1Database>();
  const bindIdentity = (v: BackupResourceIdentity): BackupResourceIdentity =>
    Object.freeze({
      resourceId: v.resourceId,
      handle: v.handle,
      ...(v.namespace ? { namespace: Object.freeze({ ...v.namespace }) } : {}),
    });
  const bindStorage = (v: BackupStoragePort): BackupStoragePort =>
    v.state === "absent"
      ? Object.freeze({ state: "absent", evidenceRef: v.evidenceRef })
      : Object.freeze({
          state: "present",
          identity: bindIdentity(v.identity),
          list: v.list.bind(v),
          read: v.read.bind(v),
          put: v.put.bind(v),
        });
  function bindSide(v: Side): Side {
    const actual = v.database.db;
    let db = bindings.get(actual);
    if (!db) {
      if (
        typeof actual?.prepare !== "function" ||
        typeof actual.batch !== "function"
      )
        fail("INVALID_PORT");
      db = Object.freeze({
        prepare: actual.prepare.bind(actual),
        batch: actual.batch.bind(actual),
      }) as D1Database;
      bindings.set(actual, db);
      handles.set(db, actual);
    }
    return Object.freeze({
      database: Object.freeze({
        db,
        resourceId: v.database.resourceId,
        limits: Object.freeze({ ...v.database.limits }),
      }),
      originals: bindStorage(v.originals),
      clean: bindStorage(v.clean),
      jobsLimits: Object.freeze({ ...v.jobsLimits }),
    });
  }
  const repository = raw.artifact.repository,
    crypto = raw.artifact.crypto;
  const options: ProductionBackupAggregateOptions = Object.freeze({
    source: bindSide(raw.source),
    target: bindSide(raw.target),
    artifact: Object.freeze({
      ref: raw.artifact.ref,
      repository: Object.freeze({
        identity: bindIdentity(repository.identity),
        read: repository.read.bind(repository),
        put: repository.put.bind(repository),
      }),
      crypto: Object.freeze({
        format: crypto.format,
        seal: crypto.seal.bind(crypto),
        open: crypto.open.bind(crypto),
      }),
      ...(raw.artifact.limits
        ? { limits: Object.freeze({ ...raw.artifact.limits }) }
        : {}),
      ...(raw.artifact.largeOriginals
        ? { largeOriginals: Object.freeze({ ...raw.artifact.largeOriginals }) }
        : {}),
    }),
    projection: Object.freeze({
      ...raw.projection,
      limits: Object.freeze({ ...raw.projection.limits }),
      ...(raw.projection.resolveObjectHash
        ? {
            resolveObjectHash: raw.projection.resolveObjectHash.bind(
              raw.projection,
            ),
          }
        : {}),
    }),
    assets: Object.freeze({
      ...raw.assets,
      epoch: raw.assets.epoch.bind(raw.assets),
      limits: Object.freeze({ ...raw.assets.limits }),
    }),
    persistence: Object.freeze({
      identity: bindIdentity(raw.persistence.identity),
      read: raw.persistence.read.bind(raw.persistence),
      compareAndSwap: raw.persistence.compareAndSwap.bind(raw.persistence),
    }),
    maxRecordBytes: raw.maxRecordBytes,
  });
  if (
    !options ||
    !Number.isSafeInteger(options.maxRecordBytes) ||
    options.maxRecordBytes < 1024 ||
    options.maxRecordBytes > 1024 * 1024 ||
    !options.persistence?.identity ||
    typeof options.persistence.read !== "function" ||
    typeof options.persistence.compareAndSwap !== "function"
  )
    fail("INVALID_PORT");
  const owner = {},
    store = options.persistence,
    readRecord = store.read.bind(store),
    cas = store.compareAndSwap.bind(store),
    sourceRevisionPattern = /^[a-f0-9]{40}$/,
    operationPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  function d1Port(config: Parameters<typeof createD1BackupPort>[0]) {
    const port = createD1BackupPort(config);
    return {
      ...port,
      identity: { ...port.identity, handle: handles.get(config.db)! },
    };
  }
  const diagnostic = d1Port({
    ...options.source.database,
    referenceProjector: () => ({ objectReferences: [], jobReferences: [] }),
  });
  const targetDiagnostic = d1Port({
    ...options.target.database,
    referenceProjector: () => ({ objectReferences: [], jobReferences: [] }),
  });
  const resources: { role: string; identity: BackupResourceIdentity }[] = [
    { role: "source-database", identity: diagnostic.identity },
    { role: "target-database", identity: targetDiagnostic.identity },
    {
      role: "main-protected-repository",
      identity: options.artifact.repository.identity,
    },
    { role: "aggregate-store", identity: store.identity },
  ];
  for (const [side, set] of [
    ["source", options.source],
    ["target", options.target],
  ] as const)
    for (const kind of ["originals", "clean"] as const) {
      const port = set[kind];
      if (port.state === "present")
        resources.push({ role: `${side}-${kind}`, identity: port.identity });
    }
  // Control writes must not change any namespace captured by either proof.
  const controls = [
    store.identity,
    options.assets.persistence.identity,
    options.assets.consistency.identity,
    options.assets.repository.identity,
    options.artifact.repository.identity,
  ];
  const captured = [
    diagnostic.identity,
    targetDiagnostic.identity,
    options.assets.source.identity,
    options.assets.target.reader.identity,
    ...resources
      .filter((r) => /-(originals|clean)$/.test(r.role))
      .map((r) => r.identity),
  ];
  for (const control of controls)
    for (const data of captured)
      if (alias(control, data) && !disjoint(control, data))
        fail("RESOURCE_ALIAS");
  for (let i = 0; i < controls.length; i++)
    for (const b of controls.slice(i + 1))
      if (alias(controls[i], b) && !disjoint(controls[i], b))
        fail("RESOURCE_ALIAS");
  const targetAssets = options.assets.target.reader.identity;
  for (const kind of ["originals", "clean"] as const) {
    const port = options.target[kind];
    if (
      port.state === "present" &&
      alias(port.identity, targetAssets) &&
      !disjoint(port.identity, targetAssets)
    )
      fail("RESOURCE_ALIAS");
  }
  const producer = createProductionLegacyAssetsProducer({
    ...options.assets,
    additionalResources: resources,
  });
  let busy = false;
  async function parseRecord(raw: Uint8Array) {
    if (!(raw instanceof Uint8Array) || raw.byteLength > options.maxRecordBytes)
      fail();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw),
      value = JSON.parse(text) as
        ProductionBackupAggregateSummary | PreparedRecord;
    if (
      canonical(value) !== text ||
      ![
        "unnc-production-backup-aggregate-v1",
        "unnc-production-backup-prepared-v1",
      ].includes(value?.format) ||
      value.grantsProductionAdmission !== false ||
      !sourceRevisionPattern.test(value.sourceRevision) ||
      !operationPattern.test(value.operationId) ||
      !/^[a-f0-9]{64}$/.test(value.scopeHash) ||
      !/^[a-f0-9]{64}$/.test(value.snapshotSha256)
    )
      fail();
    const allowed =
      value.format === "unnc-production-backup-aggregate-v1"
        ? [
            "format",
            "operationId",
            "sourceRevision",
            "scopeHash",
            "snapshotSha256",
            "core",
            "application",
            "aggregateSha256",
            "grantsProductionAdmission",
          ]
        : [
            "format",
            "phase",
            "operationId",
            "sourceRevision",
            "scopeHash",
            "snapshotSha256",
            "core",
            "preparedSha256",
            "grantsProductionAdmission",
          ];
    if (canonical(Object.keys(value).sort()) !== canonical(allowed.sort()))
      fail();
    const body: Record<string, unknown> = { ...value };
    const claimed =
      value.format === "unnc-production-backup-aggregate-v1"
        ? value.aggregateSha256
        : value.phase === "core-prepared"
          ? value.preparedSha256
          : fail();
    delete body.aggregateSha256;
    delete body.preparedSha256;
    if ((await digest(encode(body))) !== claimed) fail();
    return value;
  }
  async function work(
    input: { sourceRevision: string; operationId: string },
    recoverOnly: boolean,
  ) {
    if (
      busy ||
      !sourceRevisionPattern.test(input?.sourceRevision) ||
      !operationPattern.test(input?.operationId)
    )
      fail("INVALID_PORT");
    busy = true;
    try {
      // This unprojected capture supplies only a proposed hash. It is never
      // exposed as backup evidence; a held-session source capture rechecks it.
      const proposed = snapshot(await diagnostic.capture()),
        proposedSha = await digest(encode(proposed));
      return await producer.withSession(
        { operationId: input.operationId, snapshotSha256: proposedSha },
        async (assets, session) => {
          let prior = await session.run(() => readRecord(input.operationId));
          if (recoverOnly && prior === null) fail();
          const saved = prior === null ? null : await parseRecord(prior);
          if (
            saved &&
            (saved.operationId !== input.operationId ||
              saved.sourceRevision !== input.sourceRevision ||
              saved.snapshotSha256 !== proposedSha ||
              saved.scopeHash !== session.scopeHash)
          )
            fail();
          if (saved === null) {
            // Projection of the source can protect and restore ASSETS. Refuse a
            // dirty independent target before that projection has any effects.
            // An exact prepared/complete recovery instead verifies its existing
            // target and must never require that target to be empty again.
            const gate: BackupMutationGate = {
              run: (io) => session.run(io),
            };
            const empty = await targetDiagnostic.capture(gate);
            if (snapshot(empty).schema.length || empty.tables.length)
              fail("TARGET_NOT_EMPTY");
            for (const port of [options.target.originals, options.target.clean])
              if (port.state === "present") {
                const entries = await session.run(() => port.list(gate));
                if (!Array.isArray(entries)) fail("CAPTURE_INCOMPLETE");
                if (entries.length) fail("TARGET_NOT_EMPTY");
              }
            if ((await assets.target.list()).length) fail("TARGET_NOT_EMPTY");
          }
          const sourceOriginals = options.source.originals;
          if (
            options.projection.archivedOcr &&
            sourceOriginals.state !== "present"
          )
            fail("CAPTURE_INCOMPLETE");
          const projection = createApplicationBackupProjection({
            ...options.projection,
            legacyAssets: assets,
            ...(options.projection.archivedOcr &&
            sourceOriginals.state === "present"
              ? {
                  // Pending OCR intents may precede their object write. Determine
                  // presence from the actual fenced source bucket, not a guessed
                  // manifest value; the core backup also verifies both inventories.
                  async resolveObjectHash(ref) {
                    if (
                      ref.store === "originals" &&
                      /^visual\/[a-f0-9-]{36}\/ocr\/[a-f0-9-]{36}\//i.test(
                        ref.key,
                      )
                    ) {
                      const content = await session.run(() =>
                        sourceOriginals.read(ref.key),
                      );
                      return content === null ? null : digest(content);
                    }
                    if (!options.projection.resolveObjectHash)
                      fail("CAPTURE_INCOMPLETE");
                    return options.projection.resolveObjectHash(ref);
                  },
                }
              : {}),
          });
          let witness:
            | {
                snapshot: D1ApplicationSnapshot;
                proof: ApplicationBackupCoverageProof;
              }
            | undefined;
          const sourceDb = d1Port({
            ...options.source.database,
            async referenceProjector(actual) {
              if ((await digest(encode(actual))) !== proposedSha)
                fail("RESTORE_MISMATCH");
              const proof = await projection.captureCoverageProof(actual);
              const references = await projection.referenceProjector(actual);
              witness = { snapshot: structuredClone(actual), proof };
              return references;
            },
          });
          const targetDb = d1Port({
            ...options.target.database,
            referenceProjector: (actual) =>
              actual.schema.length === 0 && actual.tables.length === 0
                ? { objectReferences: [], jobReferences: [] }
                : projection.referenceProjector(actual),
          });
          const joinedGate = (
            gate?: BackupMutationGate,
          ): BackupMutationGate => ({
            run: (io) => session.run(() => (gate ? gate.run(io) : io())),
          });
          const write = async (
            role: string,
            identity: BackupResourceIdentity,
            value: unknown,
            io: () => Promise<void>,
          ) => {
            const requestHash = await digest(encode(value));
            await session.mutate(
              {
                writeId: `${role}:${requestHash}`,
                resourceId: identity.resourceId,
                namespace: identity.namespace ?? null,
                requestHash,
                condition: "create-only",
              },
              io,
            );
          };
          function databasePort(
            port: BackupDatabasePort,
            target: boolean,
          ): BackupDatabasePort {
            return {
              identity: port.identity,
              capture: (gate) => port.capture(joinedGate(gate)),
              async restore(image, gate) {
                if (!target) fail("INVALID_PORT");
                await write(
                  "restore-database",
                  port.identity,
                  {
                    ...image,
                    schemaBytes: [...image.schemaBytes],
                    tables: image.tables.map((t) => ({
                      ...t,
                      rowsBytes: [...t.rowsBytes],
                    })),
                  },
                  async () => {
                    const empty = await targetDiagnostic.capture(
                      joinedGate(gate),
                    );
                    if (snapshot(empty).schema.length || empty.tables.length)
                      fail("TARGET_NOT_EMPTY");
                    await port.restore(image, joinedGate(gate));
                  },
                );
              },
            };
          }
          function storagePort(
            port: BackupStoragePort,
            target: boolean,
          ): BackupStoragePort {
            if (port.state === "absent") return port;
            return {
              state: "present",
              identity: port.identity,
              list: (gate) => port.list(joinedGate(gate)),
              read: (key, gate) => port.read(key, joinedGate(gate)),
              async put(key, bytes, metadata) {
                if (!target) fail("INVALID_PORT");
                await write(
                  "restore-object",
                  port.identity,
                  {
                    key,
                    sha256: await digest(bytes),
                    metadata: metadata ?? null,
                  },
                  async () => {
                    if (await port.read(key, joinedGate()))
                      fail("TARGET_NOT_EMPTY");
                    await session.run(() => port.put(key, bytes, metadata));
                  },
                );
              },
            };
          }
          const side = (
            config: Side,
            db: BackupDatabasePort,
            target: boolean,
          ) => {
            const jobs = projection.createDurableJobsPort({
              db: config.database.db,
              resourceId: config.database.resourceId,
              limits: config.jobsLimits,
            });
            const jobIdentity = {
              ...jobs.identity,
              handle: handles.get(config.database.db)!,
            };
            return {
              database: databasePort(db, target),
              originals: storagePort(config.originals, target),
              clean: storagePort(config.clean, target),
              jobs: {
                ...jobs,
                identity: jobIdentity,
                async capture(gate?: BackupMutationGate) {
                  if (target) {
                    const empty = await targetDiagnostic.capture(
                      joinedGate(gate),
                    );
                    if (
                      snapshot(empty).schema.length === 0 &&
                      empty.tables.length === 0
                    )
                      return [];
                  }
                  return jobs.capture(joinedGate(gate));
                },
                restore: (
                  image: Parameters<typeof jobs.restore>[0],
                  gate: BackupMutationGate,
                ) => jobs.restore(image, joinedGate(gate)),
              },
            };
          };
          const repository = options.artifact.repository;
          const coordinator = createProtectedProductionBackupCoordinator({
            epoch: { read: () => session.run(options.assets.epoch) },
            source: side(options.source, sourceDb, false),
            target: side(options.target, targetDb, true),
            artifact: {
              ref: options.artifact.ref,
              crypto: options.artifact.crypto,
              ...(options.artifact.limits
                ? { limits: options.artifact.limits }
                : {}),
              ...(options.artifact.largeOriginals
                ? {
                    largeOriginals: {
                      ...options.artifact.largeOriginals,
                      async restore(
                        key: string,
                        sha256: string,
                        gate: BackupMutationGate,
                        action: () => Promise<void>,
                      ) {
                        if (options.target.originals.state !== "present")
                          fail("INVALID_PORT");
                        await write(
                          "restore-large-original",
                          options.target.originals.identity,
                          { key, sha256 },
                          () => joinedGate(gate).run(action),
                        );
                      },
                    },
                  }
                : {}),
              repository: {
                identity: repository.identity,
                read: (ref, gate) => repository.read(ref, joinedGate(gate)),
                async put(ref, record, gate) {
                  await write(
                    "main-artifact",
                    repository.identity,
                    { ref, metadata: record.metadata },
                    async () => {
                      if (await repository.read(ref, joinedGate(gate)))
                        fail("ARTIFACT_MISMATCH");
                      await repository.put(ref, record, joinedGate(gate));
                    },
                  );
                },
              },
            },
          });
          async function commitRecord(
            next: Uint8Array,
            phase: "prepared" | "complete",
          ) {
            if (next.byteLength > options.maxRecordBytes) fail("CAPTURE_LIMIT");
            const previousSha = prior ? await digest(prior) : null;
            await session.mutate(
              {
                writeId: `aggregate:${phase}:${input.operationId}`,
                resourceId: store.identity.resourceId,
                namespace: store.identity.namespace ?? null,
                requestHash: await digest(
                  encode({ previousSha, nextSha: await digest(next) }),
                ),
                condition: "cas",
              },
              async () => {
                if (
                  (await cas(
                    input.operationId,
                    previousSha,
                    Uint8Array.from(next),
                  )) !== "applied"
                )
                  fail();
              },
            );
            const readback = await session.run(() =>
              readRecord(input.operationId),
            );
            if (!readback || (await digest(readback)) !== (await digest(next)))
              fail();
            prior = Uint8Array.from(readback);
          }
          const coreProof = saved
            ? await coordinator.recover(saved.core)
            : await coordinator.captureAndRestore({
                sourceRevision: input.sourceRevision,
                async onPrepared(core) {
                  const body = {
                    format: "unnc-production-backup-prepared-v1" as const,
                    phase: "core-prepared" as const,
                    operationId: input.operationId,
                    sourceRevision: input.sourceRevision,
                    scopeHash: session.scopeHash,
                    snapshotSha256: proposedSha,
                    core,
                    grantsProductionAdmission: false as const,
                  };
                  await commitRecord(
                    encode({
                      ...body,
                      preparedSha256: await digest(encode(body)),
                    }),
                    "prepared",
                  );
                },
              });
          const core = await coordinator.verify(coreProof, {
            sourceRevision: input.sourceRevision,
            closedRevision: session.scope.epoch.revision,
            manifestHash: session.scope.epoch.manifestHash!,
          });
          if (!witness) fail();
          const application = await projection.verifyCoverageProof(
            witness.proof,
            witness.snapshot,
          );
          if (
            !application.complete ||
            application.legacyAssets.state !== "covered" ||
            application.snapshotSha256 !== proposedSha
          )
            fail();
          const evidence = application.legacyAssets.evidence;
          if (
            evidence.closedRevision !== core.closedRevision ||
            evidence.manifestHash !== core.manifestHash ||
            evidence.deploymentRevision !== core.deploymentRevision
          )
            fail();
          const body = {
            format: "unnc-production-backup-aggregate-v1" as const,
            operationId: input.operationId,
            sourceRevision: input.sourceRevision,
            scopeHash: session.scopeHash,
            snapshotSha256: proposedSha,
            core,
            application,
            grantsProductionAdmission: false as const,
          };
          const summary = {
              ...body,
              aggregateSha256: await digest(encode(body)),
            },
            next = encode(summary);
          if (next.byteLength > options.maxRecordBytes) fail("CAPTURE_LIMIT");
          if (
            saved?.format === "unnc-production-backup-aggregate-v1" &&
            canonical(saved) !== canonical(summary)
          )
            fail();
          if (saved?.format !== "unnc-production-backup-aggregate-v1")
            await commitRecord(next, "complete");
          const actual = await session.run(() => readRecord(input.operationId));
          if (!actual || (await digest(actual)) !== (await digest(next)))
            fail();
          // The CAS adapter is inside the native scope too. A record commit must
          // not conceal a last source/target/artifact change by that adapter.
          await coordinator.verify(coreProof, {
            sourceRevision: input.sourceRevision,
            closedRevision: core.closedRevision,
            manifestHash: core.manifestHash,
          });
          if (!witness) fail();
          await projection.verifyCoverageProof(witness.proof, witness.snapshot);
          const finalRecord = await session.run(() =>
            readRecord(input.operationId),
          );
          if (
            !finalRecord ||
            (await digest(finalRecord)) !== (await digest(next))
          )
            fail();
          await session.check();
          const proof = Object.freeze({}) as ProductionBackupAggregateProof;
          proofs.set(proof, { owner, summary });
          return proof;
        },
      );
    } catch (error) {
      if (error instanceof ProductionBackupError) throw error;
      return fail("PORT_FAILURE");
    } finally {
      busy = false;
    }
  }
  return Object.freeze({
    captureAndRestore: (input: {
      sourceRevision: string;
      operationId: string;
    }) => work(input, false),
    recover: (input: { sourceRevision: string; operationId: string }) =>
      work(input, true),
    async verify(proof: ProductionBackupAggregateProof) {
      const saved = proofs.get(proof);
      if (!saved || saved.owner !== owner) fail();
      const fresh = await work(saved.summary, true);
      const summary = productionBackupAggregateProofSummary(fresh);
      if (canonical(summary) !== canonical(saved.summary)) fail();
      return summary;
    },
  });
}
