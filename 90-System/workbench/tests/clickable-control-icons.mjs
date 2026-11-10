import assert from "node:assert/strict";
import test from "node:test";
import { scanClickableControls } from "../lib/clickable-control-icons.mjs";

test("clickable controls include a semantic icon (source scan)", () => {
  const { missing, unlabeledIconOnly, scanned, exemptions } =
    scanClickableControls();
  assert.ok(scanned.length > 20, "should scan product clickable controls");
  assert.ok(
    exemptions.every((item) => item.reason && item.file),
    "every exemption needs a file and reason",
  );
  assert.deepEqual(
    missing,
    [],
    missing
      .map((item) => `${item.file}:${item.line} <${item.tag}> ${item.label}`)
      .join("\n"),
  );
  assert.deepEqual(
    unlabeledIconOnly,
    [],
    unlabeledIconOnly
      .map((item) => `${item.file}:${item.line} <${item.tag}> icon-only without aria-label`)
      .join("\n"),
  );
});
