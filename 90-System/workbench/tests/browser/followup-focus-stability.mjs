// Real followup component with synthetic sessions and local responses only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "followup-focus-stability-"));
const owner = "11111111-1111-4111-8111-111111111111",
  sid = "22222222-2222-4222-8222-222222222222",
  parent = "33333333-3333-4333-8333-333333333333",
  aid = "44444444-4444-4444-8444-444444444444",
  mid = "55555555-5555-4555-8555-555555555555",
  set = "66666666-6666-4666-8666-666666666666",
  sid2 = "88888888-8888-4888-8888-888888888888",
  mid2 = "99999999-9999-4999-8999-999999999999";
const principal = {
  contractVersion: "unnc-stage2-v1",
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "test-1",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const session = {
  ownerId: owner,
  sessionId: sid,
  revision: "77777777-7777-4777-8777-777777777777",
  mode: "drill",
  source: {
    selection: {
      materialVersionId: mid,
      setId: set,
      setRevision: "one",
      questionIds: ["Q1"],
    },
    questions: [
      {
        questionId: "Q1",
        prompt: "Synthetic",
        sources: [{ page: 1, excerptHash: "a".repeat(64) }],
      },
    ],
    fingerprint: "b".repeat(64),
  },
  guided: {
    basis: { sessionId: parent, answerId: aid },
    questionId: "Q1",
    prompt: "Synthetic followup",
    state: "answering",
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: "2026-10-28T10:00:00.000Z",
  updatedAt: "2026-10-28T10:00:00.000Z",
  archivedAt: null,
  retentionUntil: null,
};
const source = `import {useState} from 'react';import {createRoot} from 'react-dom/client';import {NativeFollowupPanel} from './app/learning/NativeFollowupPanel';function App(){const [route,setRoute]=useState({id:'${sid}',mid:'${mid}'});window.switchCourse=()=>setRoute({id:'${sid2}',mid:'${mid2}'});return <NativeFollowupPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' mode='synthetic' active practiceSessionId={route.id} materialVersionId={route.mid}/>;}createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  stdin: { contents: source, resolveDir: app, loader: "tsx" },
  outfile: dir + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".css": "css" },
});
const uncertainPosts = [];
let retryResponseSent = false;
const canonical = (value) =>
  JSON.stringify(value, function (_key, item) {
    return item && !Array.isArray(item) && typeof item === "object"
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item;
  });
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  if (url.pathname === "/app.js") {
    response.setHeader("Content-Type", "text/javascript; charset=utf-8");
    return response.end(fs.readFileSync(dir + "/app.js"));
  }
  if (url.pathname.startsWith("/api/")) {
    response.setHeader("Content-Type", "application/json");
    const send = (x) =>
      response.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...x }));
    if (
      request.method === "POST" &&
      request.headers["x-test-scenario"] === "uncertain-save"
    ) {
      const parts = [];
      for await (const part of request) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts).toString());
      delete body.contractVersion;
      uncertainPosts.push({ route: url.pathname.split("/").at(-1), body });
      if (uncertainPosts.length === 1) {
        response.statusCode = 503;
        return send({
          error: {
            code: "UNAVAILABLE",
            retryable: true,
            requestId: randomUUID(),
          },
        });
      }
      const saved = {
        ...session,
        revision: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        answers: [
          {
            answerId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            questionId: "Q1",
            text: body.answer,
            savedAt: "2026-10-28T10:00:00.000Z",
            grade: null,
          },
        ],
      };
      return setTimeout(() => {
        retryResponseSent = true;
        send({
          session: saved,
          receipt: {
            status: "saved",
            operationId: body.operationId,
            requestHash: createHash("sha256")
              .update(canonical(body))
              .digest("hex"),
            sessionId: sid,
            revision: saved.revision,
          },
        });
      }, 1200);
    }
    if (url.pathname.endsWith("/session")) {
      const isParent = url.searchParams.get("sessionId") === parent;
      const delay = isParent
        ? 1600
        : request.headers["x-slow-session"]
          ? 1200
          : 100;
      return setTimeout(
        () =>
          send({
            session: isParent
              ? {
                  ...session,
                  sessionId: parent,
                  mode: "recall",
                  guided: undefined,
                }
              : url.searchParams.get("sessionId") === sid2
                ? {
                    ...session,
                    sessionId: sid2,
                    source: {
                      ...session.source,
                      selection: {
                        ...session.source.selection,
                        materialVersionId: mid2,
                      },
                    },
                  }
                : session,
          }),
        delay,
      );
    }
    if (url.pathname.endsWith("/followup-context"))
      return send({ context: null });
    if (url.pathname.endsWith("/followups"))
      return send({
        candidates: [],
        ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
      });
    if (url.pathname.endsWith("/history"))
      return send({
        history: [],
        ...(url.searchParams.has("followupPage") ? { nextCursor: null } : {}),
      });
    return send({});
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    '<meta name="viewport" content="width=device-width"><style>body{margin:0} #spacer{height:1200px} #tail{height:1600px}</style><button id="outside" style="position:fixed;top:0" onpointerdown="event.stopPropagation()" onkeydown="event.stopPropagation()">其他操作</button><div id="spacer"></div><main class="paper-workbench" id="root"></main><div id="tail"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  headless: true,
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});
function seedDrafts({ owner, sid, sid2, origin }) {
  // Playwright also evaluates init scripts on about:blank, whose opaque origin
  // does not allow sessionStorage. Seed only the local test server's origin.
  if (location.origin !== origin) return;
  sessionStorage.setItem(
    `learning:followup-draft:${owner}:${sid}`,
    JSON.stringify({
      text: "Synthetic unsaved draft",
      scroll: 150,
      updatedAt: Date.now(),
    }),
  );
  sessionStorage.setItem(
    `learning:followup-draft:${owner}:${sid2}`,
    JSON.stringify({
      text: "Second synthetic draft",
      scroll: 350,
      updatedAt: Date.now(),
    }),
  );
}
const fixtureOrigin = `http://127.0.0.1:${server.address().port}`;
const fixtureDrafts = { owner, sid, sid2, origin: fixtureOrigin };
async function open(t, slow = false, scenario = "") {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: {
      ...(slow ? { "x-slow-session": "yes" } : {}),
      ...(scenario ? { "x-test-scenario": scenario } : {}),
    },
  });
  t.after(() => context.close());
  await context.addInitScript(seedDrafts, fixtureDrafts);
  const page = await context.newPage();
  await page.goto(fixtureOrigin);
  return page;
}
test("draft setup skips opaque pages and seeds the intended HTTP origin", async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const errors = [];
  context.on("page", (page) =>
    page.on("pageerror", (error) => errors.push(error.message)),
  );
  await context.addInitScript(seedDrafts, fixtureDrafts);
  const page = await context.newPage();
  await page.goto("about:blank");
  await page.goto(fixtureOrigin);
  assert.equal(await page.evaluate(() => document.characterSet), "UTF-8");
  assert.equal(await page.locator("#outside").innerText(), "其他操作");
  const drafts = await page.evaluate(
    ({ owner, sid, sid2 }) => [
      JSON.parse(
        sessionStorage.getItem(`learning:followup-draft:${owner}:${sid}`),
      ),
      JSON.parse(
        sessionStorage.getItem(`learning:followup-draft:${owner}:${sid2}`),
      ),
    ],
    fixtureDrafts,
  );
  assert.deepEqual(
    drafts.map((draft) => [draft.text, draft.scroll]),
    [
      ["Synthetic unsaved draft", 150],
      ["Second synthetic draft", 350],
    ],
  );
  assert.deepEqual(errors, []);
});
test("uncertain save pauses and resumes with the original operation and without stealing later input", async (t) => {
  uncertainPosts.length = 0;
  retryResponseSent = false;
  const page = await open(t, false, "uncertain-save");
  const input = page.getByRole("textbox", { name: "我的作答" });
  await input.waitFor();
  const draft = "合成追问答案：先说明条件，再解释原因。";
  await input.fill(draft);
  await page.getByRole("button", { name: "提交并检查", exact: true }).click();
  const retry = page.getByRole("button", {
    name: "确认上次保存结果",
    exact: true,
  });
  await retry.waitFor();
  assert.equal(await input.inputValue(), draft);
  assert.equal(uncertainPosts.length, 1);
  assert.equal(uncertainPosts[0].route, "answer");
  await page.getByRole("button", { name: "返回追问准备", exact: true }).click();
  assert.equal(await input.inputValue(), draft);
  await page
    .getByRole("button", { name: "继续查看本轮追问", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      document.activeElement?.tagName === "H2" &&
      document.activeElement.textContent?.includes("当前小问题"),
  );
  assert.equal(await input.inputValue(), draft);
  await retry.click();
  await page.evaluate(() => {
    const editor = document.createElement("textarea");
    editor.id = "independent-editor";
    editor.style.cssText = "position:fixed;top:0;right:0";
    document.body.append(editor);
    editor.focus({ preventScroll: true });
  });
  await page.locator("#independent-editor").fill("合成的其他输入");
  const beforeWheel = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(
    (previous) => scrollY < previous - 10,
    beforeWheel,
  );
  const before = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  assert.equal(uncertainPosts.length, 2, "original operation has been retried");
  assert.equal(
    retryResponseSent,
    false,
    "retry remains pending while the user scrolls and types",
  );
  await retry.waitFor({ state: "detached" });
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.evaluate(() => ({
      y: scrollY,
      active: document.activeElement.id,
    })),
    before,
  );
  assert.equal(
    await page.locator("#independent-editor").inputValue(),
    "合成的其他输入",
  );
  assert.equal(uncertainPosts.length, 2);
  assert.deepEqual(uncertainPosts[1], uncertainPosts[0]);
  assert.equal(await page.getByText(draft, { exact: true }).count(), 1);
  assert.equal(
    uncertainPosts.some((post) => post.route === "grade"),
    false,
  );
  console.log(
    "uncertain save evidence",
    JSON.stringify({
      operationId: uncertainPosts[0].body.operationId,
      posts: uncertainPosts.map((post) => post.route),
      beforeWheel,
      before,
      after: await page.evaluate(() => ({
        y: scrollY,
        active: document.activeElement.id,
      })),
    }),
  );
});
test("switching courses isolates pending position recovery", async (t) => {
  const page = await open(t);
  await page.getByLabel("我的作答").waitFor();
  assert.equal(
    await page.getByLabel("我的作答").inputValue(),
    "Synthetic unsaved draft",
  );
  await page.locator("#outside").click();
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => scrollY >= 690);
  await page.evaluate(() => window.switchCourse());
  await page.waitForFunction(
    () =>
      document.querySelector("textarea")?.value === "Second synthetic draft",
  );
  await page
    .getByText("指定原作答或反馈当前不可用，未创建或改开其他题。")
    .waitFor();
  await page.waitForFunction(() => Math.abs(scrollY - 350) < 2);
  assert.equal(
    await page.getByLabel("我的作答").inputValue(),
    "Second synthetic draft",
  );
});
test("scroll delivered after switching courses cancels the new position restore", async (t) => {
  const page = await open(t);
  await page.getByLabel("我的作答").waitFor();
  await page.locator("#outside").click();
  await page.evaluate(() => window.switchCourse());
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => scrollY >= 690);
  const before = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  await page.waitForFunction(
    () =>
      document.querySelector("textarea")?.value === "Second synthetic draft",
  );
  await page
    .getByText("指定原作答或反馈当前不可用，未创建或改开其他题。")
    .waitFor();
  await page.waitForTimeout(200);
  assert.deepEqual(
    await page.evaluate(() => ({
      y: scrollY,
      active: document.activeElement.id,
    })),
    before,
  );
  assert.equal(
    await page.getByLabel("我的作答").inputValue(),
    "Second synthetic draft",
  );
});
test("scroll during delayed context read prevents late draft position restore", async (t) => {
  const page = await open(t);
  await page.getByText("已恢复本标签页草稿，请核对后保存到云端。").waitFor();
  await page.locator("#outside").click();
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(100);
  const before = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  await page
    .getByText("指定原作答或反馈当前不可用，未创建或改开其他题。")
    .waitFor();
  await page.waitForTimeout(150);
  assert.deepEqual(
    await page.evaluate(() => ({
      y: scrollY,
      active: document.activeElement.id,
    })),
    before,
  );
  assert.equal(
    await page.getByLabel("我的作答").inputValue(),
    "Synthetic unsaved draft",
  );
});
test("without interaction the saved draft position still restores", async (t) => {
  const page = await open(t);
  await page
    .getByText("指定原作答或反馈当前不可用，未创建或改开其他题。")
    .waitFor();
  await page.waitForFunction(() => Math.abs(scrollY - 150) < 2);
  assert.equal(
    await page.getByLabel("我的作答").inputValue(),
    "Synthetic unsaved draft",
  );
});
for (const action of ["pointer", "keyboard"])
  test(`late session read respects ${action} stopped from bubbling`, async (t) => {
    const page = await open(t, true);
    if (action === "pointer") await page.locator("#outside").click();
    else {
      await page.locator("#outside").focus();
      await page.keyboard.press("a");
    }
    await page.getByText("已恢复本标签页草稿，请核对后保存到云端。").waitFor();
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "outside",
    );
    await page
      .getByText("指定原作答或反馈当前不可用，未创建或改开其他题。")
      .waitFor();
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.equal(
      await page.getByLabel("我的作答").inputValue(),
      "Synthetic unsaved draft",
    );
  });
