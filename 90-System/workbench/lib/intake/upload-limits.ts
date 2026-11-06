// Keep the 21 MiB multipart request limit, including at least 512 KiB of
// envelope headroom. Only an exactly 20 MiB PDF may use this image budget.
export const ORDINARY_FILE_LIMIT = 20 * 1024 * 1024;
export const BOUNDARY_PDF_IMAGE_BUDGET = 512 * 1024;
export function ordinaryCombinedLimit(
  fileSize: number,
  filename: string,
): number {
  return fileSize === ORDINARY_FILE_LIMIT && /\.pdf$/i.test(filename)
    ? ORDINARY_FILE_LIMIT + BOUNDARY_PDF_IMAGE_BUDGET
    : ORDINARY_FILE_LIMIT;
}

// New uploads use decimal 90 MB; existing records keep their prior limits.
export const MAX_NEW_UPLOAD_BYTES = 90_000_000;
