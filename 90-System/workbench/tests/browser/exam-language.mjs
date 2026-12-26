// Real Worker and storage. The synthetic translator fails once and then
// receives only the missing text, including a protected number placeholder.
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
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).tap();
  await button("分析范围与蓝图").tap();
  await page.getByLabel("难度", { exact: true }).first().fill("双语补译");
  await button("确认生成 2 章").tap();
  await button("重试").waitFor();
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
  await button("重试").tap();
  await page
    .locator(".exam-progress")
    .getByText("已完成", { exact: true })
    .waitFor();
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
    "Measure the 2 kites forgone.\n计算放弃的 2 只风筝。",
  );
  assert.equal(
    fs
      .readFileSync(path.join(f.temp, "worker.log"), "utf8")
      .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1,
    5,
  );
  const download = page.waitForEvent("download");
  await button("下载分步答案 PDF").tap();
  await (await download).saveAs(path.join(out, "language-key.pdf"));
  console.log(
    "Two chapters, one invalid translation, refresh, one targeted translation retry and download. Five synthetic sends including planning. Original text and number preserved.",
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
