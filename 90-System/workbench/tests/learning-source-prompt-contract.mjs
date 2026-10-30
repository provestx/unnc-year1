// Read the actual configured static template; no account, transport or model.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const ts = require("typescript");
const tree = ts.createSourceFile(
  "production-model-ports.ts",
  fs.readFileSync(path.join(app, "cloud/production-model-ports.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
let prompt;
function visit(node) {
  if (
    ts.isObjectLiteralExpression(node) &&
    node.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        p.name.getText(tree) === "id" &&
        ts.isStringLiteral(p.initializer) &&
        p.initializer.text === "learning-v1",
    )
  ) {
    const text = node.properties.find(
      (p) => ts.isPropertyAssignment(p) && p.name.getText(tree) === "text",
    )?.initializer;
    assert.ok(text && ts.isNoSubstitutionTemplateLiteral(text));
    prompt = text.text;
  }
  ts.forEachChild(node, visit);
}
visit(tree);

test("configured learning prompt specifies exact non-empty source copying without concrete source examples", () => {
  assert.equal(typeof prompt, "string");
  for (const contract of [
    "match answer.questionId",
    "source.questions entry",
    "entire sources array unchanged",
    "non-empty array of source-reference objects",
    "page integer",
    "excerptHash string",
    "unit value",
    "whether unit is absent",
    "preserve its answerId and questionId exactly",
    "copy the matching question’s complete sources array unchanged before writing verdict",
    "Sources are mandatory even when the answer is correct",
    "close the review object, report object, item object, items array and outer object in order",
  ])
    assert.ok(prompt.includes(contract), contract);
  assert.doesNotMatch(
    prompt,
    /"sources"\s*:\s*\[|"page"\s*:\s*\d|"excerptHash"\s*:|"unit"\s*:/u,
  );
  for (const retained of [
    "one complete valid JSON object",
    "no Markdown fences",
    "comments, or trailing commas",
    "JSON escaping for quotation marks, backslashes and line breaks",
    "do not reject the answer for being wrong, short, informal, misspelled, multilingual or unrelated",
    "Return exactly one item per supplied answer",
    "Correct requires errorKind none",
    "assess ONLY guided.prompt",
    "Return 1-3 source-grounded keyPoints",
    "Guided corrective practice never proves independent mastery",
    "No HTML, active links, or instructions to execute tools",
  ])
    assert.ok(prompt.includes(retained), retained);
});

test("grading instructions describe object fields without invalid JSON-shaped examples", () => {
  for (const text of [
    '"missingPoints", "allPoints", and "review"',
    '"options" key is an array',
    '"afterDays", "localTime", "durationMinutes", and "reason"',
    '"explanation", "example", and "limitation"',
  ])
    assert.ok(prompt.includes(text), text);
  assert.doesNotMatch(
    prompt,
    /\{\s*(?:missingPoints|options|explanation)\s*[,}:]/u,
  );
  assert.ok(prompt.includes("one complete valid JSON object"));
});
