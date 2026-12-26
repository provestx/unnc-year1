// Actual built configured Worker/auth/v2/D1/R2, with known synthetic accounts/files.
// No auth/data/v2 response interception. Model HTTP is a declared local fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { officeSample, SOURCE } from "../fixtures/stage2-dataset.mjs";
import { testWorker } from "./fixture.mjs";
const version = "unnc-stage2-v1";
const quote = (text) => "'" + text.replaceAll("'", "''") + "'";
export async function startNativeFixture({
  usernames = ["native_alice", "native_bob"],
  ownerUsername,
  exams = false,
  examLive,
  questionCount = 2,
  learningDelayMs = 0,
  reviewSuggestions = false,
  gradeFault = "none",
  emptyAccounts = [],
  manualTaskLinks = false,
  emailLoginFixture = true,
} = {}) {
  assert.ok(
    ["none", "second-feedback-bounds"].includes(gradeFault),
    "Known synthetic grade fault required",
  );
  const users = Object.fromEntries(
    usernames.map((username, i) => [
      username,
      {
        id: `${i + 1}`.repeat(8) + `-1111-4111-8111-` + `${i + 1}`.repeat(12),
        password: `synthetic-${username}-only`,
        marker: `${username.toUpperCase()}_ONLY_SYNTHETIC`,
        files: [],
      },
    ]),
  );
  const worker = await testWorker({
    runtime: path.join(import.meta.dirname, "native-worker-runtime.mjs"),
    async configure({
      config,
      snapshot,
      files,
      pdf,
      publicRevision,
      seedPath,
    }) {
      config.vars.SYNTHETIC_QUESTION_COUNT = String(questionCount);
      config.vars.SYNTHETIC_LEARNING_DELAY_MS = String(learningDelayMs);
      config.vars.SYNTHETIC_REVIEW_SUGGESTIONS = String(reviewSuggestions);
      if (gradeFault !== "none") config.vars.SYNTHETIC_GRADE_FAULT = gradeFault;
      if (examLive) {
        assert.ok(exams && process.env.EXAM_LIVE === "1");
        config.vars.EXAM_LIVE = "1";
        config.vars.EXAM_LIVE_PORT = String(examLive.port);
        config.vars.EXAM_LIVE_TOKEN = examLive.token;
      }
      let seed = exams
        ? fs.readFileSync(
            path.join(import.meta.dirname, "../../cloud/exams/schema.sql"),
            "utf8",
          )
        : "";
      // Native upload quota and tutorial reads use these later schemas. Keep
      // the shared historical fixture profile unchanged for compatibility tests.
      for (const migration of [
        "0018-tutorial-completion.sql",
        "stage3-drafts/0023-archived-ocr-revisions.sql",
      ])
        seed +=
          "\n" +
          fs.readFileSync(
            path.join(import.meta.dirname, "../../cloud/migrations", migration),
            "utf8",
          ) +
          "\n";
      if (emailLoginFixture)
        seed +=
          "\nCREATE TABLE verified_account_emails (user_id TEXT PRIMARY KEY, email TEXT NOT NULL, revision TEXT NOT NULL, verified_at INTEGER NOT NULL);\n";
      if (manualTaskLinks)
        seed +=
          "\n" +
          fs.readFileSync(
            path.join(
              import.meta.dirname,
              "../../cloud/migrations/0015-task-manual-material.sql",
            ),
            "utf8",
          ) +
          "\n";
      for (const [username, user] of Object.entries(users)) {
        const salt = crypto.randomBytes(16),
          hash =
            "$scrypt$32768$8$3$" +
            salt.toString("hex") +
            "$" +
            Buffer.from(
              await scryptAsync(user.password, salt, {
                N: 32768,
                r: 8,
                p: 3,
                dkLen: 32,
                maxmem: 40 * 1024 * 1024,
              }),
            ).toString("hex");
        user.files = files.map((file) => ({
          ...file,
          path: username + "/" + file.path,
        }));
        if (emptyAccounts.includes(username)) user.files = [];
        const own = {
          ...snapshot,
          fileAssets: undefined,
          previewAssets: undefined,
          sessions: [],
          questions: [],
          tasks: [],
          feedback: [],
          cloudSync: null,
          courses: emptyAccounts.includes(username)
            ? []
            : [
                {
                  ...snapshot.courses[0],
                  name: user.marker + " course",
                  files: user.files,
                  questions: 0,
                  due: 0,
                  mastery: {},
                },
              ],
        };
        seed += `\nINSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(${quote(user.id)},${quote(username)},${quote(hash)},'user',${Date.now()},${quote(username + "@nottingham.edu.cn")});`;
        seed += `\nINSERT INTO account_profiles VALUES(${quote(user.id)},${quote(username)}); INSERT INTO account_grant_state VALUES(${quote(user.id)},'native-browser-1'); INSERT INTO user_workbench_snapshots VALUES(${quote(user.id)},${quote(JSON.stringify(own))});`;
        for (const file of user.files) {
          const bytes = file.name.endsWith(".pdf")
            ? Buffer.from(pdf)
            : Buffer.from(publicRevision + "\n" + user.marker + "\n");
          seed += `\nINSERT INTO user_files(user_id,path,content_base64,content_type) VALUES(${quote(user.id)},${quote(file.path)},${quote(bytes.toString("base64"))},${quote(file.name.endsWith(".pdf") ? "application/pdf" : "text/markdown;charset=utf-8")});`;
        }
      }
      if (ownerUsername) {
        const owner = users[ownerUsername];
        assert.ok(
          owner,
          "Synthetic owner must be one of the seeded identities",
        );
        seed += `\nINSERT INTO platform_owner(singleton,user_id,revision) VALUES(1,${quote(owner.id)},'synthetic-owner-only');`;
      }
      seed +=
        "\nINSERT INTO workbench_snapshot(id,payload) VALUES('stage2-budget:platform-ai-budget'," +
        quote(
          JSON.stringify({
            schemaVersion: "platform-ai-budget-v2",
            policyHash: "a".repeat(64),
            revision: 0,
            reservations: [],
          }),
        ) +
        ");";
      fs.appendFileSync(seedPath, "\n" + seed);
      delete config.vars.ACCOUNT_PREVIEW;
      config.vars.ACCOUNTS_ENABLED = "true";
      config.vars.STAGE2_ACCESS_ENABLED = "true";
      config.vars.GRADER_API_KEY = "SYNTHETIC_LOCAL_PROTOCOL_ONLY";
      config.r2_buckets = [
        {
          binding: "MATERIAL_ORIGINALS",
          bucket_name: "synthetic-native-originals",
        },
        { binding: "MATERIAL_CLEAN", bucket_name: "synthetic-native-clean" },
      ];
    },
  });
  async function api(context, route, body, options = {}) {
    const me = await context.request.get(worker.url + "/auth/me");
    assert.equal(
      me.status(),
      200,
      "Native API helper requires a real authenticated session",
    );
    const session = await me.json();
    return context.request.fetch(worker.url + route, {
      method: body === undefined ? "GET" : "POST",
      ...options,
      headers: {
        "X-Workbench-CSRF": session.csrfToken,
        Origin: worker.url,
        ...(options.headers ?? {}),
      },
      ...(body === undefined
        ? {}
        : {
            data: {
              ...(route.startsWith("/api/local/v2/") &&
              route !== "/api/local/v2/tasks/save"
                ? { contractVersion: version }
                : {}),
              ...body,
            },
          }),
    });
  }
  async function login(page, username = "native_alice") {
    const user = users[username];
    assert.ok(user, "Known synthetic native identity required");
    await page.goto(worker.url + "/auth/login");
    if (emailLoginFixture)
      await page
        .getByLabel("邮箱", { exact: true })
        .fill(username + "@nottingham.edu.cn");
    else await page.getByLabel("用户名", { exact: true }).fill(username);
    await page.getByLabel("密码", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    await page
      .locator(
        ".page-heading:visible, .today-workspace:visible, .retired-feature-note:visible",
      )
      .first()
      .waitFor();
    const me = await page.context().request.get(worker.url + "/auth/me");
    assert.equal(me.status(), 200);
    const session = await me.json();
    assert.equal(session.account.id, user.id);
    assert.equal(session.account.role, "user");
    const authority = await api(page.context(), "/api/local/v2/me");
    assert.equal(authority.status(), 200);
    const principal = await authority.json();
    assert.equal(principal.accountId, user.id);
    assert.equal(
      principal.role,
      username === ownerUsername ? "platform_owner" : "user",
    );
    assert.ok(principal.capabilities.includes("own:learning:write"));
    await page
      .locator("#workbench-session-validation")
      .waitFor({ state: "detached" });
    return session;
  }
  async function seedLearning(context, sample) {
    if (!sample?.reuseCourse) {
      const courseResponse = await api(context, "/api/local/v2/courses", {
        operationId: crypto.randomUUID(),
        name:
          sample?.name ??
          (exams
            ? "Economics · 合成样例"
            : "Native synthetic Economics " + crypto.randomUUID().slice(0, 8)),
        code: sample?.code ?? "ECON",
        academicYear: "2026-2027",
        term: "semester_1",
      });
      assert.equal(courseResponse.status(), 200, await courseResponse.text());
    }
    const me = await (
      await context.request.get(worker.url + "/auth/me")
    ).json();
    const filename =
      sample?.filename ??
      (exams
        ? "Opportunity cost.docx"
        : "native-learning-" + crypto.randomUUID().slice(0, 8) + ".docx");
    let bytes = sample?.bytes ?? officeSample("docx");
    if (exams && !sample) {
      const { unzipSync, zipSync, strToU8, strFromU8 } = await import("fflate");
      const { lesson } = await import("./exam-fixture.mjs");
      const parts = unzipSync(bytes);
      parts["word/document.xml"] = strToU8(
        strFromU8(parts["word/document.xml"]).replace(SOURCE, lesson),
      );
      bytes = zipSync(parts);
    }
    const uploaded = await context.request.post(
      worker.url + "/api/local/v2/intake/upload",
      {
        headers: { "X-Workbench-CSRF": me.csrfToken, Origin: worker.url },
        multipart: {
          contractVersion: version,
          operationId: crypto.randomUUID(),
          filename,
          file: {
            name: filename,
            mimeType: sample
              ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer: Buffer.from(bytes),
          },
        },
      },
    );
    assert.ok(
      [200, 201, 202].includes(uploaded.status()),
      await uploaded.text(),
    );
    let status = await uploaded.json();
    // Fresh intake uses two explicit foreground phases. Drive each once with
    // the matching revision against this fixture's local model protocol only.
    for (let phase = 0; phase < 2 && !status.draft; phase++) {
      if (
        status.state !== "staged" &&
        !(
          status.state === "awaiting_confirmation" &&
          status.modelJob?.state === "queued"
        )
      )
        break;
      const advanced = await api(context, "/api/local/v2/intake/draft", {
        operationId:
          status.modelJob?.state === "queued"
            ? status.modelJob.operationId
            : crypto.randomUUID(),
        intakeId: status.intakeId,
        expectedRevision: status.revision,
      });
      assert.equal(advanced.status(), 200, await advanced.text());
      status = await advanced.json();
    }
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !status.draft) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const response = await api(
        context,
        "/api/local/v2/intake/status?intakeId=" + status.intakeId,
      );
      assert.equal(response.status(), 200);
      status = await response.json();
      if (
        status.state === "failed" ||
        status.modelJob?.state === "failed" ||
        status.modelJob?.state === "unknown"
      )
        throw Error(
          "Synthetic native model protocol did not complete: " +
            JSON.stringify(status),
        );
    }
    assert.ok(
      status.draft?.value.recallQuestions?.length,
      "Real private-original fixture must have a validated source question: " +
        JSON.stringify(status),
    );
    const confirmationInput = {
      operationId: crypto.randomUUID(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
      draftRevision: status.draft.revision,
      classification: status.draft.value.classification,
      tasks: [],
    };
    const confirmed = await api(
      context,
      "/api/local/v2/intake/confirm",
      confirmationInput,
    );
    assert.equal(confirmed.status(), 200, await confirmed.text());
    const receipt = await confirmed.json();
    const response = await api(
      context,
      "/api/local/v2/materials/initial-questions?materialVersionId=" +
        receipt.materialVersionId,
    );
    assert.equal(response.status(), 200, await response.text());
    const initial = await response.json();
    assert.equal(initial.provenance, "private_original");
    return {
      materialVersionId: receipt.materialVersionId,
      initial,
      filename,
      receipt,
      confirmationInput,
    };
  }
  async function openLearning(page, source, { start = true } = {}) {
    await page.goto(worker.url + "/practice/recall");
    await page
      .getByRole("combobox", { name: "练习课件", exact: true })
      .selectOption(source.materialVersionId);
    const panel = page.getByRole("region", {
      name: "我的私人练习",
      exact: true,
    });
    await panel
      .getByRole("button", { name: "开始个人练习", exact: true })
      .waitFor();
    if (start) {
      await panel
        .getByRole("button", { name: "开始个人练习", exact: true })
        .click();
      const focused = page.getByRole("region", {
        name: "回忆练习作答页",
        exact: true,
      });
      await focused.getByLabel("第 1 题作答", { exact: true }).waitFor();
      return focused;
    }
    return panel;
  }
  return {
    ...worker,
    users,
    files: Object.values(users)[0].files,
    markers: Object.fromEntries(
      Object.entries(users).map(([name, user]) => [name, user.marker]),
    ),
    api,
    login,
    seedLearning,
    openLearning,
  };
}
