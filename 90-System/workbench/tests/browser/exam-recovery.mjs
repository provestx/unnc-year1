// Local browser, Worker, disposable D1 and synthetic exam provider.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium, webkit } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice", "native_bob"],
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
const complete = () => page.locator(".exam-progress[data-complete]").waitFor();

function localDb() {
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
  return new DatabaseSync(path.join(dir, files[0]));
}

// Insert just the old batch shape in this test's own temporary D1. The old
// application had discarded the failed output and kept the approved plan.
function legacyBatch(id) {
  const db = localDb();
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
    b.plan.difficulty = "来源文件";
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
  const chapter = async (id, book) =>
    (await (await api("?id=" + id + "&book=" + book + "&part=notes")).json())
      .reading.chapter;
  const downloadChapter = async (name, book, expected) => {
    await page
      .getByLabel("文件目录", { exact: true })
      .selectOption(String(book));
    const ready = page.waitForEvent("download");
    await button("下载讲义 PDF").tap();
    const filename = path.join(out, name + "-" + book + ".pdf");
    await (await ready).saveAs(filename);
    const bytes = fs.readFileSync(filename);
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    const job = getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
      verbosity: 0,
    });
    try {
      const pdf = await job.promise;
      // These short samples fit one page, including the review reminder.
      assert.equal(pdf.numPages, 1, filename);
      const content = await (await pdf.getPage(1)).getTextContent();
      const text = content.items
        .map((item) => item.str ?? "")
        .join("")
        .replace(/\s+/gu, "");
      assert.ok(text.includes("TOPIC0" + book));
      assert.ok(text.includes(expected.replace(/\s+/gu, "")), filename);
      assert.ok(text.includes("AI生成的练习材料"));
    } finally {
      await job.destroy();
    }
  };
  const start = async (difficulty) => {
    await page.goto(f.url + "/exams");
    await button("考前讲义").tap();
    const source = page.getByRole("checkbox", {
      name: new RegExp(seed.filename),
    });
    if (!(await source.isChecked())) await source.tap();
    await button("分析所选资料").tap();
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
  await button("从第 1 步继续").tap();
  await complete();
  const current = (await (await api("?id=" + legacy.id)).json()).batch;
  assert.deepEqual(current.plan, legacy.plan);
  assert.deepEqual(current.sources, legacy.sources);
  assert.equal(current.done, 2);
  for (const book of [1, 2]) {
    assert.ok(
      (await chapter(legacy.id, book)).concepts[0].body.startsWith(
        "Source File: Opportunity cost.docx.",
      ),
    );
    await downloadChapter(
      "retry-source",
      book,
      "Source File: Opportunity cost.docx.",
    );
  }
  assert.equal(sent(), 8);

  await start("危险内容");
  await page.getByText(/无法安全使用/u).waitFor();
  const blocked = updates.at(-1);
  assert.equal(blocked.failure, "blocked");
  assert.equal(blocked.checkpoint.block, "content");
  assert.equal(await button("继续生成本章").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: /从第 .*步继续/ }).count(),
    0,
  );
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
  await start("成本分布");
  await complete();
  const cost = updates.at(-1);
  assert.equal(cost.done, 2);
  for (const book of [1, 2])
    assert.match(
      (await chapter(cost.id, book)).concepts[0].body,
      /^Cost profile:/u,
    );
  assert.ok(
    (await chapter(cost.id, 1)).concepts[0].body.includes(
      "Data file: annual production figures.",
    ),
  );
  assert.ok(
    (await chapter(cost.id, 2)).concepts[0].body.includes("$0 < input < 10$"),
  );
  assert.ok((await chapter(cost.id, 2)).concepts[0].body.includes("x < p > 1"));
  for (const book of [1, 2])
    await downloadChapter("cost", book, "Cost profile:");
  assert.equal(sent(), 13);

  await start("混合错误");
  await page.getByText(/无法安全使用/u).waitFor();
  const mixed = updates.at(-1);
  assert.equal(mixed.failure, "blocked");
  assert.equal(mixed.progress, 1);
  assert.equal(mixed.attempt, undefined);
  assert.equal(
    await page.getByRole("button", { name: /从第 .*步继续/ }).count(),
    0,
  );
  const first = await chapter(mixed.id, 1);
  assert.equal(
    (await api("?id=" + mixed.id + "&book=2&part=notes")).status(),
    404,
  );
  const retry = { id: mixed.id, revision: mixed.revision, action: "retry" };
  assert.equal((await api("", retry)).status(), 409);
  assert.equal(sent(), 16);

  // Recreate the previous release's blocked batch with its original attempt.
  // Losing the ledger acknowledgement or changing accounts must not unlock it.
  const db = localDb();
  try {
    const row = db
      .prepare(
        "SELECT attempt_id,operation_id,result FROM exam_attempts WHERE batch_id=? AND json_extract(result,'$.code')='UNSAFE_OUTPUT'",
      )
      .get(mixed.id);
    const batch = {
      ...mixed,
      attempt: {
        id: row.attempt_id,
        operation: row.operation_id,
        since: Date.now(),
      },
    };
    const store = db.prepare(
      "UPDATE exam_batches SET payload=? WHERE batch_id=?",
    );
    store.run(JSON.stringify({ ...batch, state: "uncertain" }), mixed.id);
    assert.equal((await api("", retry)).status(), 409);
    store.run(JSON.stringify(batch), mixed.id);
    const ledger = db.prepare(
      "UPDATE exam_attempts SET result=? WHERE batch_id=? AND attempt_id=?",
    );
    ledger.run(null, mixed.id, row.attempt_id);
    assert.equal((await api("", retry)).status(), 409);
    ledger.run(row.result, mixed.id, row.attempt_id);
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM exam_steps WHERE batch_id=?")
        .get(mixed.id).n,
      1,
    );
  } finally {
    db.close();
  }
  const bob = await browser.newPage({
    ignoreHTTPSErrors: Boolean(process.env.TEST_TLS_CERT),
  });
  await f.login(bob, "native_bob");
  assert.equal(
    (await f.api(bob.context(), "/api/local/v2/exams", retry)).status(),
    404,
  );
  await bob.close();
  await page.reload();
  await page.locator(".exam-history").filter({ hasText: "1/2" }).first().tap();
  await button("从第 2 步继续").waitFor();
  assert.equal(sent(), 16);
  await button("从第 2 步继续").tap();
  await complete();
  await api("", retry);
  assert.equal(sent(), 17);
  assert.equal(updates.at(-1).done, 2);
  assert.deepEqual(await chapter(mixed.id, 1), first);
  assert.doesNotMatch(JSON.stringify(await chapter(mixed.id, 2)), /<script>/iu);
  for (const [difficulty, text, name] of [
    ["数据文件", "Data file: Opportunity cost.docx.", "data"],
    ["来源文件", "Source File: Opportunity cost.docx.", "source"],
    ["正文不等式", "0 < input < 10", "input"],
    ["破折号对照", "Data file — Opportunity cost.docx.", "dash"],
  ]) {
    const before = sent();
    await start(difficulty);
    await complete();
    const batch = updates.at(-1);
    assert.equal(batch.done, 2);
    for (const book of [1, 2]) {
      const body = (await chapter(batch.id, book)).concepts[0].body;
      assert.ok(body.startsWith(text));
      await downloadChapter(name, book, text);
    }
    assert.equal(sent() - before, 3, "plan and two chapters only");
    console.log(difficulty, "2/2, two downloads, three local sends");
  }
  console.log(
    "Scoped chapter repair, saved PDFs, legacy 0/2 resume, file labels, comparisons, mixed script refusal and owner-only settled 1/2 replacement passed.",
    sent(),
    "synthetic sends.",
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
