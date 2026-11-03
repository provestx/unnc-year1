import { R2LargeUploadStorage } from "./intake/large-upload-storage";

// This capability remains disabled until its migration, private parser binding,
// and protected backup/restore have been deployed and verified together.
export function configuredLargeUpload(env: {
  LARGE_UPLOADS_ENABLED?: string;
  LARGE_PDF_PARSER?: { fetch(request: Request): Promise<Response> };
  MATERIAL_ORIGINALS?: R2Bucket;
}) {
  if (env.LARGE_UPLOADS_ENABLED !== "true") return undefined;
  if (
    !env.MATERIAL_ORIGINALS ||
    typeof env.LARGE_PDF_PARSER?.fetch !== "function"
  )
    throw new Error("Large upload bindings unavailable");
  return {
    largeUploads: true as const,
    largeUploadBucket: env.MATERIAL_ORIGINALS,
    largePdfParser: env.LARGE_PDF_PARSER,
    largeOriginalStorage: new R2LargeUploadStorage(env.MATERIAL_ORIGINALS),
  };
}
