import { unzipSync } from "fflate";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { startNativeFixture } from "./native-fixture.mjs";
import fs from "node:fs";
import path from "node:path";

const f = await startNativeFixture({ exams: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(18000);
await page.addInitScript(() => {
  const create = URL.createObjectURL.bind(URL);
  window.pdfBlobs = new Map();
  URL.createObjectURL = (file) => {
    const url = create(file);
    if (file instanceof Blob)
      window.pdfBlobs.set(url, { size: file.size, type: file.type });
    return url;
  };
});
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const snap = async (name) => {
  const previous = page.viewportSize();
  if (name === "blueprint")
    await page.setViewportSize({ width: 1280, height: 1310 });
  await page.screenshot({
    path: path.join(out, name + ".png"),
    fullPage: true,
  });
  if (name === "blueprint") await page.setViewportSize(previous);
};
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const exam = (q = "", body, context = page.context()) =>
  f.api(context, "/api/local/v2/exams" + q, body);
const view = page.locator(".exam-document");
const files = page.locator(".exam-downloads");
const archives = page.locator(".exam-reveal");
const range = page.getByLabel("打包范围", { exact: true });
const downloads = [];
let writes = 0;
page.on("download", (d) => downloads.push(d.suggestedFilename()));
const sends = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;

async function preview(label) {
  if (
    ["中文复盘", "分步答案"].includes(label) &&
    (await archives.getAttribute("aria-expanded")) === "false"
  )
    await archives.click();
  await button("预览" + label).click();
  await view.waitFor();
}
async function closePreview() {
  await button("返回文件").click();
  await view.waitFor({ state: "hidden" });
  await archives.waitFor();
}
function assertPdf(data) {
  assert.equal(data.subarray(0, 5).toString(), "%PDF-");
  assert.equal(data.subarray(-6).toString().trim(), "%%EOF");
  assert.ok(data.length > 5000);
}
async function savedFile(action, name, extension, mime) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 90000 }),
    action.click(),
  ]);
  const destination = path.join(out, name + "." + extension);
  await download.saveAs(destination);
  const data = fs.readFileSync(destination);
  assert.equal(await download.failure(), null);
  assert.match(download.suggestedFilename(), / /);
  assert.deepEqual(
    await page.evaluate((url) => window.pdfBlobs.get(url), download.url()),
    { size: data.length, type: mime },
  );
  return { name: download.suggestedFilename(), data };
}
async function savePdf(action, name) {
  const result = await savedFile(action, name, "pdf", "application/pdf");
  assert.match(result.name, /\p{Script=Han}.*\.pdf$/u);
  assertPdf(result.data);
}

const pdf = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: path.join(out, name + "-print.pdf"),
    preferCSSPageSize: true,
  });
  await savePdf(button("下载 PDF"), name);
  await closePreview();
};

// Check the actual archive from the browser, independently of editions().
const mockFiles = [
  "01 试卷.pdf",
  "02 答题卡.pdf",
  "03 分步答案.pdf",
  "04 中文复盘.pdf",
];
const noteFiles = ["01 讲义.pdf", "02 独立练习.pdf", "03 分步答案.pdf"];
function expectedFiles(mock, answers, one) {
  const names = mock ? mockFiles : noteFiles;
  const expected = (one ? ["02"] : ["01", "02"]).flatMap((n) => {
    const folder = mock ? "模拟卷 " + n : "第 " + n + " 章";
    return names
      .filter((name) => answers || !/答案|复盘/.test(name))
      .map((name) => folder + "/" + name);
  });
  if (!mock && !one) expected.push("总览/01 术语、公式与图表.pdf");
  return expected;
}
const zipButton = (n, mock = true, answers = false) =>
  button(
    (answers ? "下载含答案完整版" : mock ? "下载空白练习" : "下载讲义与练习") +
      " ZIP · " +
      n +
      " 份",
  );
async function saveZip(mock, answers, one, retry = false) {
  await page
    .getByRole("checkbox", { name: "包含答案与解析" })
    .setChecked(answers);
  const expected = expectedFiles(mock, answers, one);
  const name =
    (mock ? "mock" : "notes") +
    (one ? "-02" : "-all") +
    (answers ? "-solutions" : "-practice");
  const read = [];
  function record(r) {
    const url = new URL(r.url());
    if (url.pathname.endsWith("/v2/exams") && url.searchParams.has("part")) {
      read.push(
        url.searchParams.get("book") + ":" + url.searchParams.get("part"),
      );
    }
  }
  page.on("request", record);
  const zip = await savedFile(
    retry ? button("重试下载") : zipButton(expected.length, mock, answers),
    name,
    "zip",
    "application/zip",
  );
  page.off("request", record);
  await files.getByText("已开始下载，请在浏览器下载列表中查看。").waitFor();
  assert.match(zip.name, answers ? /含答案\.zip$/u : /练习版\.zip$/u);
  assert.equal(zip.data.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.data.readUInt32LE(zip.data.length - 22), 0x06054b50);
  assert.equal(zip.data.readUInt16LE(zip.data.length - 12), expected.length);
  const entries = unzipSync(zip.data);
  assert.deepEqual(Object.keys(entries).sort(), expected.sort());
  for (const bytes of Object.values(entries)) assertPdf(Buffer.from(bytes));
  assert.equal(
    read.length,
    expected.length,
    "Reauthorise every projection, even when the PDF is cached",
  );
  if (answers) {
    const practice = unzipSync(
      fs.readFileSync(
        path.join(out, name.replace("-solutions", "-practice") + ".zip"),
      ),
    );
    for (const [file, bytes] of Object.entries(practice))
      assert.deepEqual(
        entries[file],
        bytes,
        file + " must match the practice copy byte-for-byte",
      );
  }
  if (!answers)
    assert.ok(
      read.every((key) => !/:key$|:review$/.test(key)),
      "Practice archive must not fetch answers",
    );
  if (one)
    assert.ok(
      read.every((key) => key.startsWith("2:")),
      "Read only the selected volume",
    );
  console.log("ZIP", name, expected.length, "PDFs", zip.data.length, "bytes");
}
async function checkDownloads(mock) {
  const posts = writes,
    before = sends();
  await archives.waitFor();
  if ((await archives.getAttribute("aria-expanded")) === "true")
    await archives.click();
  assert.equal(await archives.getAttribute("aria-expanded"), "false");
  assert.equal(await range.inputValue(), "all");
  await files.scrollIntoViewIfNeeded();
  await snap(mock ? "mock-files" : "notes-files");
  await mobile(mock ? "mock-files" : "notes-files");
  if (mock) {
    // Hold the second document until the reader has cancelled. The first
    // must already be usable and Escape must restore its exact trigger.
    const count = downloads.length;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname.endsWith("/v2/exams") &&
        url.searchParams.get("part") === "sheet",
      async (route) => {
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    const ready = files
      .locator(".exam-file-name")
      .filter({ hasText: /试卷.*已就绪/ });
    try {
      await zipButton(4).click();
      await ready.waitFor();
      await preview("试卷");
      await page.keyboard.press("Escape");
      await page.locator("#exam-preview-paper:focus").waitFor();
      await button("取消打包").click();
      await files.getByText(/已取消打包/).waitFor();
    } finally {
      release();
    }
    await ready.waitFor();
    assert.equal(downloads.length, count);
    console.log(
      "PASS pack cancellation, concurrent preview and Escape focus, no partial delivery",
    );
  }
  await saveZip(mock, false, false);
  await saveZip(mock, true, false);
  assert.equal(await archives.getAttribute("aria-expanded"), "false");
  const nav = files.getByRole("navigation", {
    name: mock ? "模拟卷目录" : "讲义目录",
  });
  const item = (n) =>
    nav.getByRole("button", {
      name: new RegExp(mock ? "^模拟卷 0" + n + "$" : "^第 0" + n + " 章"),
    });
  await item(2).click();
  assert.equal(await item(2).getAttribute("aria-current"), "true");
  await item(1).click();
  await page.setViewportSize({ width: 320, height: 810 });
  await page.getByLabel("文件目录", { exact: true }).selectOption("2");
  await range.selectOption("one");
  assert.equal(
    await range.locator("option:checked").innerText(),
    mock ? "第 2 套" : "第 2 章",
  );
  const action = zipButton(2, mock);
  await action.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(out, mock ? "mock-02-pack.png" : "notes-02-pack.png"),
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (mock) {
    const count = downloads.length;
    // Fail after the paper was read. A retry must only repeat local packing.
    await page.route(
      (url) =>
        url.pathname.endsWith("/v2/exams") &&
        url.searchParams.get("part") === "sheet" &&
        url.searchParams.get("book") === "2",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "UNAVAILABLE" } },
        }),
      { times: 1 },
    );
    await action.click();
    await files
      .getByRole("alert")
      .filter({ hasText: "文件没有打包完成" })
      .waitFor();
    assert.equal(downloads.length, count);
    await saveZip(true, false, true, true);
  } else await saveZip(false, false, true);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await item(2).getAttribute("aria-current"), "true");
  await range.selectOption("all");
  assert.equal(writes, posts, "Downloads must never enqueue generation");
  assert.equal(sends(), before, "No provider calls while packing or retrying");
}

async function checkOwnerChange(id) {
  // Simulate a session change on the final pre-save read after rendering.
  const count = downloads.length,
    posts = writes,
    before = sends();
  let checked = false;
  await range.selectOption("one");
  await page.route(
    (url) =>
      url.pathname.endsWith("/v2/exams") &&
      url.searchParams.get("id") === id &&
      !url.searchParams.has("part"),
    async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      checked = data.batch?.id === id;
      await route.fulfill({
        response,
        json: { ...data, owner: "synthetic-different-owner" },
      });
    },
    { times: 1 },
  );
  await zipButton(2).click();
  await files.getByRole("alert").waitFor({ timeout: 90000 });
  assert.ok(checked, "Final account check must precede ZIP delivery");
  assert.equal(
    downloads.length,
    count,
    "A stale session must not receive an archive",
  );
  assert.equal(writes, posts);
  assert.equal(sends(), before);
}
async function mobile(name) {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 810 });
    await page.waitForTimeout(220);
    if (name === "selection" || name === "blueprint") {
      const target = page.locator(".exam-actions button");
      await target.scrollIntoViewIfNeeded();
      await target.click({ trial: true, timeout: 3000 });
      const box = await target.boundingBox();
      assert.ok(
        box.y + box.height <= 810 - 55,
        "Primary action clear of dock " + name,
      );
    }
    await page.screenshot({
      path: path.join(out, name + "-" + width + ".png"),
    });
    if (await view.isVisible()) {
      await view.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(out, name + "-detail-" + width + ".png"),
      });
    }
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      "No overflow " + name + " " + width,
    );
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}
let failed = true;
const trace = [];
const submissions = [];
page.on("request", (request) => {
  if (request.method() !== "POST" || !request.url().includes("/v2/exams"))
    return;
  writes++;
  const cmd = request.postDataJSON();
  if (cmd.action === "confirm") submissions.push(cmd.plan.topics);
});
page.on("response", async (r) => {
  if (r.url().includes("/v2/exams")) {
    const body = await r.json().catch(() => ({}));
    const b = body.batch;
    trace.push({
      status: r.status(),
      state: b?.state,
      failure: b?.failure,
      action:
        r.request().method() === "POST"
          ? r.request().postDataJSON().action
          : "read",
      id: b?.id,
      progress: b?.progress,
    });
  }
});
page.on("pageerror", (err) => console.error("pageerror", err.message));
try {
  await f.login(page);
  const seed = await f.seedLearning(page.context());
  await page.goto(f.url + "/");
  await page
    .locator(
      ".studio-nav-tab[aria-label='课程与资料']:visible, a.nav-item[href='/courses']:visible",
    )
    .first()
    .click();
  await button("备考").click();
  await page.waitForURL(/\/exams/);
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("预览").click();
  await page
    .getByText(/Opportunity cost is the value/)
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(
    await page.getByRole("heading", { name: "备考 · 讲义与模拟卷", exact: true }).count(),
    1,
  );
  await snap("selection");
  await mobile("selection");
  await page.getByLabel("末页").fill("8");
  await page.getByLabel("末页").blur();
  await page
    .locator(".exam-range")
    .getByRole("alert")
    .filter({ hasText: /仅有 1 页/ })
    .waitFor();
  assert.equal(await button("分析所选资料").isDisabled(), true);
  assert.equal(writes, 0, "Out of range selections must not reach the server");
  await button("全选页面").click();
  await button("自定义页码").click();
  assert.equal(await page.getByLabel("末页").inputValue(), "8");
  assert.ok(
    await page
      .getByLabel("起始页")
      .evaluate((el) => el === document.activeElement),
  );
  await page.getByLabel("末页").fill("");
  await button("分析所选资料").click();
  await button("确认生成 1 套").waitFor();
  await page.getByLabel("套数", { exact: true }).fill("2");
  await snap("blueprint");
  await mobile("blueprint");
  await page.setViewportSize({ width: 320, height: 810 });
  const input = page.getByLabel("补充主题");
  const manual = "Capacity and trade-offs · 产能";
  await input.evaluate((el) =>
    el.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  await input.click();
  await input.fill(manual);
  assert.ok(await button("确认生成 2 套").isDisabled());
  const geometry = await input.evaluate((el) => {
    const a = el.getBoundingClientRect(),
      b = document.querySelector("form .exam-actions").getBoundingClientRect();
    return {
      inputBottom: a.bottom,
      actionTop: b.top,
      visible: [a.top + 2, a.bottom - 2].every(
        (y) => document.elementFromPoint(a.x + 8, y) === el,
      ),
    };
  });
  assert.ok(
    geometry.visible && geometry.inputBottom < geometry.actionTop,
    JSON.stringify(geometry),
  );
  await page.screenshot({ path: path.join(out, "topic-entry-320.png") });
  await input.press("Enter");
  await page.getByRole("checkbox", { name: manual }).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.ok(await page.getByRole("checkbox", { name: manual }).isChecked());
  await input.press("Enter");
  await page.getByLabel("套数", { exact: true }).press("Enter");
  assert.equal(submissions.length, 0);
  console.log(
    "320px, draft + Enter + empty Enter + count Enter",
    geometry,
    "generation requests",
    submissions.length,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await button("确认生成 2 套").click();
  await preview("试卷");
  await button("修正第 1 题并继续").waitFor();
  assert.equal(await button("停止生成").count(), 0);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].filter((t) => t === manual).length, 1);
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  await snap("failure");
  await page.reload();
  await page.locator(".exam-history").first().click();
  await preview("试卷");
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  await closePreview();
  await button("修正第 1 题并继续").click();
  await page.locator(".exam-progress[data-complete]").waitFor();
  const id = trace.find((t) => t.state === "confirm").id;
  const batch = (await (await exam("?id=" + id)).json()).batch;
  assert.equal(batch.done, 2);
  assert.equal(batch.progress, 4);
  assert.equal(batch.state, "complete");
  for (const part of ["paper", "sheet"]) {
    const r = await exam("?id=" + id + "&book=1&part=" + part);
    assert.equal(r.status(), 200);
    assert.doesNotMatch(
      await r.text(),
      /"(?:steps|correct|review|answer|refs)"|分子分母/,
    );
  }
  assert.equal(await button("预览分步答案").count(), 0);
  assert.equal(await button("预览中文复盘").count(), 0);
  await preview("试卷");
  await snap("paper");
  await mobile("paper");
  await pdf("paper");
  await preview("答题卡");
  await page.locator(".exam-lines").first().waitFor();
  await pdf("sheet");
  await preview("分步答案");
  await view
    .getByText(/Read both intercepts/)
    .first()
    .waitFor();
  assert.equal(await view.locator(".study-math-fallback").count(), 0);
  assert.ok((await view.locator(".katex").count()) >= 2);
  assert.equal(await view.locator("figure svg").count(), 1);
  await mobile("key");
  await pdf("key");
  await preview("中文复盘");
  await view
    .getByText(/分子分母/)
    .first()
    .waitFor();
  await pdf("review");
  await preview("公式表");
  await view.getByText(/Slope/).first().waitFor();
  await pdf("formula");
  await checkDownloads(true);
  await preview("试卷");
  await view.getByText(/craft fair/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("paper2");
  await preview("答题卡");
  await view.locator(".exam-lines").first().waitFor();
  await pdf("sheet2");
  await preview("分步答案");
  await view
    .getByText(/Read both intercepts/)
    .first()
    .waitFor();
  await pdf("key2");
  await preview("中文复盘");
  await view
    .getByText(/分子分母/)
    .first()
    .waitFor();
  await pdf("review2");
  await preview("公式表");
  await view.getByText(/Slope/).first().waitFor();
  await pdf("formula2");
  await button("返回选材").click();
  await button("考前讲义").click();
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").click();
  await button("确认生成 2 章").click();
  await preview("讲义");
  await view.getByText(/机会成本取决于/).waitFor();
  assert.equal(await view.locator('a[href="#exam-source-1"]').count(), 1);
  assert.equal((await view.innerText()).split(seed.filename).length - 1, 1);
  await view.getByText(/缺少可变成本的资料/).waitFor();
  await view.getByText(/样题未指定难度/).waitFor();
  await page.locator(".exam-progress[data-complete]").waitFor();
  await button("展开全部答案与原文").click();
  assert.ok(
    await view.locator(".notes-questions li .notes-detail").first().isVisible(),
  );
  assert.equal(
    await view.locator('.notes-reveal[aria-expanded="false"]').count(),
    0,
  );
  await button("收起全部").click();
  assert.equal(
    await view.locator('.notes-reveal[aria-expanded="true"]').count(),
    0,
  );
  await snap("notes");
  await mobile("notes");
  await pdf("notes");
  await preview("术语、公式与图表");
  await view
    .getByText(/第 2 章/)
    .first()
    .waitFor();
  assert.equal(await view.locator(".exam-index").count(), 2);
  await pdf("index");
  await preview("独立练习");
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("exercise");
  await preview("分步答案");
  await view
    .getByText(/错因复盘/)
    .first()
    .waitFor();
  await pdf("solution");
  await checkDownloads(false);
  // Replay a chapter where the two warnings have exactly the same text.
  await page.route(
    (url) =>
      url.pathname.endsWith("/v2/exams") &&
      url.searchParams.get("part") === "notes",
    async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.reading.chapter.gaps = "样题未指定难度，建议先按基础与进阶分配。";
      await route.fulfill({ response, json: data });
    },
    { times: 1 },
  );
  await preview("讲义");
  await view.getByText(/直线边界的斜率不随产量变化/).waitFor();
  const checks = view.locator(".notes-questions > li");
  assert.ok(await checks.count());
  const answers = view.locator(
    ".notes-reader > section:last-child .notes-answer",
  );
  assert.equal(await answers.count(), await checks.count());
  const details = answers.first().locator(".notes-detail");
  assert.equal(await details.isVisible(), false);
  await answers.first().getByRole("button").click();
  assert.equal(await details.isVisible(), true);
  assert.equal((await view.innerText()).split("样题未指定难度").length - 1, 1);
  await view.getByText(/资料未说明，请先核实/).waitFor();
  await pdf("notes2");
  await preview("独立练习");
  await view.getByText(/festival/).waitFor();
  await pdf("exercise2");
  await preview("分步答案");
  await view
    .getByText(/分子分母/)
    .first()
    .waitFor();
  await pdf("solution2");
  await page.reload();
  await button("考试库").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /模拟试卷/ })
    .click();
  await preview("试卷");
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("paper-refresh");
  await savePdf(button("下载试卷 PDF"), "paper-direct-refresh");
  await checkOwnerChange(id);
  const beforeFault = sends();
  await button("返回选材").click();
  await page.setViewportSize({ width: 320, height: 810 });
  await button("模拟试卷").click();
  await button("分析所选资料").click();
  await page.getByLabel("套数", { exact: true }).fill("1");
  await page.getByLabel("难度", { exact: true }).first().fill("模拟服务中断");
  await button("确认生成 1 套").click();
  await button("查看进度").waitFor();
  assert.equal(await button("只重试第 1 步").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: /从第 .*步继续/ }).count(),
    0,
  );
  const check = page.waitForResponse(
    (r) =>
      r.url().endsWith("/v2/exams") &&
      r.request().postDataJSON()?.action === "recover",
  );
  await button("查看进度").click();
  const uncertain = (await (await check).json()).batch;
  assert.equal(uncertain.state, "uncertain");
  assert.equal(await button("停止生成").count(), 0);
  assert.equal(
    (
      await exam("", {
        id: uncertain.id,
        revision: uncertain.revision,
        action: "retry",
      })
    ).status(),
    409,
  );
  await button("结束等待并保留已有内容").click();
  await page
    .locator(".exam-progress")
    .getByText("已停止", { exact: true })
    .waitFor();
  assert.equal(sends(), beforeFault + 2);
  await page.setViewportSize({ width: 1280, height: 900 });
  const bob = await browser.newPage();
  await f.login(bob, "native_bob");
  for (const q of [
    "?id=" + id,
    "?id=" + id + "&book=1&part=key",
    "?courseId=" + batch.input.courseId + "&preview=" + seed.materialVersionId,
  ]) {
    assert.ok(
      [403, 404].includes((await exam(q, undefined, bob.context())).status()),
    );
  }
  const create = {
    id: crypto.randomUUID(),
    action: "create",
    input: batch.input,
  };
  assert.ok(
    [403, 404].includes((await exam("", create, bob.context())).status()),
  );
  assert.equal(
    (
      await exam(
        "",
        { id, revision: batch.revision, action: "cancel" },
        bob.context(),
      )
    ).status(),
    404,
  );
  for (const headers of [
    { "X-Workbench-CSRF": "invalid" },
    { Origin: "https://invalid.example" },
  ]) {
    const denied = await f.api(page.context(), "/api/local/v2/exams", create, {
      headers,
    });
    assert.equal(denied.status(), 403);
  }
  const same = await Promise.all([exam("", create), exam("", create)]);
  const [a, b] = await Promise.all(
    same.map(async (r) => (await r.json()).batch),
  );
  assert.equal(a.revision, b.revision);
  const before = sends();
  const cmd = { id: a.id, revision: a.revision, action: "advance" };
  await Promise.all([exam("", cmd), exam("", cmd)]);
  await exam("", cmd);
  assert.equal(sends(), before + 1);
  const current = (await (await exam("?id=" + a.id)).json()).batch;
  assert.equal(current.state, "confirm");
  const confirmed = (
    await (
      await exam("", {
        id: a.id,
        action: "confirm",
        revision: current.revision,
        count: 2,
        plan: current.plan,
      })
    ).json()
  ).batch;
  let stop = confirmed;
  for (let i = 0; i < 2; i++)
    stop = (
      await (
        await exam("", { id: a.id, action: "advance", revision: stop.revision })
      ).json()
    ).batch;
  assert.equal(stop.done, 1);
  const inFlight = exam("", {
    id: a.id,
    action: "advance",
    revision: stop.revision,
  });
  await new Promise((r) => setTimeout(r, 450));
  const running = (await (await exam("?id=" + a.id)).json()).batch;
  const cancelled = (
    await (
      await exam("", { id: a.id, action: "cancel", revision: running.revision })
    ).json()
  ).batch;
  assert.equal(cancelled.state, "cancelled");
  assert.equal((await (await inFlight).json()).batch.state, "cancelled");
  assert.equal(
    (await exam("?id=" + a.id + "&book=1&part=paper")).status(),
    200,
  );
  assert.equal(
    (await exam("?id=" + a.id + "&book=2&part=paper")).status(),
    404,
  );
  const lifecycle = async (action) => {
    const materialVersionId = seed.materialVersionId;
    const { lifecycle } = await (
      await f.api(
        page.context(),
        "/api/local/v2/materials/lifecycle?materialVersionId=" +
          materialVersionId,
      )
    ).json();
    const r = await f.api(page.context(), "/api/local/v2/materials/" + action, {
      materialVersionId,
      expectedRevision: lifecycle.revision,
      operationId: crypto.randomUUID(),
    });
    assert.equal(r.status(), 200, await r.text());
  };
  const original = "?id=" + id + "&book=1&part=paper";
  const saved = await (await exam(original)).text();
  await lifecycle("withdraw");
  assert.equal((await exam(original)).status(), 403);
  await page.reload();
  await page
    .locator(".exam-history")
    .filter({ hasText: "2/2" })
    .filter({ hasText: "模拟试卷" })
    .first()
    .click();
  await button("查看课程资料").waitFor();
  assert.ok(
    (await page.locator(".exam-warning").innerText()).includes(seed.filename),
  );
  await lifecycle("restore");
  assert.deepEqual(await (await exam(original)).json(), JSON.parse(saved));
  console.log(
    "Exam native UI + worker passed",
    sends(),
    "synthetic exam calls",
  );
  failed = false;
} finally {
  if (failed) {
    console.error(trace);
    console.error((await page.locator("body").innerText()).slice(-1150));
    await snap("error");
    console.error(
      fs.readFileSync(path.join(f.temp, "worker.log"), "utf8").slice(-2300),
    );
  }
  await browser.close();
  await f.close({ failed });
}
