// Built Workbench + local authenticated Worker/D1/R2; synthetic model only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "native personal material rename, practice report and recoverable lifecycle compose with private read scopes",
  { timeout: 120000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "fixture_peer"],
      ownerUsername: "provest",
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const external = [],
      errors = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === f.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await f.login(page, "provest");
    const source = await f.seedLearning(context);
    const api = async (suffix, input) => {
      const response = await f.api(context, "/api/local/v2/" + suffix, input);
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const mine = () => api("materials/mine");
    const own = (await mine()).materials.find(
      (m) => m.materialVersionId === source.materialVersionId,
    );
    assert.ok(own);
    await page.goto(f.url + "/courses");
    await page.locator(".material-library-scope select").selectOption("all");
    await page
      .getByRole("button", { name: source.filename, exact: true })
      .click();
    await page
      .getByRole("button", { name: "编辑资料名称", exact: true })
      .click();
    await page
      .getByLabel("资料显示名称", { exact: true })
      .fill("COMBINED_PERSONAL_TITLE");
    await page.getByRole("button", { name: "保存名称", exact: true }).click();
    await page
      .getByRole("button", { name: "COMBINED_PERSONAL_TITLE", exact: true })
      .waitFor();
    assert.equal(
      (
        await api(
          "materials/name?materialVersionId=" + source.materialVersionId,
        )
      ).displayName,
      "COMBINED_PERSONAL_TITLE",
    );
    const peer = await browser.newContext();
    t.after(() => peer.close());
    await f.login(await peer.newPage(), "fixture_peer");
    const denied = await f.api(
      peer,
      "/api/local/v2/materials/name?materialVersionId=" +
        source.materialVersionId,
    );
    assert.equal(denied.status(), 404);
    assert.equal(
      (await f.api(peer, "/api/local/v2/materials/mine").then((r) => r.json()))
        .materials.length,
      0,
    );
    await f.openLearning(page, source, { start: false });
    const opened = await api("learning/open", {
      operationId: randomUUID(),
      mode: "recall",
      source: {
        materialVersionId: source.materialVersionId,
        setId: source.initial.setId,
        setRevision: source.initial.revision,
        questionIds: source.initial.questions.map((q) => q.questionId),
      },
    });
    const sessionId = opened.receipt.sessionId;
    const session = async () =>
      (await api("learning/session?sessionId=" + sessionId)).session;
    for (const question of source.initial.questions) {
      const current = await session();
      await api("learning/answer", {
        operationId: randomUUID(),
        sessionId,
        expectedRevision: current.revision,
        questionId: question.questionId,
        answer: "COMBINED_SAVED_ANSWER",
      });
    }
    await api("learning/grade", {
      operationId: randomUUID(),
      sessionId,
      expectedRevision: (await session()).revision,
    });
    const until = async (read) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const value = await read();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Local state failed to settle");
    };
    await until(async () => (await session()).job?.state === "complete");
    await page.goto(f.url + "/practice/reports/" + sessionId);
    await page
      .getByText("COMBINED_SAVED_ANSWER", { exact: true })
      .first()
      .waitFor();
    const reportBefore = await session();
    const lifecycle = async () =>
      (
        await api(
          "materials/lifecycle?materialVersionId=" + source.materialVersionId,
        )
      ).lifecycle;
    const current = await lifecycle();
    await api("materials/withdraw", {
      operationId: randomUUID(),
      materialVersionId: source.materialVersionId,
      expectedRevision: current.revision,
    });
    assert.equal(
      (await mine()).materials.some(
        (m) => m.materialVersionId === source.materialVersionId,
      ),
      false,
    );
    const trash = await api("materials/trash");
    assert.ok(
      trash.materials.some(
        (m) =>
          m.materialVersionId === source.materialVersionId &&
          m.displayName === "COMBINED_PERSONAL_TITLE",
      ),
    );
    await api("materials/restore", {
      operationId: randomUUID(),
      materialVersionId: source.materialVersionId,
      expectedRevision: (await lifecycle()).revision,
    });
    assert.equal(
      (await mine()).materials.find(
        (m) => m.materialVersionId === source.materialVersionId,
      ).displayName,
      "COMBINED_PERSONAL_TITLE",
    );
    assert.deepEqual((await session()).answers, reportBefore.answers);
    await page.reload();
    await page
      .getByText("COMBINED_SAVED_ANSWER", { exact: true })
      .first()
      .waitFor();
    await page
      .getByRole("navigation", { name: "报告后的下一步", exact: true })
      .waitFor();
    const evidence = process.env.MATERIAL_CACHE_EVIDENCE_DIR;
    if (evidence) {
      fs.mkdirSync(evidence, { recursive: true });
      await page.screenshot({
        path: evidence + "/mobile-report-after-restore.png",
        fullPage: true,
      });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(f.url + "/courses");
      await page.locator(".material-library-scope select").selectOption("all");
      await page
        .getByRole("button", { name: "COMBINED_PERSONAL_TITLE", exact: true })
        .waitFor();
      await page.screenshot({
        path: evidence + "/desktop-restored-library.png",
        fullPage: true,
      });
    }
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  },
);
