// Generates a private, disposable linux/amd64 context from a locked npm tree.
// It is not a deployment, does not copy the project workspace or user files,
// and records every copied file hash for independent release verification.
import {
  mkdtemp,
  mkdir,
  copyFile,
  cp,
  readdir,
  readFile,
  lstat,
  rm,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const packages = [
  ["sharp", "sharp", "0.35.4"],
  ["sharp/node_modules/semver", "semver", "7.8.5"],
  ["detect-libc", "detect-libc", "2.1.2"],
  ["@img/colour", "@img/colour", "1.1.0"],
  ["@img/sharp-linux-x64", "@img/sharp-linux-x64", "0.35.4"],
  ["@img/sharp-libvips-linux-x64", "@img/sharp-libvips-linux-x64", "1.3.3"],
];
export async function prepareLargeImageContext() {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw Error("linux/amd64 build environment required");
  const lock = JSON.parse(
    await readFile(path.join(app, "package-lock.json"), "utf8"),
  );
  for (const [source, , version] of packages) {
    const metadata = JSON.parse(
      await readFile(
        path.join(app, "node_modules", source, "package.json"),
        "utf8",
      ),
    );
    if (
      metadata.version !== version ||
      lock.packages?.[`node_modules/${source}`]?.version !== version
    )
      throw Error("Image package or lockfile version mismatch");
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), "unnc-image-build-"));
  try {
    for (const name of ["Dockerfile", "server.mjs", "runner.mjs"])
      await copyFile(
        path.join(app, "services/large-image", name),
        path.join(directory, name),
      );
    const { build } = createRequire(require.resolve("wrangler/package.json"))(
      "esbuild",
    );
    const built = await build({
      entryPoints: [path.join(app, "services/large-image/preview.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      external: ["sharp"],
      write: false,
    });
    if (built.outputFiles.length !== 1)
      throw Error("Unexpected image parser bundle");
    await writeFile(
      path.join(directory, "preview.mjs"),
      built.outputFiles[0].contents,
      { flag: "wx", mode: 0o600 },
    );
    for (const [source, target] of packages) {
      const from = path.join(app, "node_modules", source),
        to = path.join(directory, "node_modules", target);
      await mkdir(path.dirname(to), { recursive: true });
      await cp(from, to, {
        recursive: true,
        dereference: false,
        filter: (entry) =>
          source !== "sharp" ||
          (entry !== path.join(from, "node_modules") &&
            !entry.startsWith(path.join(from, "node_modules") + path.sep)),
      });
    }
    const files = [];
    async function walk(dir, relative = "") {
      for (const name of (await readdir(dir)).sort()) {
        const item = path.join(dir, name),
          key = relative ? `${relative}/${name}` : name,
          info = await lstat(item);
        if (info.isDirectory()) await walk(item, key);
        else if (info.isFile())
          files.push({
            path: key,
            sha256: createHash("sha256")
              .update(await readFile(item))
              .digest("hex"),
          });
        else throw Error("Unexpected image build context entry");
      }
    }
    await walk(directory);
    const treeSha256 = createHash("sha256")
      .update(JSON.stringify(files))
      .digest("hex");
    return { directory, treeSha256, fileCount: files.length };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.stdout.write(`${JSON.stringify(await prepareLargeImageContext())}\n`);
