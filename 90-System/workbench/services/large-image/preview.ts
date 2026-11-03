import sharp from "sharp";
import { crc32 } from "node:zlib";
import { prepareLargeImageForContainer } from "../../lib/intake/parsing";
import { IntakeError } from "../../lib/intake/errors";

// Candidate for a short-lived, network-isolated and memory-limited process.
// It derives a bounded visual input; callers must retain and separately bind
// the verified original, obtain consent and enforce model quotas.
export async function createLargeStaticImagePreview(bytes: Uint8Array, filename: string) {
  // Only this Node container uses its native implementation; browser and
  // Worker parsing retain the original portable CRC validation.
  const { inspection, image } = prepareLargeImageForContainer(bytes, filename, crc32);
  sharp.cache(false);
  sharp.concurrency(1);
  const preview = await sharp(image, { limitInputPixels: 40_000_000, limitInputChannels: 4, failOn: "warning", sequentialRead: true, pages: 1 })
    .rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true });
  if (preview.data.length < 1 || preview.data.length > 2_900_000 || preview.info.width < 1 || preview.info.height < 1 ||
      preview.info.width > 1600 || preview.info.height > 1600 || preview.info.format !== "jpeg")
    throw new IntakeError("INVALID_INPUT", 413);
  return { inspection, mediaType: "image/jpeg" as const, width: preview.info.width, height: preview.info.height, bytes: new Uint8Array(preview.data) };
}
