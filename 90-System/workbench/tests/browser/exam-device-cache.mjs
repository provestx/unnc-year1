import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({ exams: true });
const profile = path.join(f.temp, "browser-index");
const launch = () =>
  chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    viewport: { width: 390, height: 844 },
  });
let context = await launch(),
  p = context.pages()[0];
const hasSnapshot = () =>
  p.evaluate(async () => {
    const opened = indexedDB.open("salistudy-exam-index");
    return new Promise((resolve, reject) => {
      opened.onerror = () => reject(opened.error);
      opened.onsuccess = () => {
        const db = opened.result;
        if (!db.objectStoreNames.contains("snapshots")) {
          db.close();
          return resolve(false);
        }
        const request = db
          .transaction("snapshots")
          .objectStore("snapshots")
          .get("latest");
        request.onsuccess = () => {
          db.close();
          const record = request.result;
          if (!record) return resolve(false);
          if (
            Object.keys(record).sort().join() !== "data,iv" ||
            !(record.data instanceof ArrayBuffer) ||
            record.iv.length !== 12
          )
            return reject(Error("Unexpected persisted data"));
          resolve(true);
        };
      };
    });
  });
async function verifyDisk(expected) {
  for (let i = 0; i < 50; i++) {
    if ((await hasSnapshot()) === expected) return;
    await p.waitForTimeout(100);
  }
  throw Error("Expected encrypted snapshot present: " + expected);
}
let failed = true;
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

  const rows = () => p.locator(".exam-history").first();
  const file = () =>
    p.getByRole("checkbox", { name: new RegExp(seed.filename) });
  await p.goto(f.url + "/exams");
  await rows().waitFor();
  await verifyDisk(true);
  console.log("Saved a bounded encrypted index");
  for (const restart of [false, true]) {
    if (restart) {
      await context.close();
      context = await launch();
      p = context.pages()[0];
    }
    let release;
    const hold = new Promise((r) => (release = r));
    const reads = new Set();
    const pattern =
      /\/api\/local\/v2\/(courses|materials\/mine|exams\?courseId=[^&]+)$/;
    await p.route(pattern, async (route) => {
      reads.add(new URL(route.request().url()).pathname);
      await hold;
      await route.continue();
    });
    try {
      if (restart) await p.goto(f.url + "/exams");
      else await p.reload();
      await p
        .getByText("正在同步最新资料和考试记录…")
        .waitFor({ timeout: 10000 });
      await rows().waitFor({ timeout: 3000 });
      await file().waitFor({ timeout: 3000 });
      if (!restart) await file().check();
      assert.equal(reads.size, 3);
      console.log(
        "Catalog and task displayed while all three GETs held",
        restart ? "browser restart" : "reload",
      );
    } finally {
      release();
    }
    await p
      .getByText("正在同步最新资料和考试记录…")
      .waitFor({ state: "detached" });
    await p.unroute(pattern);
    await rows().waitFor();
    if (!restart) assert.ok(await file().isChecked());
    await verifyDisk(true);
  }
  await p.evaluate(() =>
    window.dispatchEvent(new Event("workbench-device-cache-cleared")),
  );
  await verifyDisk(false);
  await p.reload();
  await rows().waitFor();
  await verifyDisk(true);
  await f.login(p, "native_bob");
  await verifyDisk(false);
  await p.goto(f.url + "/exams");
  await p.locator("#exam-form").waitFor();
  assert.equal(await file().count(), 0);
  console.log("Cache clear and account switch isolated the previous index");
  await f.login(p, "native_alice");
  await p.goto(f.url + "/exams");
  await rows().waitFor();
  await verifyDisk(true);
  await p.locator('[data-slot="sidebar-trigger"]:visible').first().click();
  await p
    .getByRole("button", { name: "退出登录", exact: true })
    .first()
    .click();
  await p.waitForURL(/\/auth\/login/);
  await verifyDisk(false);
  console.log("Logout removed snapshot");
  failed = false;
} finally {
  await context.close();
  await f.close({ failed });
}
