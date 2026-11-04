// Build only from reviewed source files and locked local dependencies. Never
// copy an application's uploads, environment, credentials, or workspace into
// a container image. This context is not automatically deployed.
import { mkdtemp, copyFile, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
export async function prepareLargeOfficeContext() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "unnc-office-image-"));
  try {
    for (const name of ["Dockerfile", "server.mjs", "runner.mjs"])
      await copyFile(
        path.join(app, "services/large-office", name),
        path.join(directory, name),
      );
    const { build } = createRequire(require.resolve("wrangler/package.json"))(
      "esbuild",
    );
    const built = await build({
      entryPoints: [path.join(app, "lib/intake/parsing.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
    });
    if (built.outputFiles.length !== 1) throw Error("unexpected parser output");
    const bytes = built.outputFiles[0].contents,
      parserSha256 = createHash("sha256").update(bytes).digest("hex");
    await writeFile(path.join(directory, "office-parser.mjs"), bytes, {
      flag: "wx",
      mode: 0o600,
    });
    return { directory, parserSha256 };
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch {
      /* Preserve the build error. */
    }
    throw error;
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.stdout.write(
    `${JSON.stringify(await prepareLargeOfficeContext())}\n`,
  );
