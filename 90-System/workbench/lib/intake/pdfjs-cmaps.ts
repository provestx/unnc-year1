import { IntakeError } from "./errors";
import { pathToFileURL } from "node:url";

const cmapName = /^[A-Za-z0-9._-]+$/;

// Node tests read the package files. The Worker build aliases this module to
// packed cmap bytes so production never fetches an origin or uses system fonts.
export async function readPackedCMap(name: string): Promise<Uint8Array> {
  if (!cmapName.test(name))
    throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
  const { createRequire } = await import("node:module");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const bases = [import.meta.url];
  try {
    bases.push(pathToFileURL(path.join(process.cwd(), "package.json")).href);
  } catch {
    /* Worker builds never reach this file. */
  }
  let file = "";
  for (const base of bases) {
    try {
      const require = createRequire(base);
      file = path.join(
        path.dirname(require.resolve("pdfjs-dist/cmaps/LICENSE")),
        `${name}.bcmap`,
      );
      if (fs.existsSync(file)) break;
    } catch {
      file = "";
    }
  }
  if (!file || !fs.existsSync(file))
    throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
  return new Uint8Array(fs.readFileSync(file));
}
