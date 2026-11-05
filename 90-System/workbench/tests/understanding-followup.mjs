import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-followup-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const output = path.join(temp, "understanding.mjs");
await build({
  entryPoints: [path.join(app, "lib/learning/understanding.ts")],
  outfile: output,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { unpackUnderstandingFollowup } = await import(pathToFileURL(output));

test("follow-up display separates exact text even when it contains context markers", () => {
  const question = "为什么？😀\n上次问题摘要：这是我输入的";
  const previous = "旧问题\n上次讲解摘要（仅供上下文）：原文";
  const explanation = "讲解摘要";
  const raw = `针对上次讲解继续追问（长度${question.length}）：${question}\n上次问题摘要（长度${previous.length}）：${previous}\n上次讲解摘要（仅供上下文）：${explanation}`;
  assert.deepEqual(unpackUnderstandingFollowup(raw), {
    question,
    previousQuestion: previous,
    previousExplanation: explanation,
  });
  assert.equal(
    unpackUnderstandingFollowup(
      raw.replace(`长度${question.length}`, "长度9999"),
    ),
    null,
  );
});

test("legacy follow-up text is decoded only when its markers are unambiguous", () => {
  const old =
    "针对上次讲解继续追问：为什么？\n上次问题摘要：旧问题\n上次讲解摘要（仅供上下文）：旧讲解";
  assert.deepEqual(unpackUnderstandingFollowup(old), {
    question: "为什么？",
    previousQuestion: "旧问题",
    previousExplanation: "旧讲解",
  });
  assert.equal(unpackUnderstandingFollowup(old + "\n上次问题摘要：歧义"), null);
});
