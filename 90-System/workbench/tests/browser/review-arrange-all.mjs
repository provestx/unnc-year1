// Synthetic local service. One answer is visible, two eligible answers are off-page.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const accountId = randomUUID(),
  sessionId = randomUUID(),
  materialVersionId = randomUUID();
const answers = Array.from({ length: 6 }, (_, i) => ({
  answerId: randomUUID(),
  questionId: "Q" + i,
}));
const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const { outputFiles } = await build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';
    import {useState} from 'react';
    import {ReviewOverview} from './app/learning/ReviewSchedule';
    const answers=${JSON.stringify(answers)};
    if(location.search==="?correct")for(const a of answers){a.condition="independent";a.grade={verdict:"correct"}}
    else if(location.search && location.search!=="?pending")for(const a of answers)a.kind="dont_know";
    function App(){
      const [revision,refresh]=useState(0);
      return <ReviewOverview accountId="${accountId}" sessionId="${sessionId}" materialVersionId="${materialVersionId}" csrfToken="test"
        rows={[{answer:answers[0],failed:false,index:0}]} allAnswers={answers}
        questionIds={answers.map(a=>a.questionId)} revision={"report:"+revision} onScheduled={()=>refresh(n=>n+1)} onOpen={()=>{}} />
    } createRoot(document.getElementById('root')).render(<App/>);`,
    resolveDir: root,
    loader: "tsx",
  },
  alias: { "@": root },
  bundle: true,
  write: false,
  platform: "browser",
  jsx: "automatic",
  outfile: "test.js",
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const posts = [],
    saved = new Set();
  let reject = true;
  let grading = "pending";
  const groups = new Map();
  const receipts = new Map();
  let lost = false,
    competing = false;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div><script src="/test.js"></script>',
      });
    if (path === "/test.js")
      return route.fulfill({
        contentType: "application/javascript",
        body: outputFiles.find((o) => o.path.endsWith(".js")).text,
      });
    const json = (json, status = 200) => route.fulfill({ json, status });
    const contractVersion = "unnc-stage2-v1";
    if (path.endsWith("/me"))
      return json({
        contractVersion,
        kind: "account",
        accountId,
        dataOwner: accountId,
      });
    if (path.endsWith("/review-arrangement-receipt")) {
      const op = new URL(req.url()).searchParams.get("operationId");
      return json(receipts.get(op) ?? { saved: false });
    }
    if (path.endsWith("/review-results"))
      return json({
        results: answers.map(({ answerId }, index) => ({
          state:
            grading === "pending" || (grading === "mixed" && index === 2)
              ? "pending"
              : "ready",
          answerId,
          date,
          reason: "Synthetic",
          scheduled: index === 1 || saved.has(answerId),
          scheduledDate: saved.has(answerId) ? date : undefined,
          shortReviewId: groups.get(answerId),
          legacyStatus: index === 3 ? "uncertain" : undefined,
        })),
      });
    if (path.endsWith("/arrange-review")) {
      const body = req.postDataJSON();
      posts.push(body);
      if (reject && posts.length === 2) {
        reject = false;
        return json(
          {
            contractVersion,
            error: {
              code: "INVALID_INPUT",
              retryable: false,
              requestId: randomUUID(),
            },
          },
          400,
        );
      }
      saved.add(body.answerId);
      if (!competing && body.shortReviewId)
        groups.set(body.answerId, body.shortReviewId);
      const task = {
        id: "site_" + body.operationId,
        pageId: "site_" + body.operationId,
        title: "Synthetic",
        completed: false,
        archived: false,
        due: date,
        version: "v1",
        savedAt: new Date().toISOString(),
        reviewLink: {
          sessionId,
          answerId: body.answerId,
          materialVersionId,
          shortReviewId: groups.get(body.answerId),
        },
      };
      const receipt = {
        saved: true,
        operationId: body.operationId,
        committedTask: task,
        task,
      };
      receipts.set(body.operationId, receipt);
      if (lost) {
        lost = false;
        return route.abort();
      }
      return json(receipt);
    }
    return route.abort();
  });
  await page.goto("http://127.0.0.1/?pending");
  const waiting = page.getByRole("button", {
    name: "安排下次复测",
    exact: true,
  });
  await waiting.waitFor();
  assert.ok(await waiting.isDisabled());
  await page.getByText(/出分后自动生成复测建议/).waitFor();
  assert.equal(await page.locator(".review-arrange-all").count(), 0);
  grading = "correct";
  await page.goto("http://127.0.0.1/?correct");
  const arrange = page.getByRole("button", { name: /^安排本轮剩余 \d+ 题$/ });
  await arrange.waitFor();
  assert.equal(await page.locator(".short-review-start").count(), 0);
  assert.equal(posts.length, 0);
  console.log(
    "PASS pending grades defer review, fully correct answers hide short review without writes",
  );
  grading = "mixed";
  await page.goto("http://127.0.0.1/");
  await arrange.waitFor();
  await arrange.evaluate((b) => {
    b.click();
    b.click();
  });
  await page.getByText(/安排已暂停.*1\/3/).waitFor();
  assert.deepEqual(
    posts.map((p) => p.answerId),
    [0, 4].map((i) => answers[i].answerId),
  );
  await arrange.click();
  await page.getByText(/已安排全部复习.*2\/2/).waitFor();
  assert.deepEqual(
    posts.map((p) => p.answerId),
    [0, 4, 4, 5].map((i) => answers[i].answerId),
  );
  assert.equal(posts[1].operationId, posts[2].operationId);
  assert.equal(await arrange.count(), 0);
  console.log(
    "PASS batch review with pagination, duplicate clicks, rejection and resume",
  );
  for (const scenario of ["lost", "rejected", "other-tab"]) {
    saved.clear();
    groups.clear();
    receipts.clear();
    posts.length = 0;
    reject = scenario === "rejected";
    lost = scenario === "lost";
    competing = scenario === "other-tab";
    await page.goto("http://127.0.0.1/?" + scenario);
    const short = page.locator(".short-review-box");
    await short.locator(".short-review-start").click();
    if (competing) {
      await page.getByRole("button", { name: "查看新建议" }).waitFor();
      assert.equal(posts.length, 1);
      assert.equal(await short.count(), 0);
      continue;
    }
    const retry = short.getByRole("button", { name: /继续安排.*1 题/ });
    await retry.waitFor();
    await page.reload();
    await retry.waitFor();
    assert.deepEqual(
      posts.map((p) => p.answerId),
      (scenario === "rejected" ? [0, 4] : [0]).map((i) => answers[i].answerId),
    );
    assert.match(await short.innerText(), /第 5 题/);
    assert.doesNotMatch(await short.innerText(), /第 6 题/);
    await retry.click();
    await page.getByText(/已安排短复测.*2\/2/).waitFor();
    assert.deepEqual([...saved], [answers[0].answerId, answers[4].answerId]);
    assert.ok(posts.every((p) => p.shortReviewId === answers[0].answerId));
    if (scenario === "rejected")
      assert.equal(posts[1].operationId, posts[2].operationId);
    // Reload the confirmed view before moving to an unrelated scenario.
    await page.waitForFunction(
      () =>
        !Object.keys(sessionStorage).some((k) => k.startsWith("short-review:")),
    );
  }
  console.log(
    "PASS short review preserves exact selection across receipt loss and reload, stops on competing task",
  );
} finally {
  await browser.close();
}
