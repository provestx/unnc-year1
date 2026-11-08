// Keep the 21 MiB multipart request limit, including at least 512 KiB of
// envelope headroom. PDFs can use the same bounded image budget throughout
// the ordinary size range, including just below the 20 MiB boundary.
export const ORDINARY_FILE_LIMIT = 20 * 1024 * 1024;
export const BOUNDARY_PDF_IMAGE_BUDGET = 512 * 1024;
export function ordinaryCombinedLimit(
  fileSize: number,
  filename: string,
): number {
  return fileSize > 0 &&
    fileSize <= ORDINARY_FILE_LIMIT &&
    /\.pdf$/i.test(filename)
    ? ORDINARY_FILE_LIMIT + BOUNDARY_PDF_IMAGE_BUDGET
    : ORDINARY_FILE_LIMIT;
}

// New uploads use decimal 90 MB; existing records keep their prior limits.
export const MAX_NEW_UPLOAD_BYTES = 90_000_000;

export function requiresLargeUpload(
  file: Pick<File, "name" | "size">,
): boolean {
  return (
    file.size > ORDINARY_FILE_LIMIT ||
    (/\.(?:png|jpe?g)$/i.test(file.name) && file.size > 8 * 1024 * 1024)
  );
}
