// Reproduce the sequence of visible failure classes with explicit local faults.
// Neither the inputs nor the faults are inferred from the original user's data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium, webkit } from "playwright";
import { unzipSync } from "fflate";
import { examMaterials } from "./exam-live-materials.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice"],
});
const browser =
  process.env.TEST_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: webkit.executablePath() })
    : await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      });
const page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  ignoreHTTPSErrors: Boolean(process.env.TEST_TLS_CERT),
});
// Count actual layouts, independently of user-facing progress copy.
await page.addInitScript(() => {
  window.pdfLayouts = 0;
  window.Blob = class extends Blob {
    constructor(parts, options) {
      super(parts, options);
      if (this.type === "application/pdf") window.pdfLayouts++;
    }
  };
});
const layouts = () => page.evaluate(() => window.pdfLayouts);
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const sent = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
const api = (query = "", body) =>
  f.api(page.context(), "/api/local/v2/exams" + query, body);
const shot = (name) => page.screenshot({ path: path.join(out, name + ".png") });
const submissions = [];
page.on("request", (r) => {
  if (r.url().endsWith("/v2/exams") && r.method() === "POST")
    submissions.push(r.postDataJSON().action);
});
const result = () =>
  page
    .waitForResponse(
      (r) =>
        r.url().endsWith("/v2/exams") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === "advance",
      { timeout: 60000 },
    )
    .then(async (r) => (await r.json()).batch);
const retained = (id) => {
  const dir = path.join(f.temp, "state/v3/d1/miniflare-D1DatabaseObject");
  const db = new DatabaseSync(
    path.join(
      dir,
      fs.readdirSync(dir).find((n) => /^[a-f0-9]+\.sqlite$/u.test(n)),
    ),
    { readOnly: true },
  );
  try {
    const row = db
      .prepare("SELECT output FROM exam_steps WHERE batch_id=? AND ordinal=0")
      .get(id);
    const ledger = db
      .prepare(
        "SELECT started FROM exam_attempts WHERE batch_id=? AND json_extract(started,'$.ordinal')=0 AND json_extract(started,'$.book')=1",
      )
      .all(id);
    assert.equal(ledger.length, 1);
    return { output: row.output, started: JSON.parse(ledger[0].started) };
  } finally {
    db.close();
  }
};
const downloads = [];
page.on("download", (d) => downloads.push(d.suggestedFilename()));
async function save(name, file) {
  const [d] = await Promise.all([
    page.waitForEvent("download", { timeout: 90000 }),
    button(name).click(),
  ]);
  const dest = path.join(out, file);
  await d.saveAs(dest);
  assert.equal(await d.failure(), null);
  return fs.readFileSync(dest);
}
let failed = true;
try {
  await f.login(page, "native_alice");
  const { name, code, files } = examMaterials("economics", "mock");
  const seed = await f.seedLearning(page.context(), {
    ...files[0],
    name,
    code,
  });
  await page.goto(f.url + "/");
  await page
    .locator(
      ".studio-nav-tab[aria-label='课程与资料']:visible, a.nav-item[href='/courses']:visible",
    )
    .first()
    .click();
  await button("考试").click();
  await page.waitForURL(/\/exams/);
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").click();
  const confirm = button("确认生成 1 套");
  await confirm.waitFor();
  await page.getByLabel("难度", { exact: true }).first().fill("混合断点");
  await page.getByLabel("时长（分钟）").fill("15");
  const sections = page.locator("form section details.exam-item");
  const first = sections.first(),
    second = sections.last();
  await first.locator("summary").click();
  await first.getByLabel("题数", { exact: true }).fill("2");
  await first.getByLabel("选项数量", { exact: true }).selectOption("4");
  await first.locator("summary").click();
  await second.locator("summary").click();
  await button("设置分问").click();
  await button("添加分问").click();
  for (const [i, marks] of ["2", "2", "4"].entries())
    await page.getByLabel("第 " + (i + 1) + " 问分值").fill(marks);
  await second
    .getByLabel("字数、图表与分问要求", { exact: true })
    .fill("Three parts worth 2 + 2 + 4 marks.");
  const firstAdvance = result();
  await confirm.click();
  const accepted = await firstAdvance;
  assert.equal(accepted.progress, 1, JSON.stringify(accepted));
  const id = accepted.id;
  const initial = retained(id);
  assert.equal(initial.started.blueprintVersion, accepted.blueprintVersion);
  assert.deepEqual(initial.started.positions, [0, 1]);
  assert.equal(JSON.parse(initial.output).questions.length, 2);
  assert.equal(JSON.parse(initial.output).checkpoint, undefined);
  const details = page.locator(".exam-progress");
  const resume = button("从第 2 步继续");
  const query = "?id=" + id;
  for (const [i, reason] of [
    "exam_math",
    "exam_format",
    "exam_reference",
  ].entries()) {
    await resume.waitFor({ timeout: 60000 });
    const b = (await (await api(query)).json()).batch;
    assert.equal(b.failure, reason, JSON.stringify(b));
    assert.equal(b.progress, 1);
    assert.equal(b.total, 2);
    assert.equal(b.checkpoint.attempts, i + 2);
    assert.equal(b.checkpoint.lastTokens, 1010);
    assert.equal(b.blueprintVersion, accepted.blueprintVersion);
    assert.deepEqual(retained(id), initial);
    assert.equal(sent(), i + 4);
    assert.equal((await api(query + "&book=1&part=key")).status(), 404);
    assert.equal(await button("停止生成").count(), 0);
    assert.match(await details.innerText(), /本套已保留 2 题/);
    if (i !== 1) {
      const [problem] = b.checkpoint.problems;
      assert.equal(problem.field, i === 0 ? "steps" : "refs");
      assert.equal(problem.page, 3);
      await details.locator("details summary").first().click();
      if (i === 0) {
        assert.equal(problem.part, 0);
        assert.equal(problem.item, 1);
        await details.locator("mark").waitFor();
        assert.match(
          await details.locator("mark").innerText(),
          /inverse demand and supply graph/i,
        );
      } else await details.getByText(/未能定位到原句/).waitFor();
    }
    await shot(reason);
    await page.reload();
    await page.locator(".exam-history").first().click();
    await resume.waitFor();
    assert.equal(sent(), i + 4);
    const wait = result();
    await resume.evaluate((el) => {
      el.click();
      el.click();
    });
    const next = await wait;
    assert.equal(next.state, i === 2 ? "complete" : "failed");
    assert.equal(submissions.filter((a) => a === "retry").length, i + 1);
    assert.equal(sent(), i + 5);
    assert.deepEqual(retained(id), initial);
    const stale = await api("", { action: "retry", id, revision: b.revision });
    assert.equal((await stale.json()).batch.revision, next.revision);
    assert.equal(sent(), i + 5);
  }
  assert.equal(sent(), 7);
  const {
    reading: { questions },
  } = await (await api(query + "&book=1&part=key")).json();
  assert.equal(questions.length, 3);
  assert.ok(questions.every((q) => !q.unverifiedParts?.length));
  assert.deepEqual(
    questions[2].parts.map((p) => p.marks),
    [2, 2, 4],
  );
  // P=40−2Q=4+2Q gives Q=9, P=22. At 16, buyers demand 12 and sellers offer 6.
  assert.deepEqual(
    questions[2].parts.map((p) => p.answer),
    ["$9$", "$22$", "$6$"],
  );
  const pack = button("下载空白练习 ZIP · 2 份");
  await pack.waitFor();
  assert.equal(await button("预览分步答案").count(), 0);
  const sheet = (url) =>
    url.pathname.endsWith("/v2/exams") &&
    url.searchParams.get("part") === "sheet";
  const hold = Promise.withResolvers();
  await page.route(
    sheet,
    async (route) => {
      await hold.promise;
      await route.continue().catch(() => {});
    },
    { times: 1 },
  );
  const blocked = page.waitForRequest((r) => sheet(new URL(r.url())), {
    timeout: 60000,
  });
  await pack.click();
  await blocked;
  await button("预览试卷").click();
  await page.locator(".exam-document").waitFor();
  // Hold an independent PDF request open at the instant the ZIP is
  // cancelled. Its read and save must still finish.
  const single = (url) =>
    url.pathname.endsWith("/v2/exams") &&
    url.searchParams.get("part") === "paper";
  const holdPaper = Promise.withResolvers();
  await page.route(
    single,
    async (route) => {
      await holdPaper.promise;
      await route.continue().catch(() => {});
    },
    { times: 1 },
  );
  const started = page.waitForRequest((r) => single(new URL(r.url())));
  const downloading = save("下载 PDF", "paper.pdf");
  await started;
  await button("取消打包").click();
  hold.resolve();
  holdPaper.resolve();
  const paper = await downloading;
  assert.equal(paper.subarray(0, 5).toString(), "%PDF-");
  await button("返回文件").focus();
  await page.keyboard.press("Escape");
  await button("继续打包").waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-preview") === "paper",
  );
  await shot("cancelled");
  const zip = async (name, file, expected, reused) => {
    const before = await layouts();
    const start = performance.now();
    const bytes = await save(name, file);
    assert.equal(
      expected.length - ((await layouts()) - before),
      reused,
      "cached PDF layouts in " + file,
    );
    const entries = unzipSync(bytes);
    assert.deepEqual(
      Object.keys(entries),
      expected.map((n) => "模拟卷 01/" + n + ".pdf"),
    );
    assert.deepEqual(Buffer.from(entries["模拟卷 01/01 试卷.pdf"]), paper);
    const status = await page.locator(".exam-file-notice").allInnerTexts();
    console.log(
      file,
      Math.round(performance.now() - start) + "ms",
      bytes.length,
      "bytes",
      status,
    );
    assert.match(status.join(""), /已开始下载，请在浏览器下载列表中查看/);
    assert.doesNotMatch(status.join(""), /读取 [\d.]+ 秒|排版 [\d.]+ 秒|复用/);
  };
  const names = ["01 试卷", "02 答题卡"];
  await zip("继续打包", "practice.zip", names, 1);
  await page.getByRole("checkbox", { name: "包含答案与解析" }).check();
  const four = [...names, "03 分步答案", "04 中文复盘"];
  await zip("下载含答案完整版 ZIP · 4 份", "full.zip", four, 2);
  await zip("下载含答案完整版 ZIP · 4 份", "repeat.zip", four, 4);
  const unpack = (file) => unzipSync(fs.readFileSync(path.join(out, file)));
  assert.deepEqual(unpack("full.zip"), unpack("repeat.zip"));
  await shot("exported");
  // Reopen through history with an empty page-local cache. A cold archive
  // must be self-contained. It may legitimately have fresh PDF metadata.
  await page.reload();
  await page.locator(".exam-history").first().click();
  await page.getByRole("checkbox", { name: "包含答案与解析" }).check();
  const coldStart = performance.now();
  const beforeCold = await layouts();
  const cold = await save("下载含答案完整版 ZIP · 4 份", "cold.zip");
  assert.equal(
    (await layouts()) - beforeCold,
    4,
    "no cached layouts after reload",
  );
  const coldStatus = await page.locator(".exam-file-notice").allInnerTexts();
  console.log(
    "cold.zip",
    Math.round(performance.now() - coldStart) + "ms",
    cold.length,
    "bytes",
    coldStatus,
  );
  assert.deepEqual(
    Object.keys(unzipSync(cold)),
    Object.keys(unpack("full.zip")),
  );
  assert.doesNotMatch(coldStatus.join(""), /复用/);
  assert.equal(sent(), 7);
  const prior = await api(
    query + "&book=1&part=paper&revision=" + accepted.revision,
  );
  assert.equal(prior.status(), 409);
  const check = (url) =>
    url.pathname.endsWith("/v2/exams") &&
    url.searchParams.get("id") === id &&
    !url.searchParams.has("part");
  await page.route(
    check,
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.batch.revision = accepted.revision;
      await route.fulfill({ response, json });
    },
    { times: 1 },
  );
  await button("下载试卷 PDF").click();
  await page.getByText(/试卷已更新或仍有题目需修正/).waitFor();
  assert.equal(downloads.length, 5);
  // Even a byte-identical cached PDF is inaccessible after the source
  // is actually withdrawn. No cached preview or archive may be delivered.
  const materialVersionId = seed.materialVersionId;
  const { lifecycle } = await (
    await f.api(
      page.context(),
      "/api/local/v2/materials/lifecycle?materialVersionId=" +
        materialVersionId,
    )
  ).json();
  const revoked = await f.api(
    page.context(),
    "/api/local/v2/materials/withdraw",
    {
      materialVersionId,
      expectedRevision: lifecycle.revision,
      operationId: crypto.randomUUID(),
    },
  );
  assert.equal(revoked.status(), 200);
  await button("下载含答案完整版 ZIP · 4 份").click();
  await page
    .getByText(/已变更或移入回收站/)
    .first()
    .waitFor();
  await button("预览试卷").click();
  await page
    .locator(".exam-file-notice")
    .filter({ hasText: /已变更或移入回收站/ })
    .nth(1)
    .waitFor();
  assert.equal(await page.locator(".exam-document").count(), 0);
  assert.equal(downloads.length, 5);
  assert.equal(sent(), 7);
  console.log(
    "Retained 1/2 across 3 reloads, 7 synthetic sends, 3 retry POSTs, no stale or cross-task saves.",
  );
  failed = false;
} finally {
  if (failed) {
    console.log((await page.locator("body").innerText()).slice(-950));
    await shot("error");
  }
  await browser.close();
  await f.close({ failed });
}
