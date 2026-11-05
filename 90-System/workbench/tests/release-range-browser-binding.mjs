import test from "node:test";
import assert from "node:assert/strict";
import {
  closedRangeBindingDeclarations,
  closedRangeCandidateConfiguration,
} from "../scripts/release-range-browser-binding.mjs";
const flags = [
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_ACCESS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "false" },
];
const base = [
  { name: "DB", type: "d1", id: "synthetic", database_id: "synthetic" },
  ...flags,
];
const browser = { name: "RANGE_BROWSER", type: "browser" };
const closed = {
  name: "LARGE_RANGE_UPLOADS_ENABLED",
  type: "plain_text",
  text: "false",
};
const sha = "a".repeat(40);
const version = (bindings) => ({
  annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
  resources: {
    bindings,
    script_runtime: { assets: { run_worker_first: true } },
  },
});

test("closed range proposal adds only the browser and false switch", () => {
  const declarations = closedRangeBindingDeclarations(base);
  assert.deepEqual(
    declarations.find((row) => row.name === browser.name),
    browser,
  );
  assert.deepEqual(
    declarations.find((row) => row.name === closed.name),
    closed,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, browser, closed]),
      { sourceSha: sha },
    ),
    true,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, browser, { ...closed, text: "true" }]),
      { sourceSha: sha },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, { ...browser, type: "service" }, closed]),
      { sourceSha: sha },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([
        ...base.map((row) =>
          row.name === "DB" ? { ...row, id: "other" } : row,
        ),
        browser,
        closed,
      ]),
      { sourceSha: sha },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, browser, closed]),
      { sourceSha: "b".repeat(40) },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      { ...version([...base, browser, closed]), annotations: {} },
      { sourceSha: sha },
    ),
    false,
  );
  assert.throws(
    () =>
      closedRangeBindingDeclarations([...base, { ...closed, text: "true" }]),
    /must already be closed/,
  );
  assert.throws(
    () => closedRangeBindingDeclarations([...base, browser, browser]),
    /inventory unavailable/,
  );
  assert.throws(
    () =>
      closedRangeBindingDeclarations([
        ...base,
        { ...browser, type: "service" },
      ]),
    /conflicts/,
  );
});

test("existing exact browser and closed switch are inherited", () => {
  const existing = [...base, browser, closed];
  const declarations = closedRangeBindingDeclarations(existing);
  assert.deepEqual(
    declarations.find((row) => row.name === browser.name),
    { name: browser.name, type: "inherit" },
  );
  assert.deepEqual(
    declarations.find((row) => row.name === closed.name),
    { name: closed.name, type: "inherit" },
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(existing),
      version(structuredClone(existing)),
      { sourceSha: sha },
    ),
    true,
  );
});
