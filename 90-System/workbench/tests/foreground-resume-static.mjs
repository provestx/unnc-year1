import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const code = /\.(?:[cm]?[jt]sx?)$/;
const allowed = new Set([
  "lib/foreground-resume.ts",
  "cloud/password-reset-pages.ts",
  "cloud/visitor-demo.ts",
  "cloud/accounts.ts",
]);
const skipDir = new Set([
  "node_modules",
  "dist",
  "docs",
  "tests",
  "outputs",
  ".next",
  ".sites-runtime",
  ".wrangler",
]);
const listener =
  /\b(?:window|document|self|globalThis)\s*\.\s*addEventListener\s*\(\s*(['"])(focus|pageshow|online|visibilitychange)\1/g;
const reload =
  /\blocation\.reload\s*\(|\bwindow\.location\.reload\s*\(|\brouter\.refresh\s*\(/;

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (skipDir.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (code.test(entry.name)) files.push(full);
  }
  return files;
}

function offenders() {
  const found = [];
  for (const file of walk(app)) {
    const relative = path.relative(app, file).split(path.sep).join("/");
    if (relative.startsWith("public/")) continue;
    const text = fs.readFileSync(file, "utf8");
    if (!allowed.has(relative)) {
      for (const match of text.matchAll(listener)) {
        found.push({
          file: relative,
          kind: "listener",
          event: match[2],
        });
      }
    }
    if (
      relative !== "cloud/password-reset-pages.ts" &&
      relative !== "cloud/accounts.ts"
    ) {
      if (reload.test(text) && !relative.startsWith("scripts/"))
        found.push({ file: relative, kind: "reload" });
    }
  }
  return found;
}

test("the listener pattern catches window, document, self, and globalThis variants", () => {
  const samples = [
    [`window.addEventListener("visibilitychange", fn)`, "visibilitychange"],
    [`document.addEventListener('focus', fn)`, "focus"],
    [`self.addEventListener("pageshow", fn)`, "pageshow"],
    [`globalThis.addEventListener("online", fn)`, "online"],
    [
      `window . addEventListener(\n  "visibilitychange", fn)`,
      "visibilitychange",
    ],
  ];
  for (const [source, event] of samples) {
    listener.lastIndex = 0;
    const match = listener.exec(source);
    assert.equal(match?.[2], event, source);
  }
  listener.lastIndex = 0;
  assert.equal(listener.exec(`document.addEventListener("focusin", fn)`), null);
});

test("app code cannot attach visibility/focus/pageshow/online listeners outside the shared resume bus", () => {
  const found = offenders().filter((item) => item.kind === "listener");
  assert.deepEqual(
    found,
    [],
    found.map((item) => `${item.file} listens for ${item.event}`).join("\n"),
  );
});

test("client pages cannot location.reload except the password-reset bfcache fence", () => {
  const found = offenders().filter((item) => item.kind === "reload");
  assert.deepEqual(
    found,
    [],
    found.map((item) => `${item.file} reloads`).join("\n"),
  );
});
