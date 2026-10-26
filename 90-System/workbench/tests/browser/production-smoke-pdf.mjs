// Actual built Worker/native HTTP/D1/R2. Only model egress uses the declared
// local protocol fixture; PDF extraction and maintenance checks are production.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { testWorker } from "./fixture.mjs";
import { hashPassword } from "../../cloud/account-crypto.mjs";
import { stage2SchemaPlan } from "../../scripts/stage2-schema-plan.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { personalMaterialsSchemaPlan } from "../../scripts/personal-materials-schema-plan.mjs";
import {
  prepareSmokeSource,
  smokeSourcePdf,
} from "../../scripts/release-smoke-source.mjs";

const version = "unnc-stage2-v1";
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const smoke = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
function databaseFile(directory) {
  const files = fs.readdirSync(directory, { recursive: true });
  const sqlite = files.filter((file) => file.endsWith(".sqlite"));
  const applications = sqlite.filter((file) => {
    const db = new DatabaseSync(path.join(directory, file), { readOnly: true });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((row) => row.name);
      // Miniflare stores its alarm metadata beside the actual D1 database.
      if (tables.length === 1 && tables[0] === "_cf_ALARM") return false;
      assert.ok(
        [
          "auth_users",
          "material_intakes",
          "material_model_calls",
          "ai_daily_usage",
        ].every((table) => tables.includes(table)),
        "Every other SQLite file must have the real application schema",
      );
      return true;
    } finally {
      db.close();
    }
  });
  assert.equal(applications.length, 1, "One actual local D1 database required");
  return path.join(directory, applications[0]);
}

test(
  "built production Worker parses the exact release PDF for its trusted native smoke account during maintenance",
  { timeout: 120_000 },
  async () => {
    const worker = await testWorker({
      runtime: path.join(import.meta.dirname, "native-worker-runtime.mjs"),
      async configure({ config, snapshot, seedPath }) {
        let sql = stage2SchemaPlan()
          .map((entry) => entry.sql)
          .join("\n");
        for (const name of [
          "0009-private-learning.sql",
          "0010-owner-material-lifecycle.sql",
          "0011-release-maintenance.sql",
          "0012-ai-daily-usage.sql",
        ])
          sql += "\n" + stage3SchemaPlan(name).sql;
        // The release applies0013 before selecting this Worker. Mirror that
        // schema only in this disposable local D1; never migrate a remote DB.
        sql += "\n" + personalMaterialsSchemaPlan().sql;
        for (const [id, username] of [
          [smoke, "release_smoke"],
          [bob, "native_bob"],
        ]) {
          sql += `\nINSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(${quote(id)},${quote(username)},${quote(await hashPassword("synthetic-local-password"))},'user',${Date.now()},${quote(username + "@example.invalid")});`;
          sql += `\nINSERT INTO account_profiles VALUES(${quote(id)},${quote(username)}); INSERT INTO account_grant_state VALUES(${quote(id)},'native-pdf-regression');`;
          sql += `\nINSERT INTO user_workbench_snapshots VALUES(${quote(id)},${quote(JSON.stringify({ ...snapshot, courses: [], questions: [], tasks: [], sessions: [], feedback: [], fileAssets: {}, previewAssets: {} }))});`;
        }
        for (const [id, payload] of [
          [
            "site:maintenance",
            {
              enabled: true,
              message: "本地发布回归维护",
              estimatedRestoreAt: "稍后",
              retryAfter: 60,
            },
          ],
          [
            "site:release-smoke",
            {
              accountId: smoke,
              username: "release_smoke",
              expiresAt: new Date(Date.now() + 45 * 60_000).toISOString(),
            },
          ],
        ])
          sql += `\nINSERT INTO task_sync_state(id,payload) VALUES(${quote(id)},${quote(JSON.stringify(payload))});`;
        sql += `\nINSERT INTO workbench_snapshot(id,payload) VALUES('stage2-budget:platform-ai-budget',${quote(JSON.stringify({ schemaVersion: "platform-ai-budget-v2", policyHash: "a".repeat(64), revision: 0, reservations: [] }))});`;
        fs.appendFileSync(seedPath, "\n" + sql);
        delete config.vars.ACCOUNT_PREVIEW;
        config.vars.ACCOUNTS_ENABLED = "true";
        config.vars.STAGE2_ACCESS_ENABLED = "true";
        config.vars.GRADER_API_KEY = "SYNTHETIC_LOCAL_PROTOCOL_ONLY";
        config.r2_buckets = [
          {
            binding: "MATERIAL_ORIGINALS",
            bucket_name: "synthetic-pdf-originals",
          },
          { binding: "MATERIAL_CLEAN", bucket_name: "synthetic-pdf-clean" },
        ];
      },
    });
    const clients = [];
    const pdf = smokeSourcePdf();
    const digest = createHash("sha256").update(pdf).digest("hex");
    let latest,
      failed = true;
    try {
      async function login(username, id) {
        const cookies = new Map();
        let csrf;
        const call = async (route, body) => {
          const multipart = body instanceof FormData;
          const response = await fetch(worker.url + route, {
            method: body === undefined ? "GET" : "POST",
            redirect: "manual",
            signal: AbortSignal.timeout(30_000),
            headers: {
              Cookie: [...cookies]
                .map(([key, value]) => `${key}=${value}`)
                .join("; "),
              Origin: worker.url,
              ...(body === undefined
                ? {}
                : {
                    "X-Workbench-CSRF": csrf ?? "",
                    ...(multipart
                      ? {}
                      : {
                          "Content-Type":
                            body instanceof URLSearchParams
                              ? "application/x-www-form-urlencoded"
                              : "application/json",
                        }),
                  }),
            },
            body:
              body === undefined
                ? undefined
                : multipart
                  ? body
                  : body instanceof URLSearchParams
                    ? body.toString()
                    : JSON.stringify(body),
          });
          for (const value of response.headers.getSetCookie()) {
            const pair = value.split(";", 1)[0],
              i = pair.indexOf("=");
            cookies.set(pair.slice(0, i), pair.slice(i + 1));
          }
          return response;
        };
        const json = async (route, body) => {
          const response = await call(route, body);
          assert.equal(
            response.status,
            200,
            `Real native ${route.split("?")[0]}`,
          );
          const value = await response.json();
          if (route.startsWith("/api/local/v2/intake/status")) {
            latest = value;
            assert.notEqual(
              value.state,
              "failed",
              JSON.stringify({ state: value.state, failure: value.failure }),
            );
            if (value.receipt) {
              assert.equal(value.receipt.accountId, id);
              assert.equal(value.receipt.serverSha256, digest);
              assert.equal(value.receipt.byteLength, pdf.length);
              assert.equal(value.document.unitCount, 1);
            }
          }
          return value;
        };
        const page = await call("/auth/login");
        assert.equal(page.status, 200);
        const token = (await page.text()).match(
          /name="csrfToken" value="([^"]+)"/,
        )[1];
        assert.equal(
          (
            await call(
              "/auth/login",
              new URLSearchParams({
                csrfToken: token,
                username,
                password: "synthetic-local-password",
                returnTo: "/",
              }),
            )
          ).status,
          303,
        );
        const me = await json("/auth/me");
        assert.equal(me.account.id, id);
        assert.equal(me.account.role, "user");
        csrf = me.csrfToken;
        const principal = await json("/api/local/v2/me");
        assert.equal(principal.accountId, id);
        assert.equal(principal.role, "user");
        assert.equal(
          principal.capabilities.some((cap) =>
            /^(business|platform):/.test(cap),
          ),
          false,
        );
        const client = { call, json };
        clients.push(client);
        return client;
      }
      const ordinary = await login("native_bob", bob);
      assert.equal(
        (
          await ordinary.call("/api/local/v2/courses", {
            contractVersion: version,
            operationId: randomUUID(),
            name: "Maintenance must refuse",
            academicYear: "2026-2027",
            term: "other",
          })
        ).status,
        503,
      );
      const owner = await login("release_smoke", smoke);
      const actualBuild = await owner.json("/api/public/app-version");
      assert.match(actualBuild.commit, /^[a-f0-9]{40}$/);
      // Manual uploads now require authenticated foreground requests. The
      // legacy smoke helper only polls; this fixture must drive the same two
      // draft requests as the current client, without restoring background work.
      const prepare = () =>
        prepareSmokeSource({
          ...owner,
          accountId: smoke,
          async call(route, body) {
            const response = await owner.call(route, body);
            if (route === "/api/local/v2/intake/upload" && response.ok) {
              const uploaded = await response.clone().json();
              // An upload replay may return its original staged response;
              // read current state before admitting any new foreground work.
              const current = await owner.json(
                `/api/local/v2/intake/status?intakeId=${encodeURIComponent(uploaded.intakeId)}`,
              );
              if (current.state === "staged") {
                assert.equal(current.receipt, null);
                const parsed = await owner.json("/api/local/v2/intake/draft", {
                  contractVersion: version,
                  operationId: randomUUID(),
                  intakeId: current.intakeId,
                  expectedRevision: current.revision,
                });
                assert.equal(parsed.modelJob.state, "queued");
                await owner.json("/api/local/v2/intake/draft", {
                  contractVersion: version,
                  operationId: parsed.modelJob.operationId,
                  intakeId: parsed.intakeId,
                  expectedRevision: parsed.revision,
                });
              }
            }
            return response;
          },
        });
      const set = await prepare();
      assert.equal(latest.state, "awaiting_confirmation");
      assert.ok(latest.receipt);
      assert.equal(latest.receipt.accountId, smoke);
      assert.equal(latest.receipt.serverSha256, digest);
      assert.equal(latest.failure, null);
      assert.equal(set.provenance, "private_original");
      assert.ok(set.questions.length > 0);
      assert.match(
        set.questions[0].sourceText[0].text,
        /Opportunity cost is the value/,
      );
      // Maintenance rejects these reads before account scope resolution. The
      // existing native isolation suites verify business-level 403/404 denial.
      for (const route of [
        "/api/local/v2/intake/status?intakeId=" + latest.intakeId,
        "/api/local/v2/materials/initial-questions?materialVersionId=" +
          set.materialVersionId,
      ]) {
        const refused = await ordinary.call(route);
        assert.equal(refused.status, 503);
        const denial = await refused.json();
        assert.deepEqual(Object.keys(denial).sort(), [
          "contractVersion",
          "error",
        ]);
        assert.equal(denial.error.code, "UNAVAILABLE");
        assert.deepEqual(Object.keys(denial.error).sort(), [
          "code",
          "requestId",
          "retryable",
        ]);
        assert.equal(JSON.stringify(denial).includes("sourceText"), false);
        assert.equal(
          JSON.stringify(denial).includes("Opportunity cost"),
          false,
        );
      }
      const replay = await prepare();
      assert.deepEqual(
        replay,
        set,
        "Exact upload replay keeps the same verified question set",
      );
      assert.equal((await owner.json("/api/public/maintenance")).enabled, true);
      const db = new DatabaseSync(
        databaseFile(path.join(worker.temp, "state/v3/d1")),
        { readOnly: true },
      );
      try {
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM material_model_calls").get().n,
          1,
        );
        assert.deepEqual(
          {
            ...db
              .prepare(
                "SELECT COUNT(*) n,MIN(purpose) purpose,SUM(questions) questions FROM ai_daily_usage WHERE state!='imported'",
              )
              .get(),
          },
          { n: 1, purpose: "upload", questions: 0 },
        );
      } finally {
        db.close();
      }
      console.log(
        JSON.stringify({
          case: "built-worker-exact-smoke-pdf",
          buildCommit: actualBuild.commit,
          pdfBytes: pdf.length,
          pdfSha256: digest,
          pages: 1,
          receiptOwnerVerified: true,
          maintenance: true,
          source: set.provenance,
          modelEgress: "controlled-local-wire",
          realAi: false,
        }),
      );
      failed = false;
    } finally {
      for (const client of clients)
        await (await client.call("/auth/logout", {})).body?.cancel();
      await worker.close({ failed });
    }
  },
);
