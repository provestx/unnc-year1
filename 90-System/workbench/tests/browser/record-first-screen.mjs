// Native navigation and real component styles, synthetic history summaries.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({ exams: true });
const b = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const p = await b.newPage({
  viewport: { width: 390, height: 790 },
  isMobile: true,
  hasTouch: true,
});
p.setDefaultTimeout(13000);
let failed = true,
  reads = 0,
  writes = 0;
try {
  await f.login(p);
  const rows = Array.from({ length: 40 }, (_, i) => {
    const status = i < 7 ? "unknown" : i < 14 ? "awaiting_answers" : "graded";
    const time = new Date(Date.now() - i * 1200000).toISOString();
    return {
      sessionId: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      state: "active",
      createdAt: time,
      updatedAt: time,
      mode: "recall",
      summary: {
        materialVersionId: crypto.randomUUID(),
        materialTitle:
          i === 0
            ? "新加坡3ppt.pptx"
            : i === 1
              ? "经济学 · 市场均衡.pdf"
              : "课堂讲义 " + (40 - i) + ".pdf",
        status,
        answeredQuestions: status === "awaiting_answers" ? 1 : 3,
        gradedQuestions: status === "graded" ? 3 : 0,
        totalQuestions: 3,
        hasFeedback: status === "graded",
        sourceAvailable: true,
        readOnly: false,
        dontKnowQuestions: 0,
      },
    };
  });
  let ready = false;
  await p.route("**/learning/history*", async (route) => {
    const r = await route.fetch(),
      body = await r.json();
    reads++;
    if (ready) {
      Object.assign(rows[0].summary, {
        status: "graded",
        hasFeedback: true,
        gradedQuestions: 3,
      });
      rows[0].revision = crypto.randomUUID();
    }
    await route.fulfill({ response: r, json: { ...body, history: rows } });
  });
  p.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/learning/")) writes++;
  });
  await p.goto(f.url + "/history");
  const card = p.locator(".learning-history-card").first();
  await card.waitFor();
  for (const width of [390, 320, 430, 1280]) {
    await p.setViewportSize({ width, height: 790 });
    await p.waitForTimeout(300);
    const box = await card.boundingBox();
    console.log(width, box);
    await p.screenshot({ path: "/tmp/records-" + width + ".png" });
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    assert.ok(box.y < 350 && box.y + box.height < 710);
    assert.equal(await card.locator("progress").count(), 0);
  }
  ready = true;
  await card.getByText("已批改完成", { exact: true }).waitFor();
  assert.equal(writes, 0);
  assert.ok(reads >= 2);
  failed = false;
} finally {
  await b.close();
  await f.close({ failed });
}
