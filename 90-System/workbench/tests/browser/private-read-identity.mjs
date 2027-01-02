// Actual built Workbench/Worker/auth, isolated identities. No model or live data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
test(
  "Workbench rejects unbound and wrong-cookie private reads before consuming them",
  { timeout: 90000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "fixture_peer"],
      ownerUsername: "provest",
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const a = await browser.newContext({
        viewport: { width: 1280, height: 900 },
      }),
      b = await browser.newContext();
    t.after(() => a.close());
    t.after(() => b.close());
    await a.addInitScript(() => {
      Object.defineProperty(window, "BroadcastChannel", { value: undefined });
    });
    const external = [],
      errors = [],
      requests = [];
    for (const c of [a, b])
      await c.route("**/*", (r) => {
        if (new URL(r.request().url()).origin === f.url) return r.continue();
        external.push(r.request().url());
        return r.abort();
      });
    const pa = await a.newPage(),
      pb = await b.newPage();
    pa.setDefaultTimeout(10000);
    pa.on("pageerror", (e) => errors.push(e.message));
    pa.on("request", (r) =>
      requests.push({
        path: new URL(r.url()).pathname,
        method: r.method(),
        headers: Object.fromEntries(
          Object.entries(r.headers()).filter(
            ([key]) => key.startsWith("x-workbench-") && !key.includes("csrf"),
          ),
        ),
      }),
    );
    await f.login(pb, "fixture_peer");
    await f.login(pa, "provest");
    const create = async (c, name) => {
      const r = await f.api(c, "/api/local/v2/courses", {
        operationId: randomUUID(),
        name,
        code: "CACHE",
        academicYear: "2026-2027",
        term: "semester_1",
      });
      assert.equal(r.status(), 200, await r.text());
      return r.json();
    };
    await create(a, "A_PRIVATE_COURSE");
    await create(b, "B_PRIVATE_COURSE");
    await pa.goto(f.url + "/courses");
    await pa
      .getByRole("button", { name: /A_PRIVATE_COURSE/ })
      .waitFor()
      .catch(async () => {
        await pa
          .getByText("A_PRIVATE_COURSE", { exact: true })
          .first()
          .waitFor();
      });
    const owner = f.users.provest.id;
    const valid = await pa.evaluate(async () => {
      const r = await fetch(
        new Request("/api/local/v2/courses", {
          headers: { "X-Workbench-Test": "preserved" },
        }),
      );
      return {
        owner: r.headers.get("X-Workbench-Read-Owner"),
        grant: r.headers.get("X-Workbench-Read-Grant"),
        body: await r.json(),
      };
    });
    assert.equal(valid.owner, owner);
    assert.ok(valid.grant);
    assert.equal(
      valid.body.courses.some((c) => c.name === "B_PRIVATE_COURSE"),
      false,
    );
    const blocked = await browser.newContext();
    t.after(() => blocked.close());
    await blocked.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Disabled", "SecurityError");
        },
      });
    });
    await blocked.route("**/*", (route) =>
      new URL(route.request().url()).origin === f.url
        ? route.continue()
        : route.abort(),
    );
    const blockedPage = await blocked.newPage();
    await f.login(blockedPage, "provest");
    await blockedPage.goto(f.url + "/courses");
    await blockedPage
      .getByText("A_PRIVATE_COURSE", { exact: true })
      .first()
      .waitFor();
    await blocked.close();

    // Actual Workbench registered catalog GET + actual committed POST whose
    // response is lost. Settlement must reconcile with GET, never repeat POST.
    let releaseCatalog,
      held = false,
      lost = false;
    const courseRoute = "**/api/local/v2/courses";
    await pa.route(courseRoute, async (route) => {
      if (route.request().method() === "GET" && !held) {
        held = true;
        const response = await route.fetch();
        return new Promise((resolve) => {
          releaseCatalog = () => route.fulfill({ response }).then(resolve);
        });
      }
      if (route.request().method() === "POST" && !lost) {
        lost = true;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        return route.abort("failed");
      }
      return route.continue();
    });
    await pa.goto(f.url + "/courses");
    const holdDeadline = Date.now() + 10000;
    while (!releaseCatalog && Date.now() < holdDeadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(releaseCatalog);
    const me = await (await a.request.get(f.url + "/auth/me")).json();
    const beforeWrite = requests.filter((r) => r.method === "POST").length;
    const outcome = await pa.evaluate(
      async ({ csrf, operationId }) => {
        try {
          await fetch("/api/local/v2/courses", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Workbench-CSRF": csrf,
            },
            body: JSON.stringify({
              contractVersion: "unnc-stage2-v1",
              operationId,
              name: "A_AFTER_UNKNOWN_WRITE",
              code: "NEXT",
              academicYear: "2026-2027",
              term: "semester_1",
            }),
          });
          return "unexpected";
        } catch {
          return "unknown";
        }
      },
      { csrf: me.csrfToken, operationId: randomUUID() },
    );
    assert.equal(outcome, "unknown");
    releaseCatalog();
    await pa
      .getByText("A_AFTER_UNKNOWN_WRITE", { exact: true })
      .first()
      .waitFor();
    assert.equal(
      requests.filter((r) => r.method === "POST").length - beforeWrite,
      1,
    );
    await pa.unroute(courseRoute);
    const idleReads = requests.filter(
      (r) => r.method === "GET" && r.path === "/api/local/v2/courses",
    ).length;
    const idlePosts = requests.filter((r) => r.method === "POST").length;
    await pa.route(courseRoute, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      return route.abort("failed");
    });
    assert.equal(
      await pa.evaluate(
        async ({ csrf, operationId }) => {
          try {
            await fetch("/api/local/v2/courses", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": csrf,
              },
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                operationId,
                name: "A_IDLE_UNKNOWN_WRITE",
                code: "IDLE",
                academicYear: "2026-2027",
                term: "semester_1",
              }),
            });
            return "unexpected";
          } catch {
            return "unknown";
          }
        },
        { csrf: me.csrfToken, operationId: randomUUID() },
      ),
      "unknown",
    );
    await pa
      .getByText("A_IDLE_UNKNOWN_WRITE", { exact: true })
      .first()
      .waitFor();
    assert.ok(
      requests.filter(
        (r) => r.method === "GET" && r.path === "/api/local/v2/courses",
      ).length > idleReads,
    );
    assert.equal(
      requests.filter((r) => r.method === "POST").length - idlePosts,
      1,
    );
    await pa.unroute(courseRoute);

    const oldClient = await f.api(a, "/api/local/v2/courses");
    assert.equal(oldClient.headers()["x-workbench-read-owner"], undefined);
    assert.deepEqual(Object.keys(await oldClient.json()).sort(), [
      "contractVersion",
      "courses",
    ]);
    let strip = true;
    const courses = "**/api/local/v2/courses";
    await pa.route(courses, async (route) => {
      if (route.request().method() !== "GET" || !strip) return route.continue();
      strip = false;
      const r = await route.fetch();
      const headers = r.headers();
      delete headers["x-workbench-read-owner"];
      delete headers["x-workbench-read-grant"];
      await route.fulfill({ response: r, headers });
    });
    assert.equal(
      await pa.evaluate(() =>
        fetch("/api/local/v2/courses")
          .then(() => "unexpected-body")
          .catch((e) => e.name),
      ),
      "PrivateReadScopeError",
    );
    await pa
      .locator("#workbench-session-validation")
      .waitFor({ state: "detached" });
    // A confirmed session rechecks silently. Wait for the first mismatch to
    // settle before replacing the cookie and holding the second auth check.
    await pa.waitForFunction(
      () =>
        !document.documentElement.hasAttribute("data-workbench-auth-recheck") &&
        !document.documentElement.hasAttribute("data-workbench-session-hidden"),
    );
    await pa.unroute(courses);
    const posts = requests.filter((r) => r.method === "POST").length;
    let releaseMe;
    await pa.route(
      "**/auth/me",
      (route) =>
        new Promise((resolve) => {
          releaseMe = () => {
            route.continue().then(resolve);
          };
        }),
    );
    // The guide preference is intentionally durable across sign-ins. Only
    // this exact unchanged preference may survive, never a cached result.
    const guideKey = "unnc:first-practice-guide:v2:" + owner;
    const guide = await pa.evaluate((k) => localStorage.getItem(k), guideKey);
    await a.clearCookies();
    await a.addCookies(await b.cookies());
    assert.equal(
      await pa.evaluate(() =>
        fetch("/api/local/v2/courses")
          .then((r) => r.json())
          .then(() => "unexpected-body")
          .catch((e) => e.name),
      ),
      "PrivateReadScopeError",
    );
    assert.equal(
      await pa.evaluate(() =>
        document.documentElement.hasAttribute("data-workbench-session-hidden"),
      ),
      true,
    );
    const stored = await pa.evaluate(
      (id) =>
        Object.keys(localStorage)
          .filter((k) => k.includes(id))
          .map((k) => localStorage.getItem(k))
          .join("\n"),
      owner,
    );
    assert.equal(stored.includes("B_PRIVATE_COURSE"), false);
    assert.equal(
      await pa
        .locator("body")
        .innerText()
        .then((text) => text.includes("B_PRIVATE_COURSE")),
      false,
    );
    assert.ok(
      requests
        .filter((r) => r.path === "/api/local/v2/courses")
        .some((r) => r.headers["x-workbench-read-scope"] === "1"),
    );
    assert.equal(requests.filter((r) => r.method === "POST").length, posts);
    const deadline = Date.now() + 5000;
    while (!releaseMe && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(releaseMe);
    releaseMe();
    await pa.waitForFunction(
      ({ owner, guideKey, guide }) =>
        Object.keys(localStorage).every(
          (k) =>
            !k.includes(owner) ||
            (k === guideKey && localStorage.getItem(k) === guide),
        ),
      { owner, guideKey, guide },
    );
    if (process.env.CACHE_RECOVERY_EVIDENCE_DIR) {
      const dir = process.env.CACHE_RECOVERY_EVIDENCE_DIR;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "identity.json"),
        JSON.stringify(
          {
            broadcastChannel: false,
            oldClientUnchanged: true,
            blockedStorageUsable: true,
            unknownWriteReconciledWithGetOnly: true,
            idleUnknownWriteReconciledWithGetOnly: true,
            missingHeadersRejected: true,
            actualCookieSwapRejected: true,
            privateGateHidden: true,
            foreignMetadataInOldCache: false,
            noMutationReplay: true,
            requests,
            external,
            errors,
          },
          null,
          2,
        ),
      );
    }
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  },
);
