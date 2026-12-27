// Local browser, Worker, disposable D1 and synthetic exam provider.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium, webkit } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice"],
});
const browser =
  process.env.TEST_BROWSER === "webkit"
    ? await webkit.launch()
    : await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      });
const page = await browser.newPage({
  viewport: { width: 320, height: 810 },
  hasTouch: true,
  isMobile: true,
  ignoreHTTPSErrors: Boolean(process.env.TEST_TLS_CERT),
});
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const api = (query = "", body) =>
  f.api(page.context(), "/api/local/v2/exams" + query, body);
const sent = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
const updates = [];
page.on("response", async (r) => {
  if (
    r.url().endsWith("/v2/exams") &&
    r.request().method() === "POST" &&
    r.request().postDataJSON().action === "advance"
  )
    updates.push((await r.json()).batch);
});
const complete = () =>
  page.locator(".exam-progress").getByText("已完成", { exact: true }).waitFor();

// Insert just the old batch shape in this test's own temporary D1. The old
// application had discarded the failed output and kept the approved plan.
function legacyBatch(id) {
  const dir = path.join(
    f.temp,
    "state",
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  const files = fs
    .readdirSync(dir)
    .filter((n) => /^[a-f0-9]+\.sqlite$/u.test(n));
  assert.equal(files.length, 1);
  const db = new DatabaseSync(path.join(dir, files[0]));
  try {
    const row = db
      .prepare(
        "SELECT owner_id,course_id,payload FROM exam_batches WHERE batch_id=?",
      )
      .get(id);
    const b = JSON.parse(row.payload);
    assert.equal(b.state, "complete");
    b.id = crypto.randomUUID();
    b.revision = crypto.randomUUID();
    b.created = Date.now();
    b.state = "failed";
    b.failure = "invalid";
    b.progress = b.done = 0;
    b.plan.difficulty = "基础与应用";
    db.prepare(
      "INSERT INTO exam_batches(owner_id,batch_id,course_id,created_at,revision,payload) VALUES (?,?,?,?,?,?)",
    ).run(
      row.owner_id,
      b.id,
      row.course_id,
      b.created,
      b.revision,
      JSON.stringify(b),
    );
    return b;
  } finally {
    db.close();
  }
}
let failed = true;
try {
  await f.login(page);
  const seed = await f.seedLearning(page.context());
  const start = async (difficulty) => {
    await page.goto(f.url + "/exams");
    await button("考前讲义").tap();
    await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).tap();
    await button("分析范围与蓝图").tap();
    await page.getByLabel("难度", { exact: true }).first().fill(difficulty);
    await button("确认生成 2 章").tap();
  };
  await start("章节补全");
  const resume = button("补全讲义正文");
  await resume.waitFor();
  assert.equal(sent(), 5);
  assert.deepEqual(
    updates.map((b) => [b.state, b.progress, b.missing, b.repair ?? b.failure]),
    [
      ["confirm", 0, undefined, undefined],
      ["queued", 0, "questions", "exam_reference"],
      ["queued", 1, undefined, undefined],
      ["queued", 1, "chapter", "exam_schema"],
      ["failed", 1, "chapter", "exam_schema"],
    ],
  );
  const { id, revision } = updates.at(-1);
  assert.doesNotMatch(
    JSON.stringify(updates),
    /kites forgone|pending|eliminations|workshop/iu,
  );
  const key = (book) => api("?id=" + id + "&book=" + book + "&part=key");
  const saved = await (await key(1)).json();
  assert.ok(saved.reading.questions.length);
  assert.equal((await key(2)).status(), 404);
  await page.reload();
  await page.locator(".exam-history").first().tap();
  await resume.scrollIntoViewIfNeeded();
  await page.getByText(/本章练习已保留/u).waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({ path: path.join(out, "continue.png") });
  await resume.tap();
  await complete();
  await api("", { action: "retry", id, revision });
  assert.equal(sent(), 6);
  assert.deepEqual(await (await key(1)).json(), saved);
  assert.ok((await (await key(2)).json()).reading.questions.length);
  const download = page.waitForEvent("download");
  await button("下载讲义 PDF").tap();
  const file = path.join(out, "resumed.pdf");
  await (await download).saveAs(file);
  assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), "%PDF-");

  const legacy = legacyBatch(id);
  await page.reload();
  await page.locator(".exam-history").filter({ hasText: "0/2" }).first().tap();
  await button("继续生成本章").tap();
  await complete();
  const current = (await (await api("?id=" + legacy.id)).json()).batch;
  assert.deepEqual(current.plan, legacy.plan);
  assert.deepEqual(current.sources, legacy.sources);
  assert.equal(current.done, 2);
  assert.equal(sent(), 8);

  await start("危险内容");
  await page.getByText(/无法安全使用/u).waitFor();
  const blocked = updates.at(-1);
  assert.equal(blocked.failure, "blocked");
  assert.equal(await button("继续生成本章").count(), 0);
  assert.equal(
    (
      await api("", {
        id: blocked.id,
        revision: blocked.revision,
        action: "retry",
      })
    ).status(),
    409,
  );
  assert.equal(sent(), 10);
  console.log(
    "Scoped chapter and exercise repair, one automatic attempt, saved PDF, legacy 0/2 resume and blocked-content refusal passed. 10 synthetic sends.",
  );
  failed = false;
} finally {
  if (failed) {
    console.log(
      updates.map((b) => [b.state, b.progress, b.failure, b.repair, b.missing]),
      (await page.locator("body").innerText()).slice(-540),
    );
    await page.screenshot({ path: path.join(out, "error.png") });
  }
  await browser.close();
  await f.close({ failed });
}
