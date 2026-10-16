// Real auth-page script over loopback HTTP and actual isolated Miniflare D1.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fixture } from "../fixtures/ordinary-maintenance-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);

test("ordinary registration 503 preserves inputs, sends no automatic retry, and refreshes CSRF only on manual retry", async (t) => {
  let f;
  const submissions = [];
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (incoming.method === "POST")
        submissions.push(
          new URLSearchParams(bytes.toString()).get("csrfToken"),
        );
      const request = new Request(origin + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () => f.api.cloudRequest(request, f.env),
      );
      if (!response) {
        outgoing.writeHead(200, { "Content-Type": "text/html" });
        outgoing.end("<h1>Synthetic registration complete</h1>");
        return;
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Isolated test transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f = await fixture(t, { requestOrigin: origin });
  await f.setMaintenance(false);
  await f.run(`CREATE TRIGGER synthetic_registration_abort BEFORE INSERT ON auth_sessions
    WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=NEW.user_id AND username='browser_user')
    BEGIN SELECT RAISE(ABORT,'SYNTHETIC_INTERNAL_DATABASE_DETAIL'); END`);
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/auth/register");
  const values = {
    username: "browser_user",
    studentEmail: "browser@nottingham.edu.cn",
    password: "synthetic-password-only",
    confirmPassword: "synthetic-password-only",
    registrationPassword: "synthetic-registration",
  };
  for (const [name, value] of Object.entries(values))
    await page.locator(`[name="${name}"]`).fill(value);
  const failed = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page
    .getByRole("button", { name: "创建账号并进入", exact: true })
    .click();
  const response = await failed;
  assert.equal(response.status(), 503);
  assert.equal(response.headers()["x-workbench-maintenance"], undefined);
  await page
    .getByText("服务暂时不可用，填写内容仍保留，请稍后再点一次重试。", {
      exact: true,
    })
    .waitFor();
  for (const [name, value] of Object.entries(values))
    assert.equal(await page.locator(`[name="${name}"]`).inputValue(), value);
  assert.equal(submissions.length, 1);
  assert.equal(
    await page
      .getByRole("button", { name: "创建账号并进入", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) n FROM auth_users WHERE username='browser_user'",
    ).first("n"),
    0,
  );
  await f.run("DROP TRIGGER synthetic_registration_abort");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page
    .getByRole("button", { name: "创建账号并进入", exact: true })
    .click();
  assert.equal((await saved).status(), 303);
  assert.equal(submissions.length, 2);
  assert.notEqual(submissions[0], submissions[1]);
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) n FROM auth_users WHERE username='browser_user'",
    ).first("n"),
    1,
  );
  assert.deepEqual(errors, []);
});
