import { R2LargeUploadStorage } from "./intake/large-upload-storage";

// Internal health probe: only trusted server code can supply the namespaces.
// It sends no user documents, exercises the actual cold-start /ready route,
// and remains usable while the public upload switches are disabled.
export async function probeLargeUploadContainers(env: {
  LARGE_PDF_CONTAINER?: DurableObjectNamespace;
  LARGE_OFFICE_CONTAINER?: DurableObjectNamespace;
  LARGE_IMAGE_CONTAINER?: DurableObjectNamespace;
}, signal?: AbortSignal): Promise<true> {
  const bindings = [
    [env.LARGE_PDF_CONTAINER, "large-pdf-parser-v1"],
    [env.LARGE_OFFICE_CONTAINER, "large-office-parser-v1"],
    [env.LARGE_IMAGE_CONTAINER, "large-image-parser-v1"],
  ] as const;
  for (const [namespace, name] of bindings) {
    if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function" || signal?.aborted)
      throw new Error("Large container health unavailable");
    const deadline = AbortSignal.timeout(125_000);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const response = await namespace.get(namespace.idFromName(name)).fetch(new Request("https://large-container.internal/ready", { signal: requestSignal }));
    if (response.status !== 200 || (await response.text()) !== "ready")
      throw new Error("Large container health unavailable");
  }
  return true;
}

// This capability requires the schema and private parser bindings to be
// deployed and verified with the matching release.
export function configuredLargeUpload(env: {
  LARGE_UPLOADS_ENABLED?: string;
  LARGE_OFFICE_UPLOADS_ENABLED?: string;
  LARGE_IMAGE_UPLOADS_ENABLED?: string;
  LARGE_PDF_CONTAINER?: DurableObjectNamespace;
  LARGE_OFFICE_CONTAINER?: DurableObjectNamespace;
  LARGE_IMAGE_CONTAINER?: DurableObjectNamespace;
  MATERIAL_ORIGINALS?: R2Bucket;
}) {
  if (env.LARGE_UPLOADS_ENABLED !== "true") return undefined;
  if (
    !env.MATERIAL_ORIGINALS ||
    typeof env.LARGE_PDF_CONTAINER?.get !== "function" ||
    typeof env.LARGE_PDF_CONTAINER?.idFromName !== "function"
  )
    throw new Error("Large upload bindings unavailable");
  if (env.LARGE_OFFICE_UPLOADS_ENABLED === "true" &&
      (typeof env.LARGE_OFFICE_CONTAINER?.get !== "function" || typeof env.LARGE_OFFICE_CONTAINER?.idFromName !== "function"))
    throw new Error("Large Office binding unavailable");
  if (env.LARGE_IMAGE_UPLOADS_ENABLED === "true" &&
      (typeof env.LARGE_IMAGE_CONTAINER?.get !== "function" || typeof env.LARGE_IMAGE_CONTAINER?.idFromName !== "function"))
    throw new Error("Large image binding unavailable");
  return {
    largeUploads: true as const,
    largeUploadBucket: env.MATERIAL_ORIGINALS,
    largePdfParser: {
      fetch(request: Request) {
        const namespace = env.LARGE_PDF_CONTAINER!;
        return namespace
          .get(namespace.idFromName("large-pdf-parser-v1"))
          .fetch(request);
      },
    },
    ...(env.LARGE_OFFICE_UPLOADS_ENABLED === "true" ? { largeOfficeParser: {
      fetch(request: Request) {
        const namespace = env.LARGE_OFFICE_CONTAINER!;
        return namespace.get(namespace.idFromName("large-office-parser-v1")).fetch(request);
      },
    } } : {}),
    ...(env.LARGE_IMAGE_UPLOADS_ENABLED === "true" ? { largeImageParser: {
      fetch(request: Request) {
        const namespace = env.LARGE_IMAGE_CONTAINER!;
        return namespace.get(namespace.idFromName("large-image-parser-v1")).fetch(request);
      },
    } } : {}),
    largeOriginalStorage: new R2LargeUploadStorage(env.MATERIAL_ORIGINALS),
  };
}
