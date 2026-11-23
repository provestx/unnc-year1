import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { IntakeError } from "./errors";

const cmapName = /^[A-Za-z0-9._-]+$/;

function cmapDirectory() {
  const bases = [import.meta.url];
  try {
    bases.push(pathToFileURL(join(process.cwd(), "package.json")).href);
  } catch {
    /* Worker builds never reach this file. */
  }
  for (const base of bases) {
    try {
      const dir = dirname(
        createRequire(base).resolve("pdfjs-dist/cmaps/LICENSE"),
      );
      if (existsSync(join(dir, "LICENSE"))) return dir;
    } catch {
      /* try the next module resolution base */
    }
  }
  throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
}

export const adobeCmapLicense = readFileSync(
  join(cmapDirectory(), "LICENSE"),
  "utf8",
);

if (
  !adobeCmapLicense.includes("Adobe Systems Incorporated") ||
  !adobeCmapLicense.includes("Redistributions in binary form")
)
  throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");

// Node tests read the package files. The Worker build aliases this module to
// packed cmap bytes so production never fetches an origin or uses system fonts.
export async function readPackedCMap(name: string): Promise<Uint8Array> {
  if (
    !cmapName.test(name) ||
    !adobeCmapLicense.includes("Adobe Systems Incorporated")
  )
    throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
  const file = join(cmapDirectory(), `${name}.bcmap`);
  if (!existsSync(file))
    throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
  return new Uint8Array(readFileSync(file));
}
