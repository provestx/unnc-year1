// Execute the production cache functions with synthetic paths only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const source = fs.readFileSync(
  new URL("../scripts/publish-cloud.mjs", import.meta.url),
  "utf8",
);
const start = source.indexOf("function privateAssets() {"),
  end = source.indexOf("function restorePrivate(", start);
assert.ok(start >= 0 && end > start);
const factory = new Function(
  "previous",
  "fs",
  "os",
  "path",
  source.slice(start, end) + ";return {privateAssets,backupPrivate};",
);

test("code publishing retains both original and independent preview assets with URL deduplication", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-retained-assets-")),
    original = { url: "/__private/files/original.txt" },
    preview = { url: "/__private/preview/redacted.txt" },
    snapshot = {
      fileAssets: { original },
      previewAssets: { preview, shared: original },
    },
    production = factory(
      snapshot,
      {
        ...fs,
        existsSync: (file) => fs.existsSync(path.join(temp, file)),
        copyFileSync: (from, to) => fs.copyFileSync(path.join(temp, from), to),
      },
      os,
      path,
    );
  let backup;
  try {
    for (const [asset, body] of [
      [original, "synthetic original"],
      [preview, "synthetic redacted"],
    ]) {
      const file = path.join(temp, "dist/client", asset.url);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
    assert.equal(production.privateAssets().length, 2);
    backup = production.backupPrivate(true);
    assert.equal(
      fs.readFileSync(path.join(backup, original.url), "utf8"),
      "synthetic original",
    );
    assert.equal(
      fs.readFileSync(path.join(backup, preview.url), "utf8"),
      "synthetic redacted",
    );
  } finally {
    if (backup) fs.rmSync(backup, { recursive: true, force: true });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("missing preview cache stops strict code publishing without a full-import suggestion", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-missing-preview-")),
    dirs = [],
    production = factory(
      {
        fileAssets: {},
        previewAssets: { preview: { url: "/__private/preview/missing.txt" } },
      },
      {
        ...fs,
        existsSync: () => false,
        mkdtempSync: (prefix) => {
          const dir = fs.mkdtempSync(prefix);
          dirs.push(dir);
          return dir;
        },
      },
      os,
      path,
    );
  try {
    assert.throws(
      () => production.backupPrivate(true),
      /资料缓存不完整.*不得重新导入/,
    );
    assert.match(source, /const missing = privateAssets\(\)\.filter/);
  } finally {
    dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
