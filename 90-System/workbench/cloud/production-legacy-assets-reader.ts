import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson,
  productionBackupDigest,
  type BackupResourceIdentity,
} from "./production-backup";
import type { LegacyAssetBytesPort } from "./production-backup-projection";

// Server construction only. Neither this port nor its archive grants admission
// or proves upload completeness / Fetcher version ownership independently.
export type LegacyAssetsReaderLimits = {
  maxArchiveBytes: number;
  maxObjects: number;
  maxObjectBytes: number;
  maxTotalBytes: number;
  timeoutMs: number;
  maxOperationMs: number;
};
export type LegacyAssetsReaderOptions = {
  identity: BackupResourceIdentity;
  versionId: string;
  // Empty means the entire upload. A nonempty prefix must end in '/'.
  namespacePrefix: string;
  versionedAssets: {
    fetcher: { fetch(request: Request): Promise<Response> };
    version(): Promise<string>;
  };
  inventory: {
    readArchive(ref: string, signal: AbortSignal): Promise<Uint8Array | null>;
  };
  archiveRef: string;
  // Obtained independently of readArchive and of the archive JSON itself.
  expectedArchiveSha256: string;
  limits: LegacyAssetsReaderLimits;
};
export type LegacyAssetsSha256Inventory = {
  format: "unnc-upload-inventory-sha256-v1";
  sourceResourceId: string;
  versionId: string;
  namespacePrefix: string;
  entries: readonly { key: string; bytes: number; sha256: string }[];
};

const ORIGIN = "https://legacy-assets.invalid";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const symbol = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/);
const limitsSchema = z
  .object({
    maxArchiveBytes: z
      .number()
      .int()
      .min(1)
      .max(16 * 1024 * 1024),
    maxObjects: z.number().int().min(0).max(10000),
    maxObjectBytes: z
      .number()
      .int()
      .min(1)
      .max(64 * 1024 * 1024),
    maxTotalBytes: z
      .number()
      .int()
      .min(1)
      .max(256 * 1024 * 1024),
    timeoutMs: z.number().int().min(1).max(30000),
    maxOperationMs: z.number().int().min(1).max(60000),
  })
  .strict();
const inventorySchema = z
  .object({
    format: z.literal("unnc-upload-inventory-sha256-v1"),
    sourceResourceId: symbol,
    versionId: z.string().uuid(),
    namespacePrefix: z.string().max(1024),
    entries: z.array(
      z
        .object({
          key: z.string().min(1).max(1024),
          bytes: z.number().int().nonnegative().safe(),
          sha256: sha,
        })
        .strict(),
    ),
  })
  .strict();
function fail(code: ProductionBackupError["code"]): never {
  throw new ProductionBackupError(code);
}
function validKey(key: unknown): key is string {
  if (
    typeof key !== "string" ||
    !key ||
    key.length > 1024 ||
    /[%?#\\\u0000-\u0020\u007f]/.test(key) ||
    key.startsWith("/")
  )
    return false;
  try {
    return (
      key.split("/").every((part) => part && part !== "." && part !== "..") &&
      encodeURIComponent(key).length > 0
    );
  } catch {
    return false;
  }
}
const validPrefix = (prefix: unknown): prefix is string =>
  prefix === "" ||
  (typeof prefix === "string" &&
    prefix.endsWith("/") &&
    validKey(prefix.slice(0, -1)));
function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

export function createProductionLegacyAssetsReader(
  options: LegacyAssetsReaderOptions,
): LegacyAssetBytesPort {
  const parsedLimits = limitsSchema.safeParse(options?.limits);
  if (
    !parsedLimits.success ||
    !z.string().uuid().safeParse(options?.versionId).success ||
    !sha.safeParse(options?.expectedArchiveSha256).success ||
    !symbol.safeParse(options?.archiveRef).success ||
    !symbol.safeParse(options?.identity?.resourceId).success ||
    !validPrefix(options?.namespacePrefix) ||
    !isObject(options?.versionedAssets?.fetcher) ||
    options.identity.handle !== options.versionedAssets.fetcher ||
    typeof options.versionedAssets.fetcher.fetch !== "function" ||
    typeof options.versionedAssets.version !== "function" ||
    typeof options?.inventory?.readArchive !== "function" ||
    (options.namespacePrefix === ""
      ? options.identity.namespace !== undefined
      : options.identity.namespace?.prefix !== options.namespacePrefix ||
        !symbol.safeParse(options.identity.namespace?.evidenceRef).success)
  )
    return fail("INVALID_PORT");

  const limits = Object.freeze({ ...parsedLimits.data });
  const versionId = options.versionId;
  const prefix = options.namespacePrefix;
  const archiveRef = options.archiveRef;
  const archiveHash = options.expectedArchiveSha256;
  const identity = Object.freeze({
    resourceId: options.identity.resourceId,
    handle: options.identity.handle,
    ...(options.identity.namespace
      ? { namespace: Object.freeze({ ...options.identity.namespace }) }
      : {}),
  });
  const fetchAsset = options.versionedAssets.fetcher.fetch.bind(
    options.versionedAssets.fetcher,
  );
  const readVersion = options.versionedAssets.version.bind(
    options.versionedAssets,
  );
  const readArchive = options.inventory.readArchive.bind(options.inventory);

  async function operation<T>(
    work: (
      io: <V>(fn: (signal: AbortSignal) => Promise<V>) => Promise<V>,
    ) => Promise<T>,
  ): Promise<T> {
    const deadline = Date.now() + limits.maxOperationMs;
    const io = async <V>(
      fn: (signal: AbortSignal) => Promise<V>,
    ): Promise<V> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return fail("CAPTURE_LIMIT");
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.resolve().then(() => fn(abort.signal)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => {
                abort.abort();
                reject(new ProductionBackupError("CAPTURE_LIMIT"));
              },
              Math.min(limits.timeoutMs, remaining),
            );
          }),
        ]);
      } catch (error) {
        if (error instanceof ProductionBackupError) throw error;
        return fail("PORT_FAILURE");
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    return work(io);
  }
  type Io = Parameters<Parameters<typeof operation>[0]>[0];
  async function checkVersion(io: Io) {
    if ((await io(() => readVersion())) !== versionId)
      fail("CAPTURE_INCOMPLETE");
  }
  async function archive(io: Io) {
    await checkVersion(io);
    const supplied = await io((signal) => readArchive(archiveRef, signal));
    if (!(supplied instanceof Uint8Array)) return fail("ARTIFACT_MISMATCH");
    if (supplied.byteLength > limits.maxArchiveBytes)
      return fail("CAPTURE_LIMIT");
    const bytes = supplied.slice();
    if ((await productionBackupDigest(bytes)) !== archiveHash)
      return fail("ARTIFACT_MISMATCH");
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      return fail("ARTIFACT_MISMATCH");
    }
    const result = inventorySchema.safeParse(value);
    if (
      !result.success ||
      result.data.versionId !== versionId ||
      result.data.sourceResourceId !== identity.resourceId ||
      result.data.namespacePrefix !== prefix ||
      // Canonical bytes reject duplicate JSON keys and ambiguous conversions.
      new TextDecoder().decode(bytes) !==
        productionBackupCanonicalJson(result.data)
    )
      return fail("ARTIFACT_MISMATCH");
    if (result.data.entries.length > limits.maxObjects)
      return fail("CAPTURE_LIMIT");
    const keys = new Set<string>();
    let total = 0;
    for (const entry of result.data.entries) {
      if (
        !validKey(entry.key) ||
        !entry.key.startsWith(prefix) ||
        keys.has(entry.key)
      )
        return fail("ARTIFACT_MISMATCH");
      keys.add(entry.key);
      total += entry.bytes;
      if (entry.bytes > limits.maxObjectBytes || total > limits.maxTotalBytes)
        return fail("CAPTURE_LIMIT");
    }
    await checkVersion(io);
    return result.data.entries;
  }
  async function readEntry(
    io: Io,
    entry: { key: string; bytes: number; sha256: string },
  ) {
    await checkVersion(io);
    const url = `${ORIGIN}/${entry.key.split("/").map(encodeURIComponent).join("/")}`;
    const bytes = await io(async (signal) => {
      const response = await fetchAsset(
        new Request(url, {
          method: "GET",
          redirect: "error",
          headers: { "Accept-Encoding": "identity" },
          signal,
        }),
      );
      if (signal.aborted) {
        if (response instanceof Response)
          void response.body?.cancel().catch(() => {});
        return fail("CAPTURE_LIMIT");
      }
      if (
        !(response instanceof Response) ||
        response.status !== 200 ||
        response.redirected ||
        (response.url !== "" && response.url !== url) ||
        response.headers.has("Location") ||
        (response.headers.has("Content-Encoding") &&
          response.headers.get("Content-Encoding") !== "identity")
      ) {
        if (response instanceof Response)
          void response.body?.cancel().catch(() => {});
        return fail("CAPTURE_INCOMPLETE");
      }
      const length = response.headers.get("Content-Length");
      if (
        length !== null &&
        (!/^(0|[1-9][0-9]*)$/.test(length) || Number(length) !== entry.bytes)
      ) {
        void response.body?.cancel().catch(() => {});
        return fail("CAPTURE_INCOMPLETE");
      }
      if (!response.body) {
        if (entry.bytes !== 0) return fail("CAPTURE_INCOMPLETE");
        return new Uint8Array();
      }
      const reader = response.body.getReader();
      const cancel = () => {
        void reader.cancel().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      const output = new Uint8Array(entry.bytes);
      let offset = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (signal.aborted) return fail("CAPTURE_LIMIT");
          if (done) break;
          if (
            !(value instanceof Uint8Array) ||
            offset + value.byteLength > entry.bytes
          )
            return fail("CAPTURE_INCOMPLETE");
          output.set(value, offset);
          offset += value.byteLength;
        }
        if (offset !== entry.bytes) return fail("CAPTURE_INCOMPLETE");
        return output;
      } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
      }
    });
    if ((await productionBackupDigest(bytes)) !== entry.sha256)
      return fail("CAPTURE_INCOMPLETE");
    await checkVersion(io);
    return bytes;
  }

  return Object.freeze({
    identity,
    version: () =>
      operation(async (io) => {
        await archive(io);
        return versionId;
      }),
    list: () =>
      operation(async (io) => {
        const entries = await archive(io);
        const verified = [];
        for (const entry of entries) {
          const bytes = await readEntry(io, entry);
          verified.push(
            Object.freeze({
              key: entry.key,
              bytes: bytes.byteLength,
              sha256: await productionBackupDigest(bytes),
            }),
          );
        }
        await archive(io);
        return Object.freeze(verified);
      }),
    read: (key: string) =>
      operation(async (io) => {
        if (!validKey(key) || !key.startsWith(prefix))
          return fail("INVALID_PORT");
        const entries = await archive(io);
        const entry = entries.find((value) => value.key === key);
        const bytes = entry ? await readEntry(io, entry) : null;
        await archive(io);
        return bytes;
      }),
  });
}
