// Runs only inside the private, resource-limited image container.
import { readFile } from "node:fs/promises";
import { createLargeStaticImagePreview } from "./preview.mjs";
const [, , file, kind] = process.argv;
if (typeof file !== "string" || !["png", "jpeg"].includes(kind)) process.exit(1);
try {
  const bytes = await readFile(file), result = await createLargeStaticImagePreview(bytes, `source.${kind}`);
  process.stdout.write(JSON.stringify({ inspection: result.inspection, mediaType: result.mediaType, width: result.width,
    height: result.height, base64: Buffer.from(result.bytes).toString("base64") }));
} catch { process.exitCode = 1; }
