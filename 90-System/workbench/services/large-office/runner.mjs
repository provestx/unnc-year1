// Runs only inside the private, resource-limited parser container.
import { readFile } from "node:fs/promises";
import { parseLargeOfficeForContainer } from "./office-parser.mjs";

const [, , file, kind] = process.argv;
if (typeof file !== "string" || !["docx", "pptx"].includes(kind)) process.exit(1);
try {
  const bytes = await readFile(file);
  const parsed = await parseLargeOfficeForContainer(bytes, `source.${kind}`);
  process.stdout.write(JSON.stringify(parsed));
} catch {
  process.exitCode = 1;
}
