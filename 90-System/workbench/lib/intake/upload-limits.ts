// Keep the 21 MiB multipart request limit, including at least 512 KiB of
// envelope headroom. PDFs can use the same bounded image budget throughout
// the ordinary size range, including just below the 20 MiB boundary.
export const ORDINARY_FILE_LIMIT = 20 * 1024 * 1024;
export const BOUNDARY_PDF_IMAGE_BUDGET = 512 * 1024;
// One archived OCR page is posted alone (not with the PDF). Keep it under the
// 8 MiB image / 9 MiB multipart checks on /materials/archived-ocr-page.
export const ARCHIVED_OCR_PAGE_IMAGE_BUDGET = 4 * 1024 * 1024;
// Once the original is stored, only the images travel in each request.
// Keep both the image cap and the 100 MiB processing ceiling for old files.
export function stagedImageBudget(originalBytes: number): number {
  return Math.min(8 * 1024 * 1024, 100 * 1024 * 1024 - originalBytes);
}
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
export const MAX_EXISTING_UPLOAD_BYTES = 100_000_000;

export function requiresLargeUpload(
  file: Pick<File, "name" | "size">,
): boolean {
  return (
    file.size > ORDINARY_FILE_LIMIT ||
    (/\.(?:png|jpe?g)$/i.test(file.name) && file.size > 8 * 1024 * 1024)
  );
}
