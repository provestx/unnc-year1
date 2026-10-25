import { z } from "zod";
export const personalMigrationSqlHash =
  "7e75a1d5f537162ea3b59883b54f06979e4597025cfdb72f44b708937f0b18bb";
export const personalMigrationStatementHashes = Object.freeze([
  "742fd31f454e9db2d3542942571e16b9c2a258b656612158776281f1abd03a3c",
  "00701192721ece4f1ba1ed4cfef33348c9f13b0aa3d293cedb8e12962315e827",
  "eaa3c556df669ad517119bfd07de80ba1291da2860832ea2dbd6ac16eee04edb",
  "26348078f5c4de88822a158fbe0e6eab8a18b1f0aed1c0f1c6cfada6a7ad5604",
  "885d872c1533985e38d503defa0383c6d2a8f42d4f23221485d519f0d1dd91e0",
  "211f81bd034404cd7cd41aca1a243664a69ec784c9710cab3c1b1111020af178",
  "a041fa98d0a4f42581c305042ddfdd80c75a1a187356a0ebd713de5b8f5c7dd5",
  "154504bc00f57efbd4bef4d48b2b855c467f83ec770c05fcedeee8b1dbe8f8a5",
  "2e61c4fcfdfd016e47eaee5dfe4903be031e9a55ef8bdde062222eee47d908af",
  "2872e39cac0873fa4663f8ef6b92e048449ad0eee51ff14289154fd4c4272734",
  "cca33a6522d5e3cb109482772e9cd38786224bd90f243397754d78c772ccf1ee",
]);
export const personalMigrationRootSchema = z
  .object({
    schemaVersion: z.literal("unnc-reviewed-personal-migration-v1"),
    approvalId: z.string(),
    resourceId: z.string(),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    assemblyApprovalId: z.string(),
    approvedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    migration: z
      .object({
        id: z.literal("0013"),
        sha256: z.string(),
        statementHashes: z.array(z.string()).length(11),
      })
      .strict(),
    beforeCatalogHash: z.string(),
    afterCatalogHash: z.string(),
    beforeDataHash: z.string(),
    predecessor: z
      .object({
        approvalId: z.string(),
        approvalHash: z.string(),
        terminalDigest: z.string(),
      })
      .strict(),
    closedEpoch: z
      .object({
        state: z.literal("closed"),
        revision: z.string().uuid(),
        manifestHash: z.string(),
        deploymentRevision: z.string(),
        resourceId: z.string(),
      })
      .strict(),
    closeOperationId: z.string().uuid(),
    lease: z
      .object({
        owner: z.string(),
        expiresAt: z.number().int(),
        runId: z.string().regex(/^[0-9]+-[0-9]+$/),
      })
      .strict(),
    protection: z
      .object({
        artifactRef: z.string().min(1).max(1024),
        artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
        restoreEvidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
        sourceResourceId: z.string(),
        targetResourceId: z.string(),
        sourceSnapshotSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict();
