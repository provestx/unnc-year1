import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export const app = path.resolve(import.meta.dirname, "..");
export const requireFromApp = createRequire(path.join(app, "package.json"));
const { build } = createRequire(
  requireFromApp.resolve("wrangler/package.json"),
)("esbuild");

export async function loadMaterialModules() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-materials-"));
  const modules = {};
  try {
    for (const [name, entry] of Object.entries({
      service: "cloud/materials/service.ts",
      cleaning: "lib/materials/cleaning.ts",
      badge: "app/materials/contributor-badge.tsx",
      primitives: "lib/intake/primitives.ts",
    })) {
      const outfile = path.join(temp, `${name}.mjs`);
      await build({
        entryPoints: [path.join(app, entry)],
        outfile,
        bundle: true,
        platform: "node",
        format: "esm",
      });
      modules[name] = await import(pathToFileURL(outfile));
    }
    return {
      ...modules,
      cleanup: () => fs.rmSync(temp, { recursive: true, force: true }),
    };
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

export const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  stranger: "22222222-2222-4222-8222-222222222222",
  material: "33333333-3333-4333-8333-333333333333",
  version: "44444444-4444-4444-8444-444444444444",
  course: "55555555-5555-4555-8555-555555555555",
  intake: "66666666-6666-4666-8666-666666666666",
  original: "77777777-7777-4777-8777-777777777777",
  receipt: "88888888-8888-4888-8888-888888888888",
  set: "99999999-9999-4999-8999-999999999999",
  otherVersion: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
export function principal(accountId = ids.owner, overrides = {}) {
  return {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: "Synthetic_User",
    role: "user",
    capabilities: [
      "own:uploads:write",
      "own:intake:confirm",
      "own:tasks:write",
    ],
    grantRevision: "synthetic-grant-1",
    ...overrides,
  };
}
export async function fixture(primitives) {
  const originalBytes = new TextEncoder().encode(
    "%PDF-1.7\nSYNTHETIC_ORIGINAL_PRIVATE_NOTES\n%%EOF",
  );
  const cleanBytes = new TextEncoder().encode(
    "%PDF-1.7\nSYNTHETIC_TRUSTED_TEXT\n%%EOF",
  );
  const serverHash = await primitives.bytesHash(originalBytes);
  const cleanHash = await primitives.bytesHash(cleanBytes);
  const excerptHash = await primitives.bytesHash(
    new TextEncoder().encode("SYNTHETIC_TRUSTED_TEXT"),
  );
  const cleanRef = `clean/${ids.version}/revision-1/1/${cleanHash}`;
  const version = {
    materialId: ids.material,
    materialVersionId: ids.version,
    courseId: ids.course,
    serverSha256: serverHash,
    canonicalSha256: null,
    byteLength: originalBytes.length,
    mediaType: "application/pdf",
    pageCount: 2,
    revision: "revision-1",
  };
  const manifest = {
    materialVersionId: ids.version,
    revision: version.revision,
    sanitizerVersion: "synthetic-verified-proof-v1",
    state: "partial",
    pages: [
      { page: 1, state: "verified", cleanRef, reason: null },
      {
        page: 2,
        state: "blocked",
        cleanRef: null,
        reason: "NO_TRUSTED_INDEPENDENT_BASE",
      },
    ],
  };
  const original = {
    original: {
      originalId: ids.original,
      ownerId: ids.owner,
      serverSha256: serverHash,
      privateStorageKey: `private/${ids.owner}/original`,
    },
    intakeId: ids.intake,
    mediaType: "application/pdf",
    revision: "original-revision-1",
  };
  const receipt = {
    receiptId: ids.receipt,
    intakeId: ids.intake,
    accountId: ids.owner,
    serverSha256: serverHash,
    byteLength: originalBytes.length,
    originalId: ids.original,
    verifiedAt: "2026-10-12T01:00:00Z",
    materialVersionId: ids.version,
    committedAt: "2026-10-12T01:01:00Z",
    revokedAt: null,
  };
  const initial = {
    setId: ids.set,
    materialVersionId: ids.version,
    revision: "questions-revision-1",
    provenance: "existing_verified",
    questions: [
      {
        questionId: "SYNTHETIC-W01-RQ01",
        prompt: "What does the synthetic trusted source state?",
        sources: [{ page: 1, excerptHash }],
      },
    ],
  };
  const stored = { version, manifest, initial, title: "Synthetic material" };
  const calls = { storageReads: [], receiptLookups: [], metadataReads: [] };
  const storageValues = new Map([
    [original.original.privateStorageKey, originalBytes],
    [cleanRef, cleanBytes],
  ]);
  const repository = {
    async courses() {
      return [
        {
          courseId: ids.course,
          academicYear: "2026-2027",
          term: "semester_1",
          name: "Synthetic Course",
          code: "SYNTHETIC",
          aliases: [],
        },
      ];
    },
    async version(id) {
      calls.metadataReads.push(["version", id]);
      return id === ids.version ? stored : null;
    },
    async original(id) {
      calls.metadataReads.push(["original", id]);
      return id === ids.original ? original : null;
    },
    async receipt(owner, id) {
      calls.receiptLookups.push([owner, id]);
      return owner === ids.owner && id === ids.version ? receipt : null;
    },
  };
  const storage = {
    async get(key) {
      calls.storageReads.push(key);
      return storageValues.get(key) ?? null;
    },
    async put() {
      throw new Error("READ_ONLY_TEST");
    },
    async remove() {
      throw new Error("READ_ONLY_TEST");
    },
  };
  const questionSetSha256 = await primitives.requestHash(initial);
  return {
    version,
    manifest,
    original,
    receipt,
    initial,
    stored,
    repository,
    storage,
    storageValues,
    calls,
    originalBytes,
    cleanBytes,
    excerptHash,
    cleanRef,
    cleanHash,
    questionSetSha256,
  };
}
