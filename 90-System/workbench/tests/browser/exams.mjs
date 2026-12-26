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
const pdf = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: path.join(out, name + "-print.pdf"),
    preferCSSPageSize: true,
  });
  const wait = page.waitForEvent("download");
  await button("下载 PDF").click();
  const download = await wait;
  await download.saveAs(path.join(out, name + ".pdf"));
  const data = fs.readFileSync(path.join(out, name + ".pdf"));
  assert.match(download.suggestedFilename(), /\p{Script=Han}.*\.pdf$/u);
  assert.match(download.suggestedFilename(), / /);
  assert.deepEqual(
    await page.evaluate((url) => window.pdfBlobs.get(url), download.url()),
    { size: data.length, type: "application/pdf" },
  );
  assert.equal(data.subarray(0, 5).toString(), "%PDF-");
  assert.equal(data.subarray(-6).toString().trim(), "%%EOF");
  assert.ok(data.length > 5000);
};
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
    .locator(".studio-nav-tab[aria-label='课程与资料']:visible")
    .click();
  await button("考试").click();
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
    await page.getByRole("heading", { name: "考试", exact: true }).count(),
    1,
  );
  await snap("selection");
  await mobile("selection");
  await page.getByLabel("末页").fill("8");
  await button("分析范围与蓝图").click();
  await button("调整页码").waitFor();
  assert.ok(
    (await page.locator(".exam-warning").innerText()).includes(seed.filename),
  );
  await button("调整页码").click();
  await page.getByLabel("末页").fill("");
  await button("分析范围与蓝图").click();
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
  await view.waitFor();
  await button("重试").waitFor();
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].filter((t) => t === manual).length, 1);
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  await snap("failure");
  await page.reload();
  await page.locator(".exam-history").first().click();
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  await button("重试").click();
  await page.getByText("已完成", { exact: true }).first().waitFor();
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
  await snap("paper");
  await mobile("paper");
  await pdf("paper");
  await button("答题卡").click();
  await page.locator(".exam-lines").first().waitFor();
  await pdf("sheet");
  await button("分步答案").click();
  await view
    .getByText(/Read both intercepts/)
    .first()
    .waitFor();
  assert.equal(await view.locator(".study-math-fallback").count(), 0);
  assert.ok((await view.locator(".katex").count()) >= 2);
  assert.equal(await view.locator("figure svg").count(), 1);
  await mobile("key");
  await pdf("key");
  await button("中文复盘").click();
  await view
    .getByText(/分子分母/)
    .first()
    .waitFor();
  await pdf("review");
  await button("公式表").click();
  await view.getByText(/Slope/).first().waitFor();
  await pdf("formula");
  await page.getByLabel("阅读目录").selectOption("2");
  await view.getByText(/craft fair/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("paper2");
  await button("答题卡").click();
  await view.locator(".exam-lines").first().waitFor();
  await pdf("sheet2");
  await button("分步答案").click();
  await view
    .getByText(/Read both intercepts/)
    .first()
    .waitFor();
  await pdf("key2");
  await button("中文复盘").click();
  await view
    .getByText(/分子分母/)
    .first()
    .waitFor();
  await pdf("review2");
  await button("公式表").click();
  await view.getByText(/Slope/).first().waitFor();
  await pdf("formula2");
  await button("返回选材").click();
  await button("考前讲义").click();
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析范围与蓝图").click();
  await button("确认生成 2 章").click();
  await view.getByText(/机会成本取决于/).waitFor();
  await page.getByText("已完成", { exact: true }).first().waitFor();
  await snap("notes");
  await mobile("notes");
  await pdf("notes");
  await button("公式与图表").click();
  await view
    .getByText(/第 2 章/)
    .first()
    .waitFor();
  assert.equal(await view.locator(".exam-index").count(), 2);
  await pdf("index");
  await button("独立练习").click();
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("exercise");
  await button("分步答案").click();
  await view
    .getByText(/错因复盘/)
    .first()
    .waitFor();
  await pdf("solution");
  await page.getByLabel("阅读目录").selectOption("2");
  await view.getByText(/直线边界/).waitFor();
  await pdf("notes2");
  await button("独立练习").click();
  await view.getByText(/festival/).waitFor();
  await pdf("exercise2");
  await button("分步答案").click();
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
  await view.getByText(/opportunity cost of one lamp/).waitFor();
  assert.equal(await view.getByText(/错因复盘/).count(), 0);
  await pdf("paper-refresh");
  const sends = () =>
    fs
      .readFileSync(path.join(f.temp, "worker.log"), "utf8")
      .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
  const beforeFault = sends();
  await button("返回选材").click();
  await page.setViewportSize({ width: 320, height: 810 });
  await button("分析范围与蓝图").click();
  await page.getByLabel("难度", { exact: true }).first().fill("模拟服务中断");
  await button("确认生成 1 套").click();
  await button("查看进度").waitFor();
  assert.equal(await button("重试").count(), 0);
  const check = page.waitForResponse(
    (r) =>
      r.url().endsWith("/v2/exams") &&
      r.request().postDataJSON()?.action === "recover",
  );
  await button("查看进度").click();
  assert.equal((await (await check).json()).batch.state, "uncertain");
  await button("停止生成").click();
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
