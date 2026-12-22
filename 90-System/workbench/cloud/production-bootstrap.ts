// Existing private R2 supplies server-owned review records. Application uploads
// can write only original/ and clean/; no route writes this control prefix.
import { z } from "zod";
import type { AccountEnv } from "./accounts";
import {
  releaseInitializeSchema,
  releaseTransitionSchema,
} from "../lib/access/release-maintenance";
import {
  releaseCanonicalJson,
  releaseDigest,
} from "./access/release-maintenance";
import {
  registerNamedProductionResourceAssembly,
  productionResourceNames,
  productionResourceIds,
} from "./production-resource-bindings";
import { productionModelDomainServices } from "./production-assembly";
import { createProductionModelDomainPorts } from "./production-model-ports";
import type { FiniteBudgetPolicy } from "./intake/budget";
import type {
  ModelTemplate,
  ModelEvidenceReadRoot,
} from "./model-request-proof";
import {
  loadProductionAssemblyAuthority,
  type ProductionReviewRoot,
} from "./production-authority";

export type ProductionBootstrapEnv = AccountEnv & {
  MATERIAL_ORIGINALS?: R2Bucket;
  MATERIAL_CLEAN?: R2Bucket;
  GRADER_API_KEY?: string;
};
const locator = z.string().regex(/^[a-z0-9_.:-]{1,120}$/i);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const deploymentSchema = z
  .object({
    schemaVersion: z.literal("unnc-production-bootstrap-v1"),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    assemblyApprovalId: locator,
    migrationApprovalId: locator.optional(),
    bootstrap: z
      .object({ approvalId: locator, input: releaseInitializeSchema })
      .strict()
      .optional(),
    open: z
      .object({ approvalId: locator, input: releaseTransitionSchema })
      .strict()
      .optional(),
    owner: z
      .object({
        approvalId: locator,
        execute: z.literal("activate").optional(),
      })
      .strict()
      .optional(),
    model: z
      .object({
        approvalId: locator,
        policy: z.unknown(),
        templates: z
          .array(
            z
              .object({
                id: z.string().regex(/^[a-z0-9_.:-]{1,80}$/i),
                purpose: z.enum(["intake_draft", "private_learning_grade"]),
                text: z.string().min(1).max(48000),
              })
              .strict(),
          )
          .min(2)
          .max(2),
        outputTokens: z
          .object({
            intake: z.number().int().min(1).max(8192),
            learning: z.number().int().min(1).max(8192),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export function parseProductionDeployment(raw: unknown) {
  return deploymentSchema.parse(raw);
}
const prefix = "release-reviews/";
const maxRecordBytes = 256_000;
const unavailable = () =>
  new Error("Production review records unavailable; admission closed");
const sources = new WeakMap<
  object,
  { sourceRevision: string; pending: Promise<void> }
>();

export function createProductionReviewReaders(bucket: R2Bucket) {
  const read = async (key: string): Promise<unknown> => {
    const object = await bucket.get(prefix + key);
    if (!object) return null;
    if (
      !Number.isSafeInteger(object.size) ||
      object.size < 1 ||
      object.size > maxRecordBytes
    )
      throw unavailable();
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== object.size || bytes.byteLength > maxRecordBytes)
      throw unavailable();
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      throw unavailable();
    }
  };
  const approved = (kind: string, id: string) => {
    if (!locator.safeParse(id).success) throw unavailable();
    return read(kind + "/" + id + ".json");
  };
  const evidence = async (kind: string, sha: string) => {
    if (!digest.safeParse(sha).success || !/^[a-z_]+$/i.test(kind))
      throw unavailable();
    const raw = await read("evidence/" + kind + "/" + sha + ".json");
    const parsed = z
      .object({
        binding: z
          .object({
            approvalId: locator,
            sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
            manifestHash: digest.optional(),
            evidenceDigest: digest.optional(),
            bindingDigest: digest.optional(),
            budgetDigest: digest.optional(),
          })
          .strict(),
        evidence: z.unknown(),
      })
      .strict()
      .safeParse(raw);
    if (
      !parsed.success ||
      (await releaseDigest(releaseCanonicalJson(parsed.data.evidence))) !== sha
    )
      return null;
    return { binding: parsed.data.binding, evidence: parsed.data.evidence };
  };
  const assembly: ProductionReviewRoot = {
    read: (id) => approved("assembly", id),
    async readEvidence(kind, sha) {
      const result = await evidence(kind, sha);
      if (!result?.binding.manifestHash) return null;
      const binding = {
        ...result.binding,
        kind,
        digest: sha,
        manifestHash: result.binding.manifestHash,
      };
      if (kind === "modelExecution") return binding;
      const details = z
        .object({
          method: z.string().min(1).max(80),
          summary: z.string().trim().min(1).max(48000),
        })
        .safeParse(result?.evidence);
      return details.success ? { ...binding, ...details.data } : null;
    },
  };
  const model: ModelEvidenceReadRoot = {
    read: (id) => approved("model", id),
    async readEvidence(kind, sha) {
      const result = await evidence(kind, sha);
      return result?.binding.evidenceDigest
        ? {
            ...result.binding,
            kind,
            digest: sha,
            evidenceDigest: result.binding.evidenceDigest,
          }
        : null;
    },
  };
  return Object.freeze({
    deployment: (sourceRevision: string) => {
      if (!/^[a-f0-9]{40}$/.test(sourceRevision)) throw unavailable();
      return read("deployments/" + sourceRevision + ".json");
    },
    assembly,
    admission: {
      read: (id: string) => approved("admission", id),
      readOperation: (id: string) => {
        if (!z.string().uuid().safeParse(id).success) throw unavailable();
        return read("admission-operations/" + id + ".json");
      },
    },
    migration: { read: (id: string) => approved("migration", id) },
    bindingDelta: (sha: string) => evidence("sourceValidation", sha),
    owner: { read: (id: string) => approved("owner", id) },
    model,
    settlement: async (input: { requestHash: string }) => {
      if (!digest.safeParse(input.requestHash).success) throw unavailable();
      return read("settlements/" + input.requestHash + ".json");
    },
  });
}

// No credentials, permission changes, AI calls, migrations or approval records
// are created. Enabling flags supplies no review evidence by itself.
export async function registerProductionResourceBootstrap(
  env: ProductionBootstrapEnv,
  sourceRevision: string,
): Promise<void> {
  if (env.STAGE2_ACCESS_ENABLED !== "true") return;
  const previous = sources.get(env);
  if (previous) {
    if (previous.sourceRevision !== sourceRevision) throw unavailable();
    return previous.pending;
  }
  if (
    env.ACCOUNTS_ENABLED !== "true" ||
    !/^[a-f0-9]{40}$/.test(sourceRevision) ||
    !env.DB ||
    !env.MATERIAL_ORIGINALS ||
    !env.MATERIAL_CLEAN ||
    env.MATERIAL_ORIGINALS === env.MATERIAL_CLEAN
  )
    throw unavailable();
  const pending = (async () => {
    const roots = createProductionReviewReaders(env.MATERIAL_ORIGINALS!);
    const deployment = deploymentSchema.parse(
      await roots.deployment(sourceRevision),
    );
    if (deployment.sourceRevision !== sourceRevision) throw unavailable();
    await loadProductionAssemblyAuthority({
      database: env.DB,
      approvalId: deployment.assemblyApprovalId,
      sourceRevision,
      resourceIds: productionResourceIds,
      root: roots.assembly,
    });
    registerNamedProductionResourceAssembly(env, {
      approvalId: deployment.assemblyApprovalId,
      sourceRevision,
      root: roots.assembly,
      admissionRoot: roots.admission,
      ...(deployment.bootstrap ? { bootstrap: deployment.bootstrap } : {}),
      ...(deployment.owner
        ? { owner: { ...deployment.owner, root: roots.owner } }
        : {}),
      ...(deployment.model
        ? {
            createModelPorts: () =>
              createProductionModelDomainPorts(env, {
                externalAccounting: true,
                approvalId: deployment.model!.approvalId,
                sourceRevision,
                root: roots.model,
                templates: deployment.model!.templates as ModelTemplate[],
                policy: deployment.model!.policy as FiniteBudgetPolicy,
                identity: () => productionModelDomainServices(env).identity,
                materials: () => productionModelDomainServices(env).materials,
                readSettlement: roots.settlement,
                ...(deployment.model!.outputTokens
                  ? { outputTokens: deployment.model!.outputTokens }
                  : {}),
              }),
          }
        : {}),
    });
  })();
  sources.set(env, { sourceRevision, pending });
  try {
    await pending;
  } catch (error) {
    sources.delete(env);
    throw error;
  }
}

export const productionBootstrapResources = productionResourceNames;
