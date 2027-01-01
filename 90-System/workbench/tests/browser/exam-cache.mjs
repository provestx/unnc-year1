import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({ exams: true });
const b = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
});
const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
const calls = [],
  errors = [];
p.setDefaultTimeout(13000);
p.on("pageerror", (e) => errors.push(e.message));
p.on("request", (r) => {
  const u = new URL(r.url());
  if (
    new URL(p.url()).pathname === "/exams" &&
    r.method() === "GET" &&
    /\/v2\/(courses|materials\/mine|exams)$/.test(u.pathname)
  )
    calls.push(
      u.pathname.split("/").pop() +
        (u.searchParams.has("courseId")
          ? "-list"
          : u.searchParams.has("id")
            ? "-detail"
            : ""),
    );
});
const go = async (label) =>
  p
    .locator('[aria-label="' + label + '"]:visible')
    .first()
    .click();
try {
  await f.login(p);
  const seed = await f.seedLearning(p.context()),
    courseId = seed.confirmationInput.classification.courseId,
    id = crypto.randomUUID();
  const post = (body) => f.api(p.context(), "/api/local/v2/exams", body);
  const created = await post({
    action: "create",
    id,
    input: {
      courseId,
      mode: "notes",
      sources: [{ versionId: seed.materialVersionId, role: "course" }],
    },
  });
  assert.ok(created.ok(), await created.text());
  const batch = (await created.json()).batch;
  const cancelled = await post({
    action: "cancel",
    id,
    revision: batch.revision,
  });
  assert.ok(cancelled.ok(), await cancelled.text());
  calls.length = 0;
  await p.goto(f.url + "/exams");
  const wait = async () => {
    await p.locator(".exam-history").first().waitFor();
    await p.waitForTimeout(400);
  };
  await wait();
  console.log("cold", calls);
  assert.deepEqual([...calls].sort(), [
    "courses",
    "exams-detail",
    "exams-list",
    "mine",
  ]);
  await go("专注自习");
  await p.locator("#exam-form").waitFor({ state: "detached" });
  calls.length = 0;
  await go("备考 · 讲义与模拟卷");
  await wait();
  console.log("warm", calls);
  assert.deepEqual(calls, []);
  const file = p.getByRole("checkbox", { name: new RegExp(seed.filename) });
  await file.check();
  const reload = p.waitForResponse((r) =>
    new URL(r.url()).pathname.endsWith("/materials/mine"),
  );
  await go("刷新资料");
  await reload;
  await wait();
  assert.ok(await file.isChecked());
  assert.ok(
    calls.includes("courses") &&
      calls.includes("mine") &&
      calls.includes("exams-list"),
  );
  calls.length = 0;
  await p.locator(".exam-history").first().click();
  await p.getByRole("button", { name: "返回选材" }).first().waitFor();
  assert.ok(calls.includes("exams-detail"));
  assert.deepEqual(errors, []);
} finally {
  await b.close();
  await f.close({ failed: false });
}
