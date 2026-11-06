import test from "node:test";
import assert from "node:assert/strict";
import {
  closedRangeBindingDeclarations,
  closedRangeCandidateConfiguration,
  closedUploadFlags,
} from "../scripts/release-range-browser-binding.mjs";
import { matchesQuarantinedCandidate } from "../scripts/range-closed-handoff.mjs";
import { candidateConfiguration } from "../scripts/release-candidate-config.mjs";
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
const metadata = { name: "WORKER_VERSION_METADATA", type: "version_metadata" };
const closed = {
  name: "LARGE_RANGE_UPLOADS_ENABLED",
  type: "plain_text",
  text: "false",
};
const extraClosed = closedUploadFlags
  .filter((name) => name !== closed.name)
  .map((name) => ({ name, type: "plain_text", text: "false" }));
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
  assert.deepEqual(
    declarations.find((row) => row.name === metadata.name),
    metadata,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, browser, closed, metadata, ...extraClosed]),
      { sourceSha: sha },
    ),
    true,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([
        ...base,
        browser,
        { ...closed, text: "true" },
        metadata,
        ...extraClosed,
      ]),
      { sourceSha: sha },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([
        ...base,
        { ...browser, type: "service" },
        closed,
        metadata,
        ...extraClosed,
      ]),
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
        metadata,
        ...extraClosed,
      ]),
      { sourceSha: sha },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      version([...base, browser, closed, metadata, ...extraClosed]),
      { sourceSha: "b".repeat(40) },
    ),
    false,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(base),
      {
        ...version([...base, browser, closed, metadata, ...extraClosed]),
        annotations: {},
      },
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

test("existing exact browser is inherited and upload switches are explicit", () => {
  const existing = [...base, browser, closed, metadata];
  const declarations = closedRangeBindingDeclarations(existing);
  assert.deepEqual(
    declarations.find((row) => row.name === browser.name),
    { name: browser.name, type: "inherit" },
  );
  assert.deepEqual(
    declarations.find((row) => row.name === closed.name),
    closed,
  );
  assert.equal(
    closedRangeCandidateConfiguration(
      version(existing),
      version([...structuredClone(existing), ...extraClosed]),
      { sourceSha: sha },
    ),
    true,
  );
});
test("all upload flags are explicitly closed even if missing from the active version", () => {
  const declarations = closedRangeBindingDeclarations([
    ...base,
    browser,
    closed,
    metadata,
  ]);
  for (const name of closedUploadFlags)
    assert.deepEqual(
      declarations.filter((row) => row.name === name),
      [{ name, type: "plain_text", text: "false" }],
    );
  const bad = [
    ...base,
    browser,
    closed,
    metadata,
    ...extraClosed.map((row) =>
      row.name === "LARGE_UPLOADS_ENABLED" ? { ...row, text: "true" } : row,
    ),
  ];
  assert.equal(
    closedRangeCandidateConfiguration(
      version([...base, browser, closed, metadata]),
      version(bad),
      { sourceSha: sha },
    ),
    false,
  );
});
test("quarantine reconciliation accepts only the observed flag difference", () => {
  const active = version([...base, browser, closed, metadata]);
  const badFlags = closedUploadFlags.map((name) => ({
    name,
    type: "plain_text",
    text: "true",
  }));
  const candidate = version([...base, browser, metadata, ...badFlags]);
  assert.equal(matchesQuarantinedCandidate(active, candidate, sha), true);
  const changedDatabase = version(
    candidate.resources.bindings.map((row) =>
      row.name === "DB" ? { ...row, id: "different" } : row,
    ),
  );
  assert.equal(
    matchesQuarantinedCandidate(active, changedDatabase, sha),
    false,
  );
  const differentFlags = version(
    candidate.resources.bindings.map((row) =>
      row.name === closed.name ? { ...row, text: "false" } : row,
    ),
  );
  assert.equal(matchesQuarantinedCandidate(active, differentFlags, sha), false);
});
test("closed candidate rejects changed or unreadable inherited text without disclosing values", () => {
  const active = version([
    ...base,
    browser,
    closed,
    metadata,
    { name: "MODEL_PROVIDER", type: "plain_text", text: "example-provider" },
    { name: "API_KEY", type: "secret_text" },
  ]);
  const candidateBindings = [
    ...structuredClone(active.resources.bindings),
    ...extraClosed,
  ];
  const candidate = version(candidateBindings);
  assert.equal(
    closedRangeCandidateConfiguration(active, candidate, { sourceSha: sha }),
    true,
  );
  const result = candidateConfiguration(active, active);
  assert.equal(result.inheritedPlainTextPreserved, true);
  assert.doesNotMatch(JSON.stringify(result), /example-provider/);
  const provider = candidateBindings.find(
    (row) => row.name === "MODEL_PROVIDER",
  );
  provider.text = "different-provider";
  assert.equal(
    closedRangeCandidateConfiguration(active, candidate, { sourceSha: sha }),
    false,
  );
  delete provider.text;
  assert.equal(
    closedRangeCandidateConfiguration(active, candidate, { sourceSha: sha }),
    false,
  );
});
