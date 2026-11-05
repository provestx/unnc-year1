import { R2LargeUploadStorage } from "./intake/large-upload-storage";
import type { LargeRangePdfRenderer } from "./intake/large-range-browser";
import type { LargeRangeImageRenderer } from "./intake/large-range-image-browser";
import type { createStage2Modules } from "./stage2-modules";

// Only the server assembly may supply the existing bound bucket and renderers.
export type ConfiguredRangeInfrastructure = {
  bucket: R2Bucket;
  pdfRenderer: LargeRangePdfRenderer;
  imageRenderer: LargeRangeImageRenderer;
  writerGuard?: NonNullable<
    Parameters<typeof createStage2Modules>[2]["largeUploadGuard"]
  >;
};

// This capability requires the schema and private parser bindings to be
// deployed and verified with the matching release.
export function configuredLargeUpload(
  env: {
    LARGE_UPLOADS_ENABLED?: string;
    LARGE_OFFICE_UPLOADS_ENABLED?: string;
    LARGE_IMAGE_UPLOADS_ENABLED?: string;
    LARGE_RANGE_UPLOADS_ENABLED?: string;
    LARGE_PDF_CONTAINER?: DurableObjectNamespace;
    LARGE_OFFICE_CONTAINER?: DurableObjectNamespace;
    LARGE_IMAGE_CONTAINER?: DurableObjectNamespace;
    MATERIAL_ORIGINALS?: R2Bucket;
  },
  range?: ConfiguredRangeInfrastructure,
) {
  if (env.LARGE_UPLOADS_ENABLED !== "true") return undefined;
  if (env.LARGE_RANGE_UPLOADS_ENABLED === "true") {
    if (
      !range ||
      !env.MATERIAL_ORIGINALS ||
      range.bucket !== env.MATERIAL_ORIGINALS ||
      env.LARGE_OFFICE_UPLOADS_ENABLED !== "true" ||
      env.LARGE_IMAGE_UPLOADS_ENABLED !== "true" ||
      typeof range.pdfRenderer?.render !== "function" ||
      typeof range.imageRenderer?.render !== "function" ||
      (range.writerGuard !== undefined &&
        typeof range.writerGuard.createDispatch !== "function")
    )
      throw new Error("Range upload infrastructure unavailable");
    return {
      kind: "range" as const,
      largeUploads: true as const,
      largeUploadBucket: range.bucket,
      largePdfRangeRenderer: range.pdfRenderer,
      largeOfficeRangeParser: true as const,
      largeImageRangeRenderer: range.imageRenderer,
      ...(range.writerGuard ? { largeUploadGuard: range.writerGuard } : {}),
      largeOriginalStorage: new R2LargeUploadStorage(range.bucket),
    };
  }
  if (
    !env.MATERIAL_ORIGINALS ||
    typeof env.LARGE_PDF_CONTAINER?.get !== "function" ||
    typeof env.LARGE_PDF_CONTAINER?.idFromName !== "function"
  )
    throw new Error("Large upload bindings unavailable");
  if (
    env.LARGE_OFFICE_UPLOADS_ENABLED === "true" &&
    (typeof env.LARGE_OFFICE_CONTAINER?.get !== "function" ||
      typeof env.LARGE_OFFICE_CONTAINER?.idFromName !== "function")
  )
    throw new Error("Large Office binding unavailable");
  if (
    env.LARGE_IMAGE_UPLOADS_ENABLED === "true" &&
    (typeof env.LARGE_IMAGE_CONTAINER?.get !== "function" ||
      typeof env.LARGE_IMAGE_CONTAINER?.idFromName !== "function")
  )
    throw new Error("Large image binding unavailable");
  return {
    kind: "container" as const,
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
    ...(env.LARGE_OFFICE_UPLOADS_ENABLED === "true"
      ? {
          largeOfficeParser: {
            fetch(request: Request) {
              const namespace = env.LARGE_OFFICE_CONTAINER!;
              return namespace
                .get(namespace.idFromName("large-office-parser-v1"))
                .fetch(request);
            },
          },
        }
      : {}),
    ...(env.LARGE_IMAGE_UPLOADS_ENABLED === "true"
      ? {
          largeImageParser: {
            fetch(request: Request) {
              const namespace = env.LARGE_IMAGE_CONTAINER!;
              return namespace
                .get(namespace.idFromName("large-image-parser-v1"))
                .fetch(request);
            },
          },
        }
      : {}),
    largeOriginalStorage: new R2LargeUploadStorage(env.MATERIAL_ORIGINALS),
  };
}
