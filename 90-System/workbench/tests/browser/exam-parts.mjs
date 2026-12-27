// Real UI and local Worker, with a controlled malformed provider response.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
const page = await browser.newPage({ viewport: { width: 320, height: 810 } });
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const snap = async (name) =>
  page.screenshot({ path: path.join(out, name + ".png") });
const sent = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
const result = (state) =>
  page
    .waitForResponse(
      async (r) =>
        r.url().endsWith("/v2/exams") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === "advance" &&
        (!state || (await r.json()).batch?.state === state),
    )
    .then((r) => r.json());
let failed = true;
try {
  await f.login(page, "native_alice");
  const seed = await f.seedLearning(page.context());
  await page.goto(f.url + "/exams");
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").click();
  const confirm = button("确认生成 1 套");
  await confirm.waitFor();
  const sections = page.locator("form section details.exam-item");
  const first = sections.first(),
    second = sections.last();
  await first.locator("summary").click();
  await first.getByLabel("题数", { exact: true }).fill("3");
  await first.getByLabel("选项数量", { exact: true }).selectOption("3");
  await first.locator("summary").click();
  await second.locator("summary").click();
  await button("设置分问").click();
  await page.getByLabel("第 1 问分值").fill("4");
  await page.getByLabel("第 2 问分值").fill("6");
  assert.equal(
    await second.getByLabel("每题分值", { exact: true }).inputValue(),
    "10",
  );
  const instructions = second.getByLabel("字数、图表与分问要求", {
    exact: true,
  });
  await instructions.fill("Two parts worth 6 + 4 marks.");
  assert.equal(await confirm.isDisabled(), true);
  await instructions.fill("Two parts worth 4 + 6 marks.");
  assert.equal(await confirm.isEnabled(), true);
  await page
    .getByLabel("第 1 问分值")
    .evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
  await snap("part-marks-320");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  let wait = result();
  const exhausted = result("failed");
  await confirm.click();
  const firstPartial = (await wait).batch;
  assert.equal(firstPartial.state, "queued");
  assert.equal(firstPartial.missing, "questions");
  assert.ok(firstPartial.repair);
  const { batch } = await exhausted;
  assert.equal(batch.state, "failed");
  assert.ok(!JSON.stringify(batch).includes("kites"));
  assert.ok(!JSON.stringify(batch).includes("pending"));
  assert.equal(batch.progress, 0);
  assert.equal(sent(), 3);
  const query = "?id=" + batch.id + "&book=1&part=";
  const get = (part) =>
    f.api(page.context(), "/api/local/v2/exams" + query + part);
  assert.equal((await get("key")).status(), 404);
  for (const progress of [0, 1]) {
    await page.reload();
    await page.locator(".exam-history").first().click();
    const resume = button(progress ? "从第 2 步继续" : "修正第 2、3 题并继续");
    await page
      .locator(".exam-progress")
      .getByText(
        progress ? /本套已保留 3 题/ : /待补第 2、3 题 · 本套已保留 1 题/,
      )
      .waitFor();
    assert.equal(await button("停止生成").count(), 0);
    await resume.waitFor();
    if (progress === 0) {
      const partial = result("queued");
      const merged = result("failed");
      await resume.click();
      const step = (await partial).batch;
      assert.equal(
        step.state,
        "queued",
        "Retry must replace the invalid answer and missing choice at [1,2]",
      );
      assert.equal(step.progress, 1);
      const rejected = (await merged).batch;
      assert.equal(rejected.progress, 1);
      assert.equal(rejected.state, "failed");
      assert.equal(rejected.done, 0);
      assert.equal((await get("key")).status(), 404);
      assert.equal(sent(), 6);
    } else {
      wait = result();
      await resume.click();
      const repaired = (await wait).batch;
      assert.equal(repaired.state, "complete");
      assert.equal(repaired.done, 1);
    }
  }
  assert.equal(sent(), 7);
  const read = async (part) =>
    (await (await get(part)).json()).reading.questions;
  const answers = await read("key");
  assert.equal(answers.length, 4);
  assert.match(answers[0].stem, /workshop/);
  assert.match(answers[1].stem, /painter/);
  assert.match(answers[2].stem, /bakery/);
  const trays = answers[1];
  assert.deepEqual(answers[0].unverifiedParts, [0]);
  assert.equal(trays.unverifiedParts, undefined);
  assert.equal(answers[2].unverifiedParts, undefined);
  assert.match(trays.stem, /2x=10/);
  assert.deepEqual(
    trays.options.filter((o) => 2 * Number(o) === 10),
    ["5"],
  );
  assert.equal(trays.parts[0].answer, "5");
  assert.deepEqual(
    trays.parts[0].steps.map((step) => step.text.match(/\$([^$]+)\$$/)?.[1]),
    ["x=5", "2(5)=10"],
  );
  const slope = (7 - 19) / (6 - 2);
  const expected = "$m=" + slope + "$";
  assert.deepEqual(
    answers[2].options.filter((o) => o === expected),
    [expected],
  );
  assert.ok(answers[2].parts[0].steps.at(-1).text.includes("=" + slope + "$"));
  assert.deepEqual(
    answers.slice(0, 3).map((q) => q.options[q.correct - 1]),
    ["2 kites", "5", expected],
  );
  for (const [i, q] of answers.entries()) {
    for (const p of q.parts)
      assert.equal(
        p.marks,
        p.steps.reduce((sum, v) => sum + v.marks, 0),
      );
    if (i < 3) assert.equal(q.parts[0].answer, q.options[q.correct - 1]);
  }
  for (const part of ["paper", "sheet", "key", "review"]) {
    const questions = await read(part);
    assert.deepEqual(
      questions.map((q) => q.parts.map((p) => p.marks)),
      [[2], [2], [2], [4, 6]],
    );
    if (part === "paper" || part === "sheet")
      assert.doesNotMatch(
        JSON.stringify(questions),
        /"(?:correct|answer|review|steps|refs|strategy|eliminations|unverifiedParts)"/,
      );
  }
  await button("预览试卷").click();
  await page
    .locator(".exam-document")
    .getByText(/painter/)
    .first()
    .waitFor();
  await button("返回文件").click();
  await button("展开答案与复盘").click();
  await button("预览分步答案").click();
  const notice = page
    .locator(".exam-document")
    .getByText(/计算结果待核对/)
    .first();
  await notice.waitFor();
  assert.equal(await notice.locator("b,strong").count(), 0);
  assert.doesNotMatch(await notice.innerText(), /B\.|2 kites/);
  await notice.scrollIntoViewIfNeeded();
  await snap("unverified-choice-320");
  await button("返回文件").click();
  for (const [label, part] of [
    ["试卷", "paper"],
    ["答题卡", "sheet"],
    ["分步答案", "key"],
  ]) {
    assert.equal(await page.locator(".exam-document").count(), 0);
    const download = page.waitForEvent("download");
    await button("下载" + label + " PDF").click();
    await (await download).saveAs(path.join(out, "parts-" + part + ".pdf"));
  }
  // Read the downloaded file, not the browser preview. Display equations
  // are embedded images next to searchable bilingual scoring instructions.
  const job = getDocument({
    data: new Uint8Array(fs.readFileSync(path.join(out, "parts-key.pdf"))),
    useSystemFonts: true,
    verbosity: 0,
  });
  try {
    const doc = await job.promise;
    const body = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const text = (await page.getTextContent()).items
        .map((t) => t.str ?? "")
        .join("")
        .replace(/\s+/gu, "");
      const steps = text.match(/Dividebothsidesbytwo|Checkbysubstitution/g);
      if (steps) {
        const ops = await page.getOperatorList();
        assert.ok(
          ops.fnArray.filter((op) => op === OPS.paintImageXObject).length >=
            steps.length,
          "Missing typeset solution or substitution",
        );
      }
      body.push(text);
    }
    assert.match(body.join(""), /计算结果待核对/);
    assert.doesNotMatch(body.join(""), /待核对B\.|待核对[^。]{0,28}2kites/);
    assert.equal(body.join("").match(/B\.2kites/g)?.length, 1);
    assert.match(
      body.join(""),
      /painter.*B\.5Dividebothsidesbytwo.*Checkbysubstitution/,
    );
  } finally {
    await job.destroy();
  }
  console.log(
    "320px · 2 + 2 + 2 + (4 + 6) preserved. 7 synthetic calls including plan and two bounded auto-repairs. After each refresh, retry requested only the invalid and missing MCQs [1,2], then only the failed written question.",
  );
  failed = false;
} finally {
  if (failed) {
    console.log((await page.locator("body").innerText()).slice(-600));
    await snap("part-error");
  }
  await browser.close();
  await f.close({ failed });
}
