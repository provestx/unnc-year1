// Recall selection, exit, search, course changes, and the shared location.
// Synthetic loopback data only. No model calls and no production writes.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const accountId = "22222222-2222-4222-8222-222222222222";
const courseA = "33333333-3333-4333-8333-333333333333";
const courseB = "44444444-4444-4444-8444-444444444444";
const longId = "11111111-1111-4111-8111-111111111111";
const searchId = "22222222-2222-4222-8222-222222222222";
const sessionId = "55555555-5555-4555-8555-555555555555";
const longName = `${"政府干预讲义".repeat(8)}.pdf`;
const materials = [
  {
    materialVersionId: longId,
    filename: longName,
    displayName: longName,
    courseId: courseA,
  },
  {
    materialVersionId: searchId,
    filename: "唯一检索词.pdf",
    displayName: "唯一检索词.pdf",
    courseId: courseA,
  },
  ...Array.from({ length: 24 }, (_, index) => ({
    materialVersionId: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`,
    filename: `课件-${String(index + 1).padStart(2, "0")}.pdf`,
    displayName: `课件-${String(index + 1).padStart(2, "0")}.pdf`,
    courseId: index % 2 === 0 ? courseA : courseB,
  })),
].map((item) => ({
  ...item,
  committedAt: "2026-11-26T08:04:16.000Z",
  uploadedAt: "2026-11-26T08:04:16.000Z",
  originalId: "77777777-7777-4777-8777-777777777777",
  sourceReady: "questions",
}));
const courses = {
  contractVersion: "unnc-stage2-v1",
  courses: [
    {
      courseId: courseA,
      academicYear: "2026-2027",
      term: "semester_1",
      name: "测试",
      code: "TEST",
      aliases: [],
    },
    {
      courseId: courseB,
      academicYear: "2026-2027",
      term: "semester_1",
      name: "CCRT",
      code: "CCRT",
      aliases: [],
    },
  ],
};
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-recall-path-"));
const harness = `
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { useWorkbenchLocation } from ${JSON.stringify(path.join(app, "hooks/use-workbench-location.ts"))};
import { Stage2Workspace } from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
import ${JSON.stringify(path.join(app, "app/paper-workbench.css"))};
import ${JSON.stringify(path.join(app, "app/warm-study-atelier.css"))};
import ${JSON.stringify(path.join(app, "app/stage2-workspace.css"))};
import ${JSON.stringify(path.join(app, "app/practice-workspace.css"))};
import ${JSON.stringify(path.join(app, "app/sidebar-root-navigation.css"))};

window.__practiceDraft = false;
function protectedInput(transition) {
  if (!transition || transition.from.view !== "practice") return false;
  const { from, to } = transition;
  return (
    (to.view !== "practice" || from.mode !== to.mode || from.psid !== to.psid) &&
    window.__practiceDraft === true
  );
}
const principal = {
  kind: "account",
  accountId: ${JSON.stringify(accountId)},
  dataOwner: ${JSON.stringify(accountId)},
  username: "synthetic",
  role: "user",
  capabilities: ["own:uploads:write", "own:learning:write","own:learning:read"],
  grantRevision: "one",
};
const openedId = ${JSON.stringify(searchId)};

function App() {
  const { location, navigate } = useWorkbenchLocation(protectedInput);
  useEffect(() => {
    window.__leavePractice = () =>
      navigate({ view: "practice", mode: "recall", psid: "", mid: "" });
  }, [navigate]);
  const openPractice = (sessionId, mode, materialVersionId, _replace, _course, intent) => {
    if(intent==='understanding'){window.__askMaterial=materialVersionId;return;}
    navigate({
      view: "practice",
      mode: mode || "recall",
      psid: sessionId || "",
      mid: materialVersionId ?? "",
    });
  };
  return (
    <div className="paper-workbench">
      <nav className="studio-topbar" aria-label="书桌主导航">
        <div className="studio-topbar-inner">
          <div className="studio-nav-links">
            <button type="button" className="studio-nav-tab" onClick={() => navigate({ view: "today" })}>今天</button>
            <button type="button" className="studio-nav-tab" onClick={() => navigate({ view: "courses" })}>课程与资料</button>
            <button type="button" className="studio-nav-tab" onClick={() => navigate({ view: "practice" })}>回忆练习</button>
          </div>
        </div>
      </nav>
      {location.view === "practice" ? (
        <main className="workspace"><section className="practice-page">
          <Stage2Workspace
            presentation="practice"
            principal={principal}
            csrfToken="synthetic"
            mode="synthetic"
            learningEnabled={location.mode==="drill"}
            learningMode={location.mode==="drill"?"synthetic":"disabled"}
            practiceMode={location.mode==="drill"?"drill":"recall"}
            practiceMaterialVersionId={location.mid || undefined}
            practiceSessionId={location.psid || undefined}
            practiceCourseId={location.pcourse}
            onPractice={openPractice}
            onPracticeCourseChange={(courseId) => {
              if (window.__practiceDraft) return false;
              return navigate({
                view: "practice",
                mode: "recall",
                pcourse: courseId,
                mid: "",
                psid: "",
              });
            }}
            onChanged={() => {}}
            onProtectionChange={() => {}}
          />
        </section></main>
      ) : location.view === "courses" ? (
        <main className="workspace course-workspace">
          <h1>课程与资料</h1>
          <section id="owned-material-library" aria-label="资料目录"><h3>资料目录</h3></section>
          <button type="button" onClick={() => navigate({ view: "courses", ctab: "materials", mid: openedId })}>打开这份资料</button>
          {location.mid ? <aside className="material-actions-card" role="dialog" aria-label="资料操作"><h3>已打开资料</h3></aside> : null}
        </main>
      ) : (
        <main className="workspace"><h1>今天</h1></main>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
`;
fs.writeFileSync(path.join(temp, "harness.tsx"), harness);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: { ".css": "css" },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "stub-pdfjs-cmaps",
      setup(buildApi) {
        buildApi.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, () => ({
          path: "pdfjs-cmaps-stub",
          namespace: "pdfjs-cmaps-stub",
        }));
        buildApi.onLoad(
          { filter: /.*/, namespace: "pdfjs-cmaps-stub" },
          () => ({
            contents:
              'export const adobeCmapLicense="Adobe Systems Incorporated\\nRedistributions in binary form";export async function readPackedCMap(){throw new Error("parser_engine");}',
            loader: "js",
          }),
        );
      },
    },
  ],
});
const compiledCss = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/harness.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(fs.readFileSync(path.join(temp, "harness.js")));
    return;
  }
  if (url.pathname === "/harness.css") {
    response.setHeader("Content-Type", "text/css");
    response.end(
      compiledCss +
        "\n" +
        fs.readFileSync(path.join(temp, "harness.css"), "utf8"),
    );
    return;
  }
  if (url.pathname === "/api/local/v2/learning/followups") {
    response.setHeader("Content-Type", "application/json");
    const after = url.searchParams.has("cursor");
    const basis = { sessionId, answerId: courseB };
    const candidate = {
      source: {
        materialVersionId: searchId,
        setId: longId,
        setRevision: "1",
        questionIds: ["q"],
      },
      basis,
      questionId: "q",
      prompt: "Synthetic prompt?",
      feedback: "Synthetic feedback",
    };
    const empty = request.headers.cookie?.includes("drill=empty");
    response.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        candidates: after && !empty ? [candidate] : [],
        nextCursor: after
          ? null
          : {
              ...basis,
              updatedAt: "2026-11-26T08:04:16.000Z",
              ownerId: accountId,
              materialVersionId: null,
            },
      }),
    );
    return;
  }
  if (url.pathname === "/api/local/v2/courses") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Workbench-Read-Owner", accountId);
    response.setHeader("X-Workbench-Read-Grant", "one");
    response.end(JSON.stringify(courses));
    return;
  }
  if (url.pathname === "/api/local/v2/materials/mine") {
    const empty = (request.headers.cookie || "").includes("library=empty");
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materials: empty ? [] : materials,
      }),
    );
    return;
  }
  if (url.pathname === "/api/local/v2/materials/preview") {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: url.searchParams.get("materialVersionId"),
        personalOriginal: null,
      }),
    );
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

async function openRecall(page, search = "") {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/practice/recall" + search);
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();
  return errors;
}

async function revealSource(page) {
  const summary = page.locator(".practice-source-summary");
  await summary.waitFor();
  if (!(await summary.evaluate((element) => element.open))) {
    await summary.locator("summary").click();
  }
}
async function selectLong(page) {
  await page
    .locator(".practice-root-entry select[aria-label='练习课件']")
    .selectOption(longId);
  await revealSource(page);
  await page
    .getByRole("button", { name: "退出当前课件", exact: true })
    .waitFor();
}

function noOverflow(page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
}

test("an unselected recall page can choose a material and does not offer exit", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = await openRecall(page);
  assert.equal(
    await page
      .getByRole("button", { name: "退出当前课件", exact: true })
      .count(),
    0,
  );
  const picker = page.locator(
    ".practice-root-entry select[aria-label='练习课件']",
  );
  assert.equal(await picker.inputValue(), "");
  assert.ok((await picker.locator("option").count()) > 20);
  await selectLong(page);
  assert.equal(
    await page.locator(".stage2-workspace").getAttribute("data-practice-root"),
    null,
  );
  assert.deepEqual(errors, []);
  await page.close();
});

test("exit, search, course changes, and a second click return to the unselected start", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const dialogs = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    return dialog.accept();
  });
  const errors = await openRecall(page);
  await selectLong(page);
  const density = await page
    .locator(".practice-material-picker")
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return { padding: style.padding, marginBottom: style.marginBottom };
    });
  assert.equal(density.padding, "24px");
  assert.equal(density.marginBottom, "12px");
  assert.equal(await noOverflow(page), true);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      item.textContent.includes("退出当前课件"),
    );
    button.click();
    button.click();
  });
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();
  assert.equal(dialogs.length, 0);
  await selectLong(page);
  await page.getByRole("button", { name: "更换", exact: true }).click();
  const menu = page.locator(
    ".practice-material-picker select[aria-label='练习课件']",
  );
  const search = page.locator(
    ".practice-material-picker input[aria-label='搜索练习课件']",
  );
  await search.fill("唯一检索词");
  await page.waitForFunction(() => {
    const select = document.querySelector(
      ".practice-material-picker select[aria-label='练习课件']",
    );
    return [...select.options].some((option) =>
      option.textContent.includes("唯一检索词"),
    );
  });
  const filtered = await menu.locator("option").allTextContents();
  assert.ok(filtered.some((text) => text.includes("唯一检索词")));
  assert.ok(filtered.some((text) => text.includes("政府干预讲义")));
  assert.equal(
    filtered.some((text) => text.includes("课件-01")),
    false,
  );
  await search.fill("没有这门课件");
  await page
    .getByText("没有匹配的课件，请换个关键词或清空搜索。", { exact: true })
    .waitFor();
  await search.fill("");
  await menu.selectOption({ label: "不选择课件" });
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();

  await selectLong(page);
  await page.getByRole("button", { name: "更换", exact: true }).click();
  await page.evaluate(() => {
    window.__practiceDraft = true;
  });
  const course = page.locator(
    ".practice-material-picker select[aria-label='练习课程']",
  );
  await course.selectOption(courseB);
  await page
    .getByText("当前练习仍有未完成操作，请先处理后切换课程。")
    .waitFor();
  assert.equal(await course.inputValue(), courseA);
  assert.equal(await menu.inputValue(), longId);
  await page.evaluate(() => {
    window.__practiceDraft = false;
  });
  await course.selectOption(courseB);
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("mid"), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a selected material survives view changes and does not open a materials detail", async () => {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors = await openRecall(page);
  await selectLong(page);
  for (const label of ["今天", "课程与资料", "回忆练习", "课程与资料"]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    if (label === "课程与资料") {
      await page
        .getByRole("heading", { name: "资料目录", exact: true })
        .waitFor();
      assert.equal(
        await page.getByRole("dialog", { name: "资料操作" }).count(),
        0,
      );
      assert.equal(new URL(page.url()).searchParams.get("mid"), null);
    }
  }
  await page.getByRole("button", { name: "打开这份资料", exact: true }).click();
  await page.getByRole("dialog", { name: "资料操作" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("mid"), searchId);
  await page.getByRole("button", { name: "回忆练习", exact: true }).click();
  await revealSource(page);
  await page
    .getByRole("button", { name: "退出当前课件", exact: true })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("mid"), longId);
  await page.getByRole("button", { name: "今天", exact: true }).click();
  await page.getByRole("heading", { name: "今天", exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
  assert.equal(new URL(page.url()).searchParams.get("mid"), null);
  await page.getByRole("button", { name: "回忆练习", exact: true }).click();
  await revealSource(page);
  await page
    .getByRole("button", { name: "退出当前课件", exact: true })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("mid"), longId);
  assert.deepEqual(errors, []);
  await page.close();
});

test("an in-progress practice session asks before the selection is cleared", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/practice/recall?mid=${longId}&psid=${sessionId}`);
  await page.waitForFunction(
    (id) => new URLSearchParams(location.search).get("psid") === id,
    sessionId,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "退出当前课件", exact: true })
      .count(),
    0,
  );
  await page.evaluate(() => {
    window.__practiceDraft = true;
  });
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.evaluate(() => window.__leavePractice());
  await page.waitForTimeout(50);
  assert.equal(new URL(page.url()).searchParams.get("mid"), longId);
  assert.equal(new URL(page.url()).searchParams.get("psid"), sessionId);
  page.once("dialog", (dialog) => dialog.accept());
  await page.evaluate(() => window.__leavePractice());
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("mid"), null);
  assert.equal(new URL(page.url()).searchParams.get("psid"), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a narrow selected recall row stays inside the viewport", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = await openRecall(page);
  await selectLong(page);
  assert.equal(await noOverflow(page), true);
  const padding = await page
    .locator(".practice-material-picker")
    .evaluate((el) => getComputedStyle(el).padding);
  assert.equal(padding, "18px 16px");
  await page.screenshot({
    path: path.join(
      process.env.FOLLOWUP_EVIDENCE_DIR ?? temp,
      "recall-material-narrow.png",
    ),
  });
  await page.getByRole("button", { name: "退出当前课件", exact: true }).click();
  await page
    .getByRole("region", { name: "回忆练习首页", exact: true })
    .waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

test("an empty material library stays on the unselected start", async () => {
  const context = await browser.newContext();
  await context.addCookies([{ name: "library", value: "empty", url: origin }]);
  const page = await context.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = await openRecall(page);
  await page
    .getByText("未在已读取的资料中找到课件，请前往课程资料查看或上传。", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "退出当前课件", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page.locator(".stage2-workspace").getAttribute("data-practice-root"),
    "true",
  );
  assert.deepEqual(errors, []);
  await context.close();
});

test("drill home distinguishes asking AI, counts actual candidates across empty pages and offers a useful zero state", async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(origin + "/practice/drill");
    const recommendation = page.locator("[data-preferred-practice-source]");
    await recommendation.waitFor();
    assert.equal(
      await recommendation.getAttribute("data-preferred-practice-source"),
      searchId,
    );
    await page
      .locator(".practice-resume-eyebrow")
      .filter({ hasText: "1 道错题可练" })
      .waitFor();
    const picker = page.getByRole("combobox", { name: "帮我理解，选择资料" });
    await picker.selectOption(longId);
    assert.equal(await page.evaluate(() => window.__askMaterial), longId);
    assert.ok(await noOverflow(page));
    await page
      .context()
      .addCookies([{ url: origin, name: "drill", value: "empty" }]);
    await page.reload();
    const fallback = page
      .locator(".practice-shelf-item")
      .filter({ hasText: "暂无可补练的错题 · 先练一道题" })
      .first();
    await fallback.waitFor();
    assert.equal(await recommendation.count(), 0);
    assert.ok(await noOverflow(page));
    await fallback.click();
    await page.waitForURL(
      (url) =>
        url.pathname === "/practice/recall" && !!url.searchParams.get("mid"),
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
