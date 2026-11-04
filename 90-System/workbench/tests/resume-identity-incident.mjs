import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { incident } from "../scripts/inspect-identity-incident.mjs";
import {
  qualifyIdentityIncident,
  resumeIdentityIncident,
} from "../scripts/resume-identity-incident.mjs";

test("the exact-source qualification cannot be replaced by a later main", async () => {
  let called = false;
  await assert.rejects(
    qualifyIdentityIncident({
      env: {
        GITHUB_REPOSITORY: "provestx/unnc-year1",
        GITHUB_SHA: "a".repeat(40),
      },
      qualify: async () => {
        called = true;
      },
    }),
    /INCIDENT_SOURCE_NOT_CURRENT_MAIN/,
  );
  assert.equal(called, false);
  await assert.rejects(
    qualifyIdentityIncident({
      env: {
        GITHUB_REPOSITORY: "provestx/unnc-year1",
        GITHUB_SHA: incident.source,
      },
      qualify: async () => ({
        sha: incident.source,
        tree: "a".repeat(40),
        mainSha: incident.source,
      }),
    }),
    /QUALIFICATION_MISMATCH/,
  );
});

test("continuation keeps standard qualification, blocks uploads and refuses a changed active version", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "incident-resume-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "database.sql"), "synthetic");
  writeFileSync(
    path.join(dir, "recovery.json"),
    JSON.stringify({
      sha: incident.source,
      recovery: { bookmark: "synthetic" },
    }),
  );
  let selected = 0,
    activeId = incident.previous,
    maintenance = true;
  const args = {
    qualification: {
      sha: incident.source,
      tree: incident.tree,
      mainSha: incident.source,
    },
    backupDirectory: dir,
    query: async () => ({
      results: [{ payload: JSON.stringify({ enabled: maintenance }) }],
    }),
    assertLease: async () => {},
    active: async () => ({ id: activeId }),
    select: async () => {
      selected++;
    },
    publish: async (options) => {
      assert.equal(
        options.assertMain,
        undefined,
        "ordinary release qualification must remain in force",
      );
      assert.equal(options.resumeCandidate, incident.candidate);
      assert.equal(options.previousVersionId, incident.previous);
      assert.equal(options.reopen, false);
      await assert.rejects(options.upload(), /REUPLOAD_FORBIDDEN/);
      activeId = incident.candidate;
      await assert.rejects(
        options.select(incident.candidate, {}),
        /PREVIOUS_VERSION_CHANGED/,
      );
      activeId = incident.previous;
      maintenance = false;
      await assert.rejects(
        options.select(incident.candidate, {}),
        /MAINTENANCE_NOT_ENABLED/,
      );
      maintenance = true;
      await options.select(incident.candidate, {});
      return { status: "published-read-only-verified", maintenance: "enabled" };
    },
  };
  const result = await resumeIdentityIncident(args);
  assert.equal(selected, 1);
  assert.equal(result.candidateBytesToBuild, "not-independently-verified");
  maintenance = false;
  await assert.rejects(resumeIdentityIncident(args), /MAINTENANCE_NOT_ENABLED/);
  assert.equal(selected, 1);
});
