// Real local SQLite and production identity/service/repository code. Only rows,
// MaterialPort, commit guard, budget, semantic validator and transport are synthetic.
import { after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1, aliceId, bobId } from "./stage2-intake-storage-helper.mjs";

export { aliceId, bobId };
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-service-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/learning/service.ts";',
      'export { LearningError } from "./lib/learning/domain.ts";',
      'export * from "./cloud/learning/repository.ts";',
      'export * from "./cloud/site-tasks.ts";',
      'export * from "./cloud/learning/model.ts";',
      'export {requestHash} from "./lib/intake/primitives.ts";',
      'export {gradingReport,reportOverview} from "./lib/learning/report.ts";',
      'export { resolveLearningSource } from "./cloud/learning/source.ts";',
      'export { stage2Request } from "./cloud/stage2-router.ts";',
      'export { DailyUsageError } from "./cloud/intake/daily-usage.ts";',
      'export * from "./lib/learning/validation.ts";',
      'export { validatedLearningSession } from "./lib/learning/client.ts";',
      'export * from "./cloud/access/identity.ts";',
      'export { tokenHash } from "./cloud/accounts.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "learning.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
export const code = await import(
  pathToFileURL(path.join(temp, "learning.mjs"))
);
export const materialId = "33333333-3333-4333-8333-333333333333";
export const setId = "44444444-4444-4444-8444-444444444444";
export const initialSet = {
  setId,
  materialVersionId: materialId,
  revision: "synthetic-set-v1",
  provenance: "existing_verified",
  questions: [
    {
      questionId: "SYN-Q1",
      prompt: "Explain the synthetic concept.",
      sources: [{ page: 1, excerptHash: "1".repeat(64), unit: "page" }],
    },
    {
      questionId: "SYN-Q2",
      prompt: "Apply the synthetic concept.",
      sources: [{ page: 2, excerptHash: "2".repeat(64), unit: "page" }],
    },
  ],
};
export const selection = {
  materialVersionId: materialId,
  setId,
  setRevision: initialSet.revision,
  questionIds: initialSet.questions.map((q) => q.questionId),
};
export const op = () => crypto.randomUUID();
export const mutation = (receipt) => ({
  operationId: op(),
  sessionId: receipt.sessionId,
  expectedRevision: receipt.revision,
});
export const rejects = (promise, codes, status) =>
  assert.rejects(
    promise,
    (error) =>
      (Array.isArray(codes) ? codes : [codes]).includes(error.code) &&
      (status === undefined || error.status === status),
  );
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
export const syntheticGrade = (request) => ({
  schemaVersion: "unnc-private-grade-v1",
  items: request.answers.map((answer) => ({
    answerId: answer.answerId,
    questionId: answer.questionId,
    verdict: "correct",
    errorKind: "none",
    feedback: "Synthetic feedback; no model request occurred.",
    nextPrompt: "Give a different synthetic example.",
    sources: structuredClone(
      request.source.questions.find((q) => q.questionId === answer.questionId)
        .sources,
    ),
  })),
});

const accountSchema = `
CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY,display_username TEXT NOT NULL);
CREATE TABLE account_grant_state(user_id TEXT PRIMARY KEY,revision TEXT NOT NULL);
CREATE TABLE account_capability_grants(user_id TEXT NOT NULL,capability TEXT NOT NULL,revision TEXT NOT NULL,revoked_at TEXT,PRIMARY KEY(user_id,capability));
CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),user_id TEXT UNIQUE,revision TEXT NOT NULL);
CREATE TABLE fixture_learning_sources(owner_id TEXT NOT NULL,material_version_id TEXT NOT NULL,eligible INTEGER NOT NULL,set_payload TEXT NOT NULL,PRIMARY KEY(owner_id,material_version_id));
CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
`;

export async function setup(t, options = {}) {
  const filename = path.join(temp, op() + ".sqlite");
  const sql = new DatabaseSync(filename);
  const handles = [sql];
  t.after(() => handles.forEach((handle) => handle.close()));
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0002-isolated-account-preview.sql"),
      "utf8",
    ),
  );
  sql.exec(accountSchema);
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/learning/schema-proposal.sql"),
      "utf8",
    ),
  );
  sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0014-review-preferences.sql"),
      "utf8",
    ),
  );
  const DB = sqliteD1(sql),
    now = Date.now();
  const tokenByAccount = new Map(),
    tokenContext = new WeakMap();
  for (const [id, username, digit] of [
    [aliceId, "synthetic_a", "1"],
    [bobId, "synthetic_b", "2"],
    [null, "preview", "3"],
    [null, "admin", "4"],
  ]) {
    const token = "v2." + digit.repeat(64),
      hash = await code.tokenHash(token);
    if (id) {
      sql
        .prepare(
          "INSERT INTO auth_users VALUES(?,?,'synthetic-password-hash','user',?)",
        )
        .run(id, username, now);
      sql
        .prepare("INSERT INTO fixture_learning_sources VALUES(?,?,1,?)")
        .run(id, materialId, JSON.stringify(initialSet));
    }
    sql
      .prepare("INSERT INTO auth_sessions VALUES(?,?,?,?,?,?)")
      .run(hash, id, id ? "user" : username, now, now, now + 600000);
    tokenByAccount.set(id || username, { token, hash });
  }
  let clock = new Date("2026-10-13T00:00:00.000Z");
  const identity = code.createIdentityPort({ DB, ACCOUNTS_ENABLED: "true" });
  async function resolve(id, request) {
    const { token, hash } = tokenByAccount.get(id);
    const principal = await identity.resolve(
      request ??
        new Request("https://synthetic.invalid/api/local/v2/me", {
          headers: { Cookie: "__Host-workbench=" + token },
        }),
    );
    assert.ok(
      principal,
      "synthetic session must resolve through real identity port",
    );
    tokenContext.set(principal, hash);
    return principal;
  }
  const alice = await resolve(aliceId),
    bob = await resolve(bobId);
  const preview = await resolve("preview"),
    admin = await resolve("admin");
  const materials = {
    async availability(principal, version) {
      const row = sql
        .prepare(
          "SELECT eligible FROM fixture_learning_sources WHERE owner_id=? AND material_version_id=?",
        )
        .get(principal.accountId, version);
      return {
        materialVersionId: version,
        receiptId: null,
        available: row?.eligible === 1,
        reason: row?.eligible === 1 ? "verified_upload" : "reclaimed",
        cleanState: "ready",
        availablePages: [1, 2],
        initialQuestions: "ready",
      };
    },
    async initialQuestions(principal, version) {
      const row = sql
        .prepare(
          "SELECT set_payload FROM fixture_learning_sources WHERE owner_id=? AND material_version_id=?",
        )
        .get(principal.accountId, version);
      return row ? JSON.parse(row.set_payload) : null;
    },
  };
  // This fixture guard does not establish a production integration. It asserts
  // exact synthetic session, authority revision and source payload in real SQL.
  const commitGuard = {
    async checks(principal, source) {
      const hash = tokenContext.get(principal);
      assert.ok(
        hash,
        "only server-resolved principal objects have token context",
      );
      const row = sql
        .prepare(
          "SELECT set_payload FROM fixture_learning_sources WHERE owner_id=? AND material_version_id=?",
        )
        .get(principal.accountId, materialId);
      if (source) {
        const current = await code.resolveLearningSource(
          materials,
          principal,
          source.selection,
        );
        if (current.fingerprint !== source.fingerprint)
          throw Object.assign(new Error("Synthetic learning source changed"), {
            code: "SOURCE_UNAVAILABLE",
            status: 403,
          });
      }
      return [
        {
          sql: `SELECT CASE WHEN EXISTS(
          SELECT 1 FROM auth_sessions a JOIN auth_users u ON u.id=a.user_id
          LEFT JOIN account_grant_state g ON g.user_id=u.id
          WHERE a.token_hash=? AND a.user_id=? AND a.role='user' AND u.role='user'
            AND a.expires_at>? AND a.last_seen_at>? AND a.created_at<=?
            AND 'g:' || COALESCE(g.revision,'ungranted') || '.o:' || COALESCE((SELECT revision FROM platform_owner WHERE user_id=u.id),'-')=?
            ${source ? "AND EXISTS(SELECT 1 FROM fixture_learning_sources m WHERE m.owner_id=u.id AND m.material_version_id=? AND m.eligible=1 AND m.set_payload=?)" : ""}
        ) THEN 1 ELSE json('synthetic-learning-fence-failed') END AS guarded`,
          bindings: [
            hash,
            principal.accountId,
            Date.now(),
            Date.now() - 86400000,
            Date.now(),
            principal.grantRevision,
            ...(source ? [materialId, row?.set_payload ?? ""] : []),
          ],
        },
      ];
    },
  };
  const counters = {
    sends: 0,
    reserves: 0,
    sendPermissions: 0,
    egress: 0,
    validations: 0,
    settlements: [],
    events: [],
  };
  const model = code.createLearningModel({
    mode: options.disabled ? "disabled" : "synthetic",
    stage: "acceptance",
    maxContextCharacters: 100000,
    maxOutputTokens: 1000,
    budget: {
      async reserve(request) {
        counters.reserves++;
        counters.events.push("reserve");
        assert.equal(request.resource.kind, "learning_session");
        assert.equal(request.purpose, "private_learning_grade");
        if (options.reserve) return options.reserve(request);
        return { reservationId: "synthetic-reservation-" + request.attemptId };
      },
      async authorizeSend(reservationId, request) {
        counters.sendPermissions++;
        counters.events.push("authorizeSend");
        assert.ok(reservationId);
        assert.equal(request.resource.kind, "learning_session");
        assert.equal(request.purpose, "private_learning_grade");
        if (options.authorizeSend)
          await options.authorizeSend(reservationId, request);
      },
      async settle(reservationId, outcome) {
        counters.settlements.push({ reservationId, ...outcome });
        counters.events.push("settle");
        if (options.settle) await options.settle(reservationId, outcome);
      },
    },
    egress: {
      async authorize(request) {
        counters.egress++;
        counters.events.push("egress");
        await identity.revalidate(request.actor);
        if (options.egress) await options.egress(request, counters.egress);
      },
    },
    validator: {
      async validate(value, request) {
        counters.validations++;
        return options.validate
          ? options.validate(value, request)
          : code.strictGradeValidator.validate(value, request);
      },
    },
    transport: {
      async send(request, signal) {
        counters.sends++;
        counters.events.push("send");
        return options.send
          ? options.send(request, signal)
          : {
              output: syntheticGrade(request),
              usage: { inputTokens: 10, outputTokens: 20 },
            };
      },
    },
  });
  const repository = new code.D1LearningRepository(DB);
  const dependencies = {
    identity,
    materials,
    commitGuard,
    repository,
    async reviewTasks(principal) {
      const fresh = await identity.revalidate(principal);
      const payload =
        sql
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .get("site-tasks:" + fresh.accountId)?.payload ?? null;
      return {
        payload,
        state: payload
          ? JSON.parse(payload)
          : {
              version: 1,
              ownerId: fresh.accountId,
              tasks: [],
              legacyPending: 0,
              updatedAt: null,
            },
      };
    },
    now: () => new Date(clock),
    ...(options.noModel ? {} : { model }),
  };
  const service = new code.PrivateLearningService(dependencies);
  return {
    sql,
    DB,
    filename,
    identity,
    alice,
    bob,
    preview,
    admin,
    repository,
    service,
    counters,
    dependencies,
    advance(days) {
      clock = new Date(clock.getTime() + days * 86400000);
    },
    async principal(id, request) {
      return resolve(id, request);
    },
    async revoke(id = aliceId) {
      sql
        .prepare("DELETE FROM auth_sessions WHERE token_hash=?")
        .run(tokenByAccount.get(id).hash);
    },
    source(set, ownerId = aliceId) {
      sql
        .prepare(
          "UPDATE fixture_learning_sources SET set_payload=? WHERE owner_id=?",
        )
        .run(JSON.stringify(set), ownerId);
    },
    eligible(value, ownerId = aliceId) {
      sql
        .prepare(
          "UPDATE fixture_learning_sources SET eligible=? WHERE owner_id=?",
        )
        .run(Number(value), ownerId);
    },
    reopenRepository() {
      const handle = new DatabaseSync(filename);
      handles.push(handle);
      return new code.D1LearningRepository(sqliteD1(handle));
    },
  };
}

export async function answered(
  f,
  actor = f.alice,
  questionId = "SYN-Q1",
  questionIds = [questionId],
) {
  const opened = await f.service.open(actor, {
    operationId: op(),
    source: { ...selection, questionIds },
  });
  return f.service.saveAnswer(actor, {
    ...mutation(opened),
    questionId,
    answer: "SYNTHETIC_ANSWER_ONLY",
  });
}
export async function queued(f, actor = f.alice) {
  const saved = await answered(f, actor);
  const request = mutation(saved);
  const receipt = await f.service.requestGrade(actor, request);
  return { receipt, request };
}
