import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-view-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.resolve("lib/learning/monitor-view.ts")],
  outfile: path.join(temp, "view.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { monitorReadMessage, projectMonitorMaterial } = await import(
  pathToFileURL(path.join(temp, "view.mjs"))
);
const point = {
  questionId: "Q1",
  prompt: "Synthetic question",
  state: "untested",
  pending: false,
  sessionId: null,
  answerId: null,
  feedback: null,
  sources: [],
};
const row = (overrides = {}) => ({
  questionId: "Q1",
  sessionId: "session",
  answerId: "old",
  savedAt: "2026-10-27T12:00:00Z",
  state: "graded",
  verdict: "incorrect",
  missingPoints: ["Synthetic missing point"],
  feedback: "Synthetic feedback",
  ...overrides,
});
const material = (overrides = {}) => ({
  available: true,
  points: [point],
  evidence: [],
  evidenceLimited: false,
  ...overrides,
});

test("latest corrected attempt replaces old weakness, retaining exact report targets", () => {
  const result = projectMonitorMaterial(
    material({
      evidence: [
        row(),
        row({
          answerId: "new",
          savedAt: "2026-10-28T12:00:00Z",
          verdict: "correct",
          missingPoints: [],
        }),
      ],
    }),
  );
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].status, "feedback");
  assert.equal(result.questions[0].target.answerId, "new");
  assert.equal(result.questions[0].records[1].answerId, "old");
  assert.equal(result.counts.review, 0);
  assert.equal(result.counts.practiced, 1);
});
test("new pending answer and invalid partial feedback never inherit a prior grade", () => {
  for (const state of [
    "awaiting_grade",
    "grading",
    "failed",
    "unknown",
    "cancelled",
    "graded",
  ]) {
    const result = projectMonitorMaterial(
      material({
        evidence: [
          row(),
          row({
            answerId: "pending",
            savedAt: "2026-10-28T12:00:00Z",
            state,
            verdict: null,
            missingPoints: null,
            feedback: null,
          }),
        ],
      }),
    );
    assert.equal(result.questions[0].status, "pending", state);
    assert.equal(result.questions[0].feedback, null, state);
    assert.equal(result.counts.review, 0, state);
  }
});
test("an omitted capped detail still uses known summary and exact target", () => {
  const result = projectMonitorMaterial(
    material({
      evidenceLimited: true,
      points: [
        {
          ...point,
          state: "review",
          sessionId: "known-session",
          answerId: "known-answer",
          feedback: "Verified grade summary",
        },
      ],
    }),
  );
  assert.equal(result.questions[0].status, "review");
  assert.equal(result.questions[0].target.answerId, "known-answer");
  assert.equal(result.counts.practiced, 1);
  assert.equal(result.counts.unpracticed, 0);
});
test("a capped pending detail stays unknown without inheriting an old grade or counting an unverified answer", () => {
  const result = projectMonitorMaterial(
    material({
      points: [
        {
          ...point,
          pending: true,
          state: "review",
          sessionId: "session",
          answerId: "old",
        },
      ],
      evidence: [row()],
    }),
  );
  assert.equal(result.questions[0].status, "unknown");
  assert.equal(result.questions[0].target, null);
  assert.equal(result.counts.practiced, 0);
  assert.equal(result.questions[0].feedback, null);
  assert.equal(result.questions[0].history[0].answerId, "old");
});
test("a capped unseen answer cannot be mistaken for pending feedback", () => {
  const result = projectMonitorMaterial(
    material({
      evidenceLimited: true,
      points: [
        {
          ...point,
          state: "pending",
          pending: false,
          sessionId: "s",
          answerId: "a",
        },
      ],
    }),
  );
  assert.equal(result.questions[0].status, "unknown");
  assert.equal(result.questions[0].target, null);
  assert.equal(result.counts.pending, 0);
});
test("unpracticed, unknown, unavailable and explicit dont_know remain distinct", () => {
  assert.equal(
    projectMonitorMaterial(material()).questions[0].status,
    "unpracticed",
  );
  assert.equal(
    projectMonitorMaterial(
      material({ points: [{ ...point, state: "unknown" }] }),
    ).questions[0].status,
    "unknown",
  );
  assert.equal(
    projectMonitorMaterial(material({ available: false, evidence: [row()] }))
      .questions[0].status,
    "unknown",
  );
  const explicit = projectMonitorMaterial(
    material({
      evidence: [
        row({ kind: "dont_know", verdict: null, state: "awaiting_grade" }),
      ],
    }),
  );
  assert.equal(explicit.questions[0].status, "dont_know");
  assert.equal(explicit.counts.practiced, 0);
  assert.equal(explicit.counts.review, 1);
  assert.equal(explicit.counts.dontKnow, 1);
});
test("mixed per-question results retain valid grades beside missing feedback", () => {
  const result = projectMonitorMaterial(
    material({
      points: [
        point,
        { ...point, questionId: "Q2" },
        { ...point, questionId: "Q3" },
      ],
      evidence: [
        row(),
        row({
          questionId: "Q2",
          verdict: null,
          state: "failed",
          missingPoints: null,
        }),
      ],
    }),
  );
  assert.deepEqual(
    result.questions.map((q) => q.status),
    ["review", "pending", "unpracticed"],
  );
  assert.equal(result.counts.practiced, 2);
  assert.equal(result.counts.review, 1);
  assert.equal(result.counts.pending, 1);
});

test("monitor read failures distinguish permission from a retryable read", () => {
  assert.equal(monitorReadMessage(403, "FORBIDDEN"), "没有权限读取掌握情况。");
  assert.equal(monitorReadMessage(401, "AUTH_REQUIRED"), "没有权限读取掌握情况。");
  assert.equal(
    monitorReadMessage(403, "SOURCE_UNAVAILABLE"),
    "掌握情况读取失败，请重试。",
  );
  assert.equal(monitorReadMessage(503, "UNAVAILABLE"), "掌握情况读取失败，请重试。");
});
