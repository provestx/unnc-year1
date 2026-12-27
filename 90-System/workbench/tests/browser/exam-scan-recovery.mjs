// Actual local Worker, upload and coverage reads. Only the OCR request is
// interrupted. Reload may read progress, but must never start another scan.
import assert from "node:assert/strict";
import { kindedPdf } from "../fixtures/pdf-page-kinds.mjs";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({
  exams: true,
  emptyAccounts: ["native_alice"],
});
let browser;
try {
  browser = await launchBrowser();
  const page = await localPage(browser, {
    viewport: { width: 320, height: 720 },
    hasTouch: true,
    isMobile: true,
  });
  const session = await fixture.login(page);
  const context = page.context();
  const api = (route, input) =>
    fixture.api(context, "/api/local/v2/" + route, input);
  const term = { academicYear: "2026-2027", term: "semester_1" };
  const course = await api("courses", {
    operationId: crypto.randomUUID(),
    name: "Economics · 合成样例",
    code: "ECON",
    ...term,
  });
  assert.equal(course.status(), 200);
  const { courseId } = (await course.json()).course;
  const filename = "Mixed-pages.pdf";
  const bytes = kindedPdf(["text", "stroke", "vacuum", "image", "image"]);
  const upload = await context.request.post(
    fixture.url + "/api/local/v2/intake/upload",
    {
      headers: { "X-Workbench-CSRF": session.csrfToken, Origin: fixture.url },
      multipart: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        filename,
        file: {
          name: filename,
          mimeType: "application/pdf",
          buffer: Buffer.from(bytes),
        },
      },
    },
  );
  assert.ok(upload.ok());
  const { intakeId, revision } = await upload.json();
  const parsed = await api("intake/draft", {
    operationId: crypto.randomUUID(),
    intakeId,
    expectedRevision: revision,
  });
  assert.equal(parsed.status(), 200);
  const status = await parsed.json();
  const confirmed = await api("intake/confirm", {
    operationId: crypto.randomUUID(),
    intakeId,
    expectedRevision: status.revision,
    draftRevision: status.draft?.revision ?? status.revision,
    classification: {
      ...term,
      courseId,
      officialWeek: null,
      materialType: "lecture",
      title: "Mixed pages",
      confidence: "medium",
      evidence: [],
    },
    tasks: [],
  });
  assert.equal(confirmed.status(), 200);
  const { materialVersionId: versionId } = await confirmed.json();
  const button = (name) =>
    page
      .getByRole("button", { name, exact: typeof name === "string" })
      .filter({ visible: true })
      .first();
  const posts = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/local/v2/exams**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const item = request.postDataJSON();
      posts.push(item);
      if (item.action === "scan") return route.abort("failed");
    }
    return route.continue();
  });
  const region = page.getByRole("region", { name: "扫描页文字识别" });
  const progress = region.getByText("已处理 1 / 5 页", { exact: false });
  for (const allPages of [true, false]) {
    const before = posts.length;
    await page.goto(fixture.url + "/exams");
    await button("考前讲义").tap();
    await page.getByRole("checkbox", { name: /Mixed/ }).tap();
    if (allPages) await button("全选页面").tap();
    else {
      await page.getByLabel("起始页").fill("1");
      await page.getByLabel("末页").fill("5");
    }
    await button("分析范围与蓝图").tap();
    await progress.waitFor();
    assert.equal(posts.length, before + 1);
    const selected = posts.at(-1).input.sources[0];
    assert.equal(selected.versionId, versionId);
    assert.equal(Boolean(selected.allPages), allPages);
    assert.deepEqual(
      [selected.from, selected.to, selected.readableOnly],
      [1, 5, undefined],
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (allPages) {
      await button("识别所选页面文字").tap();
      await region.getByText(/识别暂时中断/).waitFor();
      assert.equal(posts.at(-1).action, "scan");
      const count = posts.length;
      await page.reload();
      await progress.waitFor();
      const resume = button("继续识别");
      await resume.waitFor();
      assert.equal(posts.length, count);
      assert.ok(await region.evaluate((el) => document.activeElement === el));
      const box = await resume.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 720);
      await button("调整页码").tap();
    }
  }
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/v2/exams") &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().action === "create",
  );
  await button(/仅用当前 1 页文字分析/).tap();
  const result = await response;
  assert.equal(result.status(), 200);
  assert.equal(
    result.request().postDataJSON().input.sources[0].readableOnly,
    true,
  );
  assert.equal((await result.json()).batch.sources[0].used, 1);
  assert.equal(posts.filter((item) => item.action === "scan").length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS mixed PDF selection, interrupted scan, read-only reload and explicit skip",
  );
} finally {
  await browser?.close();
  await fixture.close();
}
