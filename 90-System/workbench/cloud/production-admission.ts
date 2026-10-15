// Server action approval is separate from resource/assembly admission. No HTTP
// route or production approval source is installed here.
import { z } from "zod";
import { sha256 } from "../lib/stage2-contracts";
import {
  releaseSourceRef,
  releaseInitializeSchema,
  releaseReceiptSchema,
  type ReleaseMaintenanceSnapshot,
  type ReleaseInitializeInput,
  type ReleaseTransitionInput,
} from "../lib/access/release-maintenance";
import {
  createServerProductionAdmissionController,
  prepareProductionMaintenanceInitialization,
  releaseCanonicalJson,
  releaseDigest,
  maintenanceSnapshot,
} from "./access/release-maintenance";
import {
  productionAssemblyReview,
  productionAssemblyDigest,
  type ProductionAssemblyAuthority,
} from "./production-authority";

const actionSchema = z
  .object({
    schemaVersion: z.literal("unnc-production-admission-action-v1"),
    approvalId: releaseSourceRef,
    resourceId: releaseSourceRef,
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    assemblyDigest: sha256,
    action: z.enum(["initialize", "close", "open"]),
    inputDigest: sha256,
    expiresAt: z.number().int().safe().positive(),
    checks: z
      .array(
        z
          .object({
            sql: z
              .string()
              .min(1)
              .max(64000)
              .regex(/^\s*SELECT\b/i),
            bindings: z
              .array(z.union([z.string(), z.number().finite(), z.null()]))
              .max(500),
          })
          .strict(),
      )
      .min(1)
      .max(40),
  })
  .strict();
export type ProductionAdmissionRoot = {
  read(approvalId: string): Promise<unknown>;
  readOperation?(operationId: string): Promise<unknown>;
};
declare const stateBrand: unique symbol;
export type ReviewedProductionAdmissionState = { readonly [stateBrand]: true };
const states = new WeakMap<
  object,
  {
    database: D1Database;
    authority: ProductionAssemblyAuthority;
    snapshot: string;
  }
>();
export async function verifyReviewedProductionAdmissionState(
  database: D1Database,
  authority: ProductionAssemblyAuthority,
  root: ProductionAdmissionRoot,
): Promise<ReviewedProductionAdmissionState> {
  const review = productionAssemblyReview(authority, database);
  if (typeof root.readOperation !== "function") throw closed();
  const snapshot = await maintenanceSnapshot(database);
  const row = await database
    .prepare(
      "SELECT m.receipt,o.created_at FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id WHERE m.singleton=1",
    )
    .first<{ receipt: string; created_at: string }>();
  if (!row) throw closed();
  const receipt = releaseReceiptSchema.parse(JSON.parse(row.receipt));
  const record = actionSchema.safeParse(
    await root.readOperation(receipt.operationId),
  );
  if (!record.success) throw closed();
  const approved = actionSchema.safeParse(
    await root.read(record.data.approvalId),
  );
  if (
    !approved.success ||
    releaseCanonicalJson(approved.data) !== releaseCanonicalJson(record.data)
  )
    throw closed();
  const input =
    receipt.action === "initialize"
      ? {
          operationId: receipt.operationId,
          revision: receipt.newRevision,
          state: receipt.state,
          manifestHash: receipt.manifestHash,
        }
      : {
          operationId: receipt.operationId,
          expectedRevision: receipt.expectedRevision,
          revision: receipt.newRevision,
          manifestHash: receipt.manifestHash,
        };
  const digest = await releaseDigest(releaseCanonicalJson(record.data));
  const requestHash = await releaseDigest(
    releaseCanonicalJson({
      action: receipt.action,
      input,
      deploymentRevision: review.deploymentRevision,
      accountIds: [],
      productionApproval: digest,
    }),
  );
  if (
    record.data.resourceId !== review.resourceIds.database ||
    record.data.sourceRevision !== review.sourceRevision ||
    record.data.assemblyDigest !==
      productionAssemblyDigest(authority, database) ||
    record.data.action !== receipt.action ||
    record.data.inputDigest !==
      (await releaseDigest(
        releaseCanonicalJson({ action: receipt.action, input }),
      )) ||
    !Number.isFinite(Date.parse(row.created_at)) ||
    Date.parse(row.created_at) > record.data.expiresAt ||
    requestHash !== receipt.requestHash ||
    snapshot.revision !== receipt.newRevision ||
    snapshot.state !== receipt.state ||
    snapshot.manifestHash !== review.manifestHash ||
    snapshot.deploymentRevision !== review.deploymentRevision
  )
    throw closed();
  const after = await maintenanceSnapshot(database);
  productionAssemblyReview(authority, database);
  if (releaseCanonicalJson(after) !== releaseCanonicalJson(snapshot))
    throw closed();
  const proof = Object.freeze({}) as ReviewedProductionAdmissionState;
  states.set(proof, {
    database,
    authority,
    snapshot: releaseCanonicalJson(snapshot),
  });
  return proof;
}
export async function readReviewedProductionBootstrapState(
  database: D1Database,
  authority: ProductionAssemblyAuthority,
  root: ProductionAdmissionRoot,
  bootstrap: { approvalId: string; input: ReleaseInitializeInput },
): Promise<ReviewedProductionAdmissionState | undefined> {
  const review = productionAssemblyReview(authority, database);
  const input = releaseInitializeSchema.parse(bootstrap.input);
  if (
    typeof root.readOperation !== "function" ||
    input.state !== "closed" ||
    input.revision !== review.initialClosedRevision ||
    input.manifestHash !== review.manifestHash
  )
    throw closed();
  const approval = actionSchema.parse(await root.read(bootstrap.approvalId));
  const alias = actionSchema.parse(await root.readOperation(input.operationId));
  if (
    releaseCanonicalJson(approval) !== releaseCanonicalJson(alias) ||
    approval.approvalId !== bootstrap.approvalId ||
    approval.resourceId !== review.resourceIds.database ||
    approval.sourceRevision !== review.sourceRevision ||
    approval.assemblyDigest !== productionAssemblyDigest(authority, database) ||
    approval.action !== "initialize" ||
    approval.inputDigest !==
      (await releaseDigest(
        releaseCanonicalJson({ action: "initialize", input }),
      ))
  )
    throw closed();
  const row = await database
    .prepare(
      "SELECT * FROM release_maintenance_operations WHERE operation_id=?",
    )
    .bind(input.operationId)
    .first<Record<string, unknown>>();
  if (!row) {
    const existing = await database
      .prepare(
        "SELECT (SELECT count(*) FROM release_maintenance)+(SELECT count(*) FROM release_maintenance_operations) AS count",
      )
      .first<{ count: number }>();
    if (existing?.count !== 0) throw closed();
    return undefined;
  }
  const requestHash = await releaseDigest(
    releaseCanonicalJson({
      action: "initialize",
      input,
      deploymentRevision: review.deploymentRevision,
      accountIds: [],
      productionApproval: await releaseDigest(releaseCanonicalJson(approval)),
    }),
  );
  const expected = {
    operation_id: input.operationId,
    action: "initialize",
    request_hash: requestHash,
    expected_revision: null,
    new_revision: input.revision,
    manifest_hash: input.manifestHash,
    deployment_revision: review.deploymentRevision,
  };
  const receipt = releaseReceiptSchema.parse(JSON.parse(String(row.receipt)));
  if (
    Object.entries(expected).some(([key, value]) => row[key] !== value) ||
    releaseCanonicalJson(receipt) !==
      releaseCanonicalJson({
        version: 1,
        operationId: input.operationId,
        action: "initialize",
        expectedRevision: null,
        newRevision: input.revision,
        state: "closed",
        manifestHash: input.manifestHash,
        deploymentRevision: review.deploymentRevision,
        requestHash,
      }) ||
    typeof row.created_at !== "string" ||
    !Number.isFinite(Date.parse(row.created_at)) ||
    Date.parse(row.created_at) > approval.expiresAt
  )
    throw closed();
  // An expired action may prove completed history, never authorize another write.
  // The current epoch may have independently advanced to open or a later close.
  return verifyReviewedProductionAdmissionState(database, authority, root);
}
export function assertReviewedProductionAdmissionState(
  proof: ReviewedProductionAdmissionState,
  database: D1Database,
  authority: ProductionAssemblyAuthority,
  snapshot: ReleaseMaintenanceSnapshot,
): void {
  const saved =
    proof && typeof proof === "object" ? states.get(proof) : undefined;
  productionAssemblyReview(authority, database);
  if (
    !saved ||
    saved.database !== database ||
    saved.authority !== authority ||
    saved.snapshot !== releaseCanonicalJson(snapshot)
  )
    throw closed();
}
const closed = () =>
  new Error(
    "Production admission action unavailable; maintenance remains closed",
  );
export function createReviewedProductionAdmissionController({
  database,
  authority,
  root,
  now = Date.now,
}: {
  database: D1Database;
  authority: ProductionAssemblyAuthority;
  root: ProductionAdmissionRoot;
  now?: () => number;
}) {
  if (typeof root?.read !== "function" || typeof now !== "function")
    throw closed();
  productionAssemblyReview(authority, database);
  const transition = async (
    action: "initialize" | "close" | "open",
    approvalId: string,
    input: ReleaseInitializeInput | ReleaseTransitionInput,
    prepareOnly = false,
  ) => {
    input = Object.freeze(structuredClone(input));
    const review = productionAssemblyReview(authority, database);
    const inputDigest = await releaseDigest(
      releaseCanonicalJson({ action, input }),
    );
    const approval = actionSchema.safeParse(await root.read(approvalId));
    if (!approval.success) throw closed();
    const saved = structuredClone(approval.data);
    const anchor = await releaseDigest(releaseCanonicalJson(saved));
    const verify = async () => {
      productionAssemblyReview(authority, database);
      const record = actionSchema.safeParse(await root.read(approvalId));
      if (
        !record.success ||
        releaseCanonicalJson(record.data) !== releaseCanonicalJson(saved) ||
        saved.approvalId !== approvalId ||
        saved.resourceId !== review.resourceIds.database ||
        saved.sourceRevision !== review.sourceRevision ||
        saved.assemblyDigest !==
          productionAssemblyDigest(authority, database) ||
        saved.action !== action ||
        saved.inputDigest !== inputDigest ||
        saved.expiresAt <= now() ||
        input.manifestHash !== review.manifestHash ||
        (action === "initialize" &&
          (input.revision !== review.initialClosedRevision ||
            !("state" in input) ||
            input.state !== "closed"))
      )
        throw closed();
      productionAssemblyReview(authority, database);
    };
    await verify();
    const hooks = {
      authority,
      now,
      async before(
        actualAction: "initialize" | "close" | "open",
        actualInput: ReleaseInitializeInput | ReleaseTransitionInput,
      ) {
        if (
          actualAction !== action ||
          releaseCanonicalJson(actualInput) !== releaseCanonicalJson(input)
        )
          throw closed();
        await verify();
        return { hash: anchor, checks: saved.checks };
      },
      revalidate: verify,
    };
    if (prepareOnly)
      return prepareProductionMaintenanceInitialization(
        database,
        hooks,
        input as ReleaseInitializeInput,
      );
    const controller = createServerProductionAdmissionController(
      database,
      hooks,
    );
    return action === "initialize"
      ? controller.initialize(input as ReleaseInitializeInput)
      : controller[action](input as ReleaseTransitionInput);
  };
  return Object.freeze({
    prepareInitialize: (approvalId: string, input: ReleaseInitializeInput) =>
      transition("initialize", approvalId, input, true),
    initialize: (approvalId: string, input: ReleaseInitializeInput) =>
      transition("initialize", approvalId, input),
    close: (approvalId: string, input: ReleaseTransitionInput) =>
      transition("close", approvalId, input),
    open: (approvalId: string, input: ReleaseTransitionInput) =>
      transition("open", approvalId, input),
  });
}
