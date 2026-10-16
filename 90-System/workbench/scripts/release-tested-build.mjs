import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function verifyTestedBuild({
  sha,
  tree,
  evidence = "outputs/release-build/regression/build.json",
  root = process.cwd(),
}) {
  const record = JSON.parse(fs.readFileSync(evidence, "utf8"));
  if (
    record.actualCheckout !== sha ||
    record.githubSha !== sha ||
    (tree !== undefined &&
      (!/^[a-f0-9]{40}$/.test(tree) || record.gitTree !== tree)) ||
    record.packageLockSha256 !==
      digest(fs.readFileSync(path.join(root, "package-lock.json"))) ||
    !record.buildHashes ||
    !Object.keys(record.buildHashes).length
  )
    throw new Error("Tested build does not belong to the release commit");
  const actual = {};
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), {
      withFileTypes: true,
    })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile())
        actual[file] = digest(fs.readFileSync(path.join(root, file)));
      else throw new Error("Unexpected entry in tested build");
    }
  };
  walk("dist/server");
  walk("dist/client");
  const entries = (value) =>
    JSON.stringify(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
    );
  if (entries(actual) !== entries(record.buildHashes))
    throw new Error("Downloaded build differs from the CI manifest");
  return { commit: sha, files: Object.keys(actual).length };
}
