// Real Worker and storage. The synthetic translator rejects two altered replies and then
// receives only missing prose, with immutable number placeholders.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({
  exams: true,
  usernames: ["native_alice"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
const out = process.env.EXAM_SAMPLES || f.temp;
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const advances = [];
page.on("response", async (r) => {
  if (
    r.url().endsWith("/v2/exams") &&
    r.request().method() === "POST" &&
    r.request().postDataJSON().action === "advance"
  )
    advances.push((await r.json()).batch);
});
let failed = true;
try {
  await f.login(page);
  const seed = await f.seedLearning(page.context());
  await page.goto(f.url + "/exams");
  await button("考前讲义").tap();
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").tap();
  await page.getByLabel("难度", { exact: true }).first().fill("双语补译");
  const notice = page.getByText(/缺少中文解析时/u);
  await notice.waitFor();
  const capture = async (file) => {
    await button("确认生成 2 章").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(out, file) });
  };
  await capture("bilingual.png");
  await button("确认生成 2 章").tap();
  await button("继续补译").waitFor();
  assert.deepEqual(
    advances.map((b) => [b.state, b.progress, !!b.translating]),
    [
      ["confirm", 0, false],
      ["queued", 0, true],
      ["failed", 0, true],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(advances),
    /Measure the|snippets|translations|999。/,
  );
  const api = "/api/local/v2/exams?id=" + advances[0].id + "&book=1&part=key";
  assert.equal((await f.api(page.context(), api)).status(), 404);
  await page.reload();
  await page.locator(".exam-history").first().tap();
  await button("继续补译").tap();
  await page.waitForResponse(
    (r) =>
      r.url().endsWith("/v2/exams") &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().action === "advance",
  );
  await button("继续补译").waitFor();
  assert.equal(advances.at(-1).state, "failed");
  assert.equal((await f.api(page.context(), api)).status(), 404);
  await button("继续补译").tap();
  await page.locator(".exam-progress[data-complete]").waitFor();
  assert.deepEqual(
    advances.slice(-2).map((b) => [b.state, b.progress, !!b.translating]),
    [
      ["queued", 1, false],
      ["complete", 2, false],
    ],
  );
  const key = (await (await f.api(page.context(), api)).json()).reading;
  assert.equal(
    key.questions[0].parts[0].steps[0].text,
    "Measure the 2 kites forgone.",
  );
  assert.equal(
    key.questions[0].parts[0].steps[0].textZh,
    "计算放弃的 2 只风筝。",
  );
  assert.doesNotMatch(JSON.stringify(key), /999|９９９|获得的/);
  assert.equal(
    fs
      .readFileSync(path.join(f.temp, "worker.log"), "utf8")
      .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1,
    6,
  );
  await button("展开答案与复盘").tap();
  const download = page.waitForEvent("download");
  assert.equal(await button("展开答案与复盘").count(), 0);
  assert.equal(await button("下载分步答案 PDF").isVisible(), true);
  await button("下载分步答案 PDF").tap();
  await (await download).saveAs(path.join(out, "language-key.pdf"));
  console.log(
    "Two chapters, extra fullwidth digits and reversed meaning rejected. Six synthetic sends including plan and two deliberate translation-only retries. Original text, award and number preserved.",
  );
  const before = advances.length;
  await page.goto(f.url + "/exams");
  await button("考前讲义").tap();
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").tap();
  await page.getByLabel("难度", { exact: true }).first().fill("英文偏好");
  await page.getByLabel("语言", { exact: true }).fill("只用英文，不要双语");
  assert.equal(await notice.count(), 0);
  await capture("english-only.png");
  await button("确认生成 2 章").tap();
  await page.locator(".exam-progress[data-complete]").waitFor();
  assert.deepEqual(
    advances.slice(before).map((b) => [b.state, b.progress, !!b.translating]),
    [
      ["confirm", 0, false],
      ["queued", 1, false],
      ["complete", 2, false],
    ],
  );
  assert.equal(
    fs
      .readFileSync(path.join(f.temp, "worker.log"), "utf8")
      .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1,
    9,
  );
  await button("展开答案与复盘").tap();
  const english = page.waitForEvent("download");
  assert.equal(await button("展开答案与复盘").count(), 0);
  assert.equal(await button("下载分步答案 PDF").isVisible(), true);
  await button("下载分步答案 PDF").tap();
  await (await english).saveAs(path.join(out, "english-key.pdf"));
  console.log(
    "Explicit English with negated bilingual: plan and two chapters only. No translation requested.",
  );
  failed = false;
} finally {
  if (failed)
    console.log(
      advances.map((b) => [b.state, b.progress, b.translating, b.failure]),
      (await page.locator("body").innerText()).slice(-400),
    );
  await browser.close();
  await f.close({ failed });
}
