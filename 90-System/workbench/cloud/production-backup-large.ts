import { sha256 as newSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  ProductionBackupError,
  productionBackupCanonicalJson,
  productionBackupDigest,
  type BackupCryptoPort,
  type BackupMutationGate,
  type BackupObjectMetadata,
  type ProtectedArtifactRecord,
  type ProtectedArtifactRepository,
} from "./production-backup";
import {
  largeOriginalKey,
  R2LargeUploadStorage,
  type LargeOriginal,
} from "./intake/large-upload-storage";

// Candidate sidecar for a protected backup. It is not a replacement for the
// database/manifest backup or its maintenance guard; the coordinator must bind
// scope to its closed epoch, resource identities and fixed backup operation.
const CHUNK_BYTES = 1024 * 1024;
const encode = (value: unknown) =>
  new TextEncoder().encode(productionBackupCanonicalJson(value));
const fail = (
  code: ConstructorParameters<typeof ProductionBackupError>[0],
): never => {
  throw new ProductionBackupError(code);
};
type Chunk = { ref: string; bytes: number; sha256: string };
type ObjectMetadata = NonNullable<BackupObjectMetadata["metadata"]>;
type Manifest = {
  format: "unnc-large-original-v1";
  scope: string;
  original: LargeOriginal;
  metadata: ObjectMetadata;
  chunks: Chunk[];
};
export type LargeOriginalBackupContext = {
  scope: string;
  ref: string;
  repository: ProtectedArtifactRepository;
  crypto: BackupCryptoPort;
  gate: BackupMutationGate;
};
type Context = LargeOriginalBackupContext;
function check(context: Context, original: LargeOriginal) {
  if (
    !context ||
    typeof context.scope !== "string" ||
    !context.scope ||
    context.scope.length > 512 ||
    typeof context.ref !== "string" ||
    !context.ref ||
    context.ref.length > 800 ||
    context.crypto?.format !== "aes-256-gcm-v1" ||
    !context.repository ||
    !context.gate ||
    !Number.isSafeInteger(original.byteLength) ||
    original.byteLength < 1 ||
    original.byteLength > 100_000_000 ||
    !/^[0-9a-f]{64}$/.test(original.serverSha256)
  )
    fail("INVALID_PORT");
}
const aad = (context: Context, original: LargeOriginal, position: number) =>
  encode({
    format: "unnc-large-original-aad-v1",
    scope: context.scope,
    ref: context.ref,
    original,
    position,
  });
function checkedMetadata(raw: ObjectMetadata): ObjectMetadata {
  if (
    !raw ||
    typeof raw !== "object" ||
    Object.keys(raw).sort().join(",") !== "custom,http" ||
    !raw.http ||
    !raw.custom ||
    typeof raw.http !== "object" ||
    typeof raw.custom !== "object" ||
    Array.isArray(raw.http) ||
    Array.isArray(raw.custom) ||
    encode(raw).length > 32 * 1024 ||
    Object.entries(raw.http).some(
      ([k, v]) =>
        ![
          "contentType",
          "contentLanguage",
          "contentDisposition",
          "contentEncoding",
          "cacheControl",
          "cacheExpiry",
        ].includes(k) || typeof v !== "string",
    ) ||
    Object.entries(raw.custom).some(([k, v]) => !k || typeof v !== "string") ||
    !raw.http.cacheControl
      ?.split(",")
      .map((s) => s.trim())
      .includes("private") ||
    !raw.http.cacheControl
      ?.split(",")
      .map((s) => s.trim())
      .includes("no-store") ||
    raw.http.cacheControl
      ?.split(",")
      .map((s) => s.trim())
      .includes("public") ||
    (raw.http.cacheExpiry !== undefined &&
      (!Number.isFinite(Date.parse(raw.http.cacheExpiry)) ||
        new Date(raw.http.cacheExpiry).toISOString() !== raw.http.cacheExpiry))
  )
    return fail("CAPTURE_INCOMPLETE");
  return structuredClone(raw);
}
async function open(
  context: Context,
  record: ProtectedArtifactRecord,
  associated: Uint8Array,
) {
  const m = record?.metadata,
    ciphertext = record?.ciphertext;
  if (
    !m ||
    m.format !== "unnc-protected-backup-v1" ||
    !(ciphertext instanceof Uint8Array) ||
    ciphertext.length !== m.ciphertextBytes ||
    ciphertext.length > CHUNK_BYTES + 64 * 1024 ||
    (await productionBackupDigest(ciphertext)) !== m.ciphertextSha256 ||
    (await productionBackupDigest(associated)) !== m.aadSha256
  )
    return fail("ARTIFACT_MISMATCH");
  const plain = await context.gate.run(() =>
    context.crypto.open(ciphertext, associated),
  );
  if (
    !(plain instanceof Uint8Array) ||
    plain.length !== m.plaintextBytes ||
    (await productionBackupDigest(plain)) !== m.plaintextSha256
  )
    return fail("ARTIFACT_MISMATCH");
  return plain;
}
async function save(
  context: Context,
  ref: string,
  bytes: Uint8Array,
  associated: Uint8Array,
) {
  let record = await context.gate.run(() =>
    context.repository.read(ref, context.gate),
  );
  if (record) {
    const previous = await open(context, record, associated);
    if (
      previous.length !== bytes.length ||
      (await productionBackupDigest(previous)) !==
        (await productionBackupDigest(bytes))
    )
      fail("ARTIFACT_MISMATCH");
    return;
  }
  const ciphertext = await context.gate.run(() =>
    context.crypto.seal(bytes, associated),
  );
  if (
    !(ciphertext instanceof Uint8Array) ||
    !ciphertext.length ||
    ciphertext.length > CHUNK_BYTES + 64 * 1024
  )
    fail("CAPTURE_LIMIT");
  const metadata = {
    format: "unnc-protected-backup-v1" as const,
    ciphertextSha256: await productionBackupDigest(ciphertext),
    ciphertextBytes: ciphertext.length,
    plaintextSha256: await productionBackupDigest(bytes),
    plaintextBytes: bytes.length,
    aadSha256: await productionBackupDigest(associated),
  };
  try {
    await context.gate.run(() =>
      context.repository.put(ref, { ciphertext, metadata }, context.gate),
    );
  } catch (error) {
    if (error instanceof ProductionBackupError) throw error;
    record = await context.gate.run(() =>
      context.repository.read(ref, context.gate),
    );
    if (!record) throw error;
  }
  record ??= await context.gate.run(() =>
    context.repository.read(ref, context.gate),
  );
  if (
    !record ||
    (await productionBackupDigest(await open(context, record, associated))) !==
      metadata.plaintextSha256
  )
    fail("ARTIFACT_MISMATCH");
}
function parseManifest(
  bytes: Uint8Array,
  context: Context,
  original: LargeOriginal,
): Manifest {
  let value: Manifest;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("ARTIFACT_MISMATCH");
  }
  const count = Math.ceil(original.byteLength / CHUNK_BYTES);
  if (
    !value ||
    value.format !== "unnc-large-original-v1" ||
    value.scope !== context.scope ||
    productionBackupCanonicalJson(value.original) !==
      productionBackupCanonicalJson(original) ||
    !Array.isArray(value.chunks) ||
    value.chunks.length !== count ||
    Object.keys(value).sort().join(",") !==
      "chunks,format,metadata,original,scope" ||
    value.chunks.some(
      (part, index) =>
        !part ||
        Object.keys(part).sort().join(",") !== "bytes,ref,sha256" ||
        part.ref !== `${context.ref}/chunk-${index}` ||
        part.bytes !==
          Math.min(CHUNK_BYTES, original.byteLength - index * CHUNK_BYTES) ||
        !/^[0-9a-f]{64}$/.test(part.sha256),
    )
  )
    return fail("ARTIFACT_MISMATCH");
  if (productionBackupCanonicalJson(value) !== new TextDecoder().decode(bytes))
    return fail("ARTIFACT_MISMATCH");
  checkedMetadata(value.metadata);
  return value;
}
async function readChunk(
  context: Context,
  original: LargeOriginal,
  part: Chunk,
  index: number,
) {
  const record = await context.gate.run(() =>
    context.repository.read(part.ref, context.gate),
  );
  if (!record) return fail("CAPTURE_INCOMPLETE");
  const bytes = await open(context, record, aad(context, original, index));
  if (
    bytes.length !== part.bytes ||
    (await productionBackupDigest(bytes)) !== part.sha256
  )
    return fail("ARTIFACT_MISMATCH");
  return bytes;
}
export async function captureLargeOriginal(
  context: Context,
  storage: R2LargeUploadStorage,
  original: LargeOriginal,
  metadata: ObjectMetadata,
): Promise<void> {
  check(context, original);
  metadata = checkedMetadata(metadata);
  const proof = await context.gate.run(() => storage.verifyOriginal(original));
  if (!proof) return fail("CAPTURE_INCOMPLETE");
  const sourceMetadata = checkedMetadata(
    await context.gate.run(() => storage.readOriginalMetadata(original, proof)),
  );
  if (
    productionBackupCanonicalJson(sourceMetadata) !==
    productionBackupCanonicalJson(metadata)
  )
    fail("CAPTURE_INCOMPLETE");
  const chunks: Chunk[] = [],
    whole = newSha256.create();
  for (
    let offset = 0, index = 0;
    offset < original.byteLength;
    offset += CHUNK_BYTES, index++
  ) {
    const bytes = await context.gate.run(() =>
      storage.readOriginalRange(
        original,
        proof,
        offset,
        Math.min(CHUNK_BYTES, original.byteLength - offset),
      ),
    );
    whole.update(bytes);
    const ref = `${context.ref}/chunk-${index}`;
    await save(context, ref, bytes, aad(context, original, index));
    chunks.push({
      ref,
      bytes: bytes.length,
      sha256: await productionBackupDigest(bytes),
    });
  }
  if (bytesToHex(whole.digest()) !== original.serverSha256)
    return fail("CAPTURE_INCOMPLETE");
  const manifest: Manifest = {
    format: "unnc-large-original-v1",
    scope: context.scope,
    original,
    metadata,
    chunks,
  };
  await save(
    context,
    `${context.ref}/manifest`,
    encode(manifest),
    aad(context, original, -1),
  );
}
export async function verifyLargeOriginalBackup(
  context: Context,
  original: LargeOriginal,
  expectedMetadata?: ObjectMetadata,
): Promise<void> {
  check(context, original);
  const record = await context.gate.run(() =>
    context.repository.read(`${context.ref}/manifest`, context.gate),
  );
  if (!record) return fail("CAPTURE_INCOMPLETE");
  const manifest = parseManifest(
      await open(context, record, aad(context, original, -1)),
      context,
      original,
    ),
    whole = newSha256.create();
  if (
    expectedMetadata &&
    productionBackupCanonicalJson(checkedMetadata(expectedMetadata)) !==
      productionBackupCanonicalJson(manifest.metadata)
  )
    return fail("ARTIFACT_MISMATCH");
  for (let index = 0; index < manifest.chunks.length; index++)
    whole.update(
      await readChunk(context, original, manifest.chunks[index], index),
    );
  if (bytesToHex(whole.digest()) !== original.serverSha256)
    fail("ARTIFACT_MISMATCH");
}

// Re-open both the protected parts and the destination. The coordinator can
// use this during proof recovery, rather than relying on the prior PUT result.
export async function verifyLargeOriginalRestored(
  context: Context,
  target: R2Bucket,
  original: LargeOriginal,
): Promise<void> {
  check(context, original);
  await verifyLargeOriginalBackup(context, original);
  const record = await context.gate.run(() =>
    context.repository.read(`${context.ref}/manifest`, context.gate),
  );
  if (!record) return fail("CAPTURE_INCOMPLETE");
  const manifest = parseManifest(
    await open(context, record, aad(context, original, -1)),
    context,
    original,
  );
  const storage = new R2LargeUploadStorage(target);
  const proof = await context.gate.run(() => storage.verifyOriginal(original));
  if (!proof) return fail("RESTORE_MISMATCH");
  const metadata = checkedMetadata(
    await context.gate.run(() => storage.readOriginalMetadata(original, proof)),
  );
  if (
    productionBackupCanonicalJson(metadata) !==
    productionBackupCanonicalJson(manifest.metadata)
  )
    fail("RESTORE_MISMATCH");
}

// Restore callers must first prove that the destination is an authorized,
// distinct resource inside the same closed maintenance scope. The conditional
// put never replaces an existing object; unknown outcomes are not retried here.
export async function restoreLargeOriginal(
  context: Context,
  target: R2Bucket,
  original: LargeOriginal,
): Promise<void> {
  check(context, original);
  await verifyLargeOriginalBackup(context, original);
  const record = await context.gate.run(() =>
    context.repository.read(`${context.ref}/manifest`, context.gate),
  );
  if (!record) return fail("CAPTURE_INCOMPLETE");
  const manifest = parseManifest(
    await open(context, record, aad(context, original, -1)),
    context,
    original,
  );
  const key = largeOriginalKey(original);
  const { cacheExpiry, ...http } = manifest.metadata.http;
  const bridge = new FixedLengthStream(original.byteLength),
    abort = new AbortController(),
    whole = newSha256.create();
  let index = 0;
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index === manifest.chunks.length) {
        if (bytesToHex(whole.digest()) !== original.serverSha256)
          return controller.error(
            new ProductionBackupError("ARTIFACT_MISMATCH"),
          );
        controller.close();
        return;
      }
      try {
        const bytes = await readChunk(
          context,
          original,
          manifest.chunks[index],
          index,
        );
        index++;
        whole.update(bytes);
        controller.enqueue(bytes);
      } catch (error) {
        controller.error(error);
      }
    },
  });
  const write = source.pipeTo(bridge.writable, { signal: abort.signal });
  void write.catch(() => {}); // The destination may reject before consuming the stream.
  try {
    const result = await context.gate.run(() =>
      target.put(key, bridge.readable, {
        onlyIf: { etagDoesNotMatch: "*" },
        sha256: original.serverSha256,
        httpMetadata: {
          ...http,
          ...(cacheExpiry ? { cacheExpiry: new Date(cacheExpiry) } : {}),
        },
        customMetadata: { ...manifest.metadata.custom },
      }),
    );
    if (!result) {
      abort.abort();
      await write.catch(() => {});
      return fail("TARGET_NOT_EMPTY");
    }
    await write;
    if (result.size !== original.byteLength) fail("RESTORE_MISMATCH");
    await verifyLargeOriginalRestored(context, target, original);
  } catch (error) {
    abort.abort();
    await write.catch(() => {});
    throw error;
  }
}
