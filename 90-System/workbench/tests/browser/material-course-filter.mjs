// Real React/Chromium with synthetic loopback metadata only; no models or D1.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-course-filter-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const material = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const courses = [A, B].map((courseId, index) => ({
  courseId,
  academicYear: "2026-2027",
  term: "semester_1",
  name: `Course ${index}`,
  code: `C${index}`,
  aliases: index === 0 ? [{ source: "legacy", value: "ECON" }] : [],
}));
const materials = [
  {
    materialVersionId: material,
    courseId: A,
    filename: "B-misleading-name.pdf",
  },
  {
    materialVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    courseId: B,
    filename: "A-misleading-name.pdf",
  },
  {
    materialVersionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    filename: "ECON-unknown.pdf",
  },
].map((item) => ({
  ...item,
  committedAt: "2026-10-18T09:00:00Z",
}));
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { ViewReadCacheProvider } from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
import { useWorkbenchLocation } from ${JSON.stringify(path.join(app, "hooks/use-workbench-location.ts"))};
import { Stage2Workspace } from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
import { ProcessingQueue } from ${JSON.stringify(path.join(app, "app/intake/ProcessingQueue.tsx"))};
const root = createRoot(document.getElementById("root"));
const props = { presentation: "courses", principal: { kind: "account", accountId: "99999999-9999-4999-8999-999999999999", dataOwner: "99999999-9999-4999-8999-999999999999", username: "provest", role: "user", capabilities: ["own:uploads:write", "own:intake:confirm", "own:learning:read", "own:learning:write"], grantRevision: "one" }, csrfToken: "synthetic", mode: "disabled", currentCourseId: ${JSON.stringify(A)}, onChanged() {}, onProtectionChange() {} };
function ReturnHarness() {
 const {location,navigate}=useWorkbenchLocation(()=>false);
 return location.view === "practice" ? <p>练习目的地</p> : <div style={{paddingTop:600,paddingBottom:600}}><Stage2Workspace {...props} currentCourseId={location.course} learningEnabled onPractice={()=>navigate({view:"practice"})}/></div>;
}
let visible = true;
const render = () => root.render(<ViewReadCacheProvider scope={props.principal.accountId}>{visible ? (location.pathname === "/delete-processing" ? <ProcessingQueue {...props} courses={[]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onBeforeWithdraw={async()=>true} getWithdrawWarning={()=>"当前另有未保存的上传草稿；草稿仍留在本页。"} onMaterialChange={change=>{window.__change=change}}/> : ["/courses","/practice"].includes(location.pathname) ? <ReturnHarness/> : <Stage2Workspace {...props} />) : <p>其他页面</p>}</ViewReadCacheProvider>);
window.__course = (course) => { props.currentCourseId = course; render(); };
window.__visible = (value) => { visible = value; render(); };
window.__inline = () => { props.presentation = "inline"; props.materialLifecycleEnabled = true; render(); };
window.__drill = () => { props.presentation = "practice"; props.learningEnabled = true; props.practiceMode = "drill"; props.practiceMaterialVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; render(); };
window.__practiceRoot = (course = "all", mid = undefined) => { props.presentation = "practice"; props.learningEnabled = true; props.practiceMode = "recall"; props.practiceCourseId = course; props.practiceMaterialVersionId = mid; props.onCourseMaterials=id=>{window.__courseDestination=id}; props.onPracticeCourseChange = next => { if(window.__blockCourse)return false; props.practiceCourseId=next; props.practiceMaterialVersionId=undefined; render(); return true; }; props.onPractice=(id,mode,mid)=>{window.__practice={id,mode,mid};}; render(); };
window.__enable = () => { props.learningEnabled = true; props.materialLifecycleEnabled = true; props.onPractice = (id, mode, materialVersionId) => { window.__practice = {id, mode, materialVersionId}; }; render(); };
window.__course(props.currentCourseId);
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  tsconfig: path.join(app, "tsconfig.json"),
  define: { "process.env.NODE_ENV": '"production"' },
});
// Contract-level race test: only the history child's protection reporter is a stub.
// The material card, lifecycle panel, confirmation and HTTP client remain real.
await build({
  stdin: {
    contents: `import {createRoot} from "react-dom/client";
import {MaterialActionsCard} from "${app}/app/materials/MaterialActionsCard.tsx";
createRoot(document.getElementById("root")).render(<MaterialActionsCard material={${JSON.stringify(materials[0])}} principal={{kind:"account",accountId:"99999999-9999-4999-8999-999999999999",dataOwner:"99999999-9999-4999-8999-999999999999",username:"provest",role:"user",capabilities:["own:uploads:write","own:learning:read","own:learning:write"],grantRevision:"one"}} csrfToken="synthetic" lifecycleEnabled learningEnabled mode="disabled" onClose={()=>{document.body.dataset.closed="yes"}} onChanged={()=>{}} onMaterialChange={()=>{}} onBeforeWithdraw={async()=>true} onProtectionChange={()=>{}}/>);`,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temp, "race.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  tsconfig: path.join(app, "tsconfig.json"),
  plugins: [
    {
      name: "history-protection-contract",
      setup(builder) {
        builder.onResolve({ filter: /PrivateLearningPanel$/ }, () => ({
          path: "history-protection",
          namespace: "test",
        }));
        builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents:
            'import {useEffect} from "react";export function PrivateLearningPanel({onProtectionChange}){useEffect(()=>{window.reportHistoryProtection=(active)=>onProtectionChange(active,"pending");return ()=>onProtectionChange(false);},[onProtectionChange]);return null;}',
          loader: "jsx",
          resolveDir: app,
        }));
      },
    },
  ],
});
await build({
  entryPoints: [path.join(app, "lib/materials/lifecycle.ts")],
  outfile: path.join(temp, "lifecycle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { materialLifecycleRequestHash } = await import(
  pathToFileURL(path.join(temp, "lifecycle.mjs"))
);
let deleted = false;
const deletedScenarios = new Set();
const withdrawInputs = [];
const lifecycle = (id, scenario = "") => ({
  materialVersionId: id,
  revision: A,
  state: deletedScenarios.has(scenario) ? "withdrawn" : "active",
  receiptIds: [B],
  withdrawnAt: deletedScenarios.has(scenario) ? "2026-10-19T08:30:00Z" : null,
  retentionUntil: deletedScenarios.has(scenario)
    ? "2026-11-18T08:30:00Z"
    : null,
  canRestore: deletedScenarios.has(scenario),
  permanentCleanupRequiresConfirmation: true,
  affectedQuestionCount: scenario === "/delete-unknown" ? null : 2,
});
const reads = new Map();
let releaseCourses;
const mutations = [];
const openInputs = [];
const requests = [];
const evidence = path.join(app, "tests/evidence/material-library-list");
fs.mkdirSync(evidence, { recursive: true });
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  requests.push(url.pathname);
  if (req.method === "POST") mutations.push(url.pathname);
  const json = (value, code = 200) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (["/harness.js", "/harness.css", "/race.js"].includes(url.pathname)) {
    res.writeHead(200, {
      "Content-Type": url.pathname.endsWith("js")
        ? "application/javascript"
        : "text/css",
    });
    res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (
    url.pathname === "/api/local/v2/courses" &&
    new URL(req.headers.referer).pathname === "/course-delay"
  )
    await new Promise((resolve) => {
      releaseCourses = resolve;
    });
  if (url.pathname === "/api/local/v2/courses") {
    if (req.headers["x-workbench-read-scope"] === "1") {
      res.setHeader(
        "X-Workbench-Read-Owner",
        "99999999-9999-4999-8999-999999999999",
      );
      res.setHeader("X-Workbench-Read-Grant", "one");
    }
    return json({ contractVersion: "unnc-stage2-v1", courses });
  }
  if (url.pathname === "/api/local/v2/materials/mine") {
    assert.equal(req.headers["x-workbench-material-course"], "1");
    const scenario = new URL(req.headers.referer).pathname;
    reads.set(scenario, (reads.get(scenario) ?? 0) + 1);
    if (scenario === "/retry" && reads.get(scenario) === 1)
      return json({}, 503);
    return json({
      contractVersion: "unnc-stage2-v1",
      materials:
        scenario === "/empty"
          ? []
          : ["/pages", "/delete", "/courses", "/pagination"].includes(scenario)
            ? Array.from(
                {
                  length:
                    scenario === "/pagination"
                      ? 1000
                      : scenario === "/delete" && deleted
                        ? 20
                        : 21,
                },
                (_, index) => ({
                  ...materials[0],
                  materialVersionId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, "0")}`,
                  filename: `Lecture ${index + 1}.pdf`,
                  uploadedAt: "2026-10-17T08:30:00Z",
                  originalId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                }),
              )
            : deletedScenarios.has(scenario)
              ? materials.filter((item) => item.materialVersionId !== material)
              : materials,
    });
  }
  const scenario = new URL(req.headers.referer || "http://127.0.0.1").pathname;
  if (url.pathname === "/api/local/v2/materials/trash")
    return json({
      contractVersion: "unnc-stage2-v1",
      materials: deletedScenarios.has(scenario)
        ? [lifecycle(material, scenario)]
        : [],
      ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
    });
  if (url.pathname === "/api/local/v2/materials/lifecycle") {
    if (scenario === "/delete-hang") return new Promise(() => {});
    return json({
      contractVersion: "unnc-stage2-v1",
      lifecycle: lifecycle(url.searchParams.get("materialVersionId"), scenario),
    });
  }
  if (
    url.pathname === "/api/local/v2/materials/initial-questions" &&
    scenario === "/generate-panel"
  )
    return json(null);
  if (
    url.pathname === "/api/local/v2/materials/regenerate-questions" &&
    scenario === "/generate-panel"
  ) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : Object.fromEntries(url.searchParams);
    return json({
      contractVersion: "unnc-stage2-v1",
      intakeId: A,
      revision: "intake-1",
      state: "committed",
      attempt: 1,
      receipt: {
        receiptId: B,
        intakeId: A,
        accountId: "99999999-9999-4999-8999-999999999999",
        serverSha256: "b".repeat(64),
        byteLength: 64,
        originalId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        verifiedAt: "2026-10-18T09:00:00Z",
        materialVersionId: material,
        committedAt: "2026-10-18T09:00:00Z",
      },
      modelJob: {
        operationId: body.operationId,
        state: "queued",
        revision: "job-1",
        attempt: 1,
        intent: "recall_questions",
      },
      draft: {
        revision: "draft-1",
        value: {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: A,
            academicYear: "2026-2027",
            term: "semester_1",
            officialWeek: 1,
            materialType: "lecture",
            title: "Synthetic upload",
            confidence: "high",
            evidence: [{ page: 1, excerpt: "Synthetic source" }],
          },
          tasks: [],
          warnings: [],
          recallQuestions: [],
        },
      },
      failure: null,
      retentionUntil: "2026-10-23T09:00:00.000Z",
    });
  }
  if (
    url.pathname === "/api/local/v2/materials/initial-questions" &&
    (scenario.startsWith("/delete-understanding") ||
      scenario === "/empty-understanding")
  ) {
    const text = "SYNTHETIC_UNDERSTANDING_SOURCE";
    const source = {
      page: 1,
      unit: "page",
      excerptHash: createHash("sha256").update(text).digest("hex"),
    };
    return json({
      materialVersionId: material,
      setId: A,
      revision: "synthetic-one",
      provenance: "existing_verified",
      questions: [
        {
          questionId: "Q1",
          prompt: "Synthetic question",
          sources: [source],
          ...(scenario === "/empty-understanding"
            ? {}
            : { sourceText: [{ ...source, text }] }),
        },
      ],
    });
  }
  if (url.pathname === "/api/local/v2/materials/restore") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { contractVersion, ...input } = JSON.parse(raw);
    deletedScenarios.delete(scenario);
    return json({
      contractVersion,
      operationId: input.operationId,
      requestHash: await materialLifecycleRequestHash(
        "99999999-9999-4999-8999-999999999999",
        "restore",
        input,
      ),
      action: "restore",
      material: lifecycle(input.materialVersionId, scenario),
    });
  }
  if (url.pathname === "/api/local/v2/materials/withdraw") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { contractVersion, ...input } = JSON.parse(raw);
    withdrawInputs.push({ scenario, input });
    if (
      [
        "/delete-conflict",
        "/delete-understanding-card",
        "/delete-understanding-inline",
      ].includes(scenario) &&
      withdrawInputs.filter((row) => row.scenario === scenario).length === 1
    ) {
      if (scenario.startsWith("/delete-understanding"))
        deletedScenarios.add(scenario);
      return json(
        {
          contractVersion,
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: crypto.randomUUID(),
          },
        },
        409,
      );
    }
    deleted = true;
    deletedScenarios.add(scenario);
    if (
      scenario === "/delete-retry" &&
      withdrawInputs.filter((row) => row.scenario === scenario).length === 1
    )
      return json({}, 503);
    await new Promise((resolve) => setTimeout(resolve, 150));
    return json({
      contractVersion,
      operationId: input.operationId,
      requestHash: await materialLifecycleRequestHash(
        "99999999-9999-4999-8999-999999999999",
        "withdraw",
        input,
      ),
      action: "withdraw",
      material: lifecycle(input.materialVersionId, scenario),
    });
  }
  if (url.pathname === "/api/local/v2/intake/queue")
    return json({
      contractVersion: "unnc-stage2-v1",
      items: [
        {
          intakeId: A,
          filename: "SYNTHETIC-processing.pdf",
          courseId: A,
          courseName: "Course 0",
          uploadedAt: "2026-10-18T09:00:00Z",
          updatedAt: "2026-10-18T09:00:00Z",
          generateExercises: false,
          state: deletedScenarios.has(scenario) ? "deleted" : "archived",
          stage: null,
          errorCode: null,
          materialVersionId: material,
          reviewRequired: false,
        },
      ],
      nextCursor: null,
    });
  if (url.pathname === "/api/local/v2/learning/followups")
    return json({
      contractVersion: "unnc-stage2-v1",
      ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
      candidates: [material, materials[1].materialVersionId]
        .filter(
          (id) =>
            !url.searchParams.has("materialVersionId") ||
            url.searchParams.get("materialVersionId") === id,
        )
        .map((materialVersionId, index) => ({
          source: {
            materialVersionId,
            setId: A,
            setRevision: "one",
            questionIds: ["Q1"],
          },
          basis: { sessionId: index ? B : A, answerId: A },
          questionId: "Q1",
          prompt: "Which condition is missing?",
          feedback: "The source condition is missing.",
        })),
    });
  if (url.pathname === "/api/local/v2/learning/open") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    openInputs.push(JSON.parse(raw));
    return json({}, 503);
  }
  if (
    ["/api/local/v2/intake/pending", "/api/local/v2/intake/review"].includes(
      url.pathname,
    )
  )
    return json({
      contractVersion: "unnc-stage2-v1",
      items: [],
      nextCursor: null,
    });
  // Understanding history must not contain recall sessions with no readable session fixture.
  if (
    url.pathname === "/api/local/v2/learning/history" &&
    req.headers["x-learning-history"] === "understanding-summary"
  )
    return json({ contractVersion: "unnc-stage2-v1", history: [] });
  if (
    url.pathname === "/api/local/v2/learning/history" &&
    url.searchParams.has("followupPage")
  )
    return json({
      contractVersion: "unnc-stage2-v1",
      history: [],
      nextCursor: null,
    });
  if (url.pathname === "/api/local/v2/learning/history")
    return json({
      contractVersion: "unnc-stage2-v1",
      history: [material, materials[1].materialVersionId].map(
        (materialVersionId, index) => ({
          sessionId: index ? B : A,
          revision: A,
          state: "active",
          createdAt: "2026-10-17T08:30:00Z",
          updatedAt: "2026-10-17T08:30:00Z",
          mode: "recall",
          summary: {
            materialVersionId,
            materialTitle: index ? "UNRELATED MATERIAL" : "RELATED MATERIAL",
            answeredQuestions: 0,
            totalQuestions: 1,
            hasFeedback: false,
            sourceAvailable: true,
            readOnly: false,
          },
        }),
      ),
    });
  if (url.pathname === "/api/local/v2/materials/preview")
    return json({ contractVersion: "unnc-stage2-v1", personalOriginal: null });
  if (url.pathname.startsWith("/api/")) return json({}, 503);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px} [hidden]{display:none!important}</style></head><body><div id="root" class="workspace"></div><script src="' +
      (url.pathname === "/delete-history-race" ? "/race.js" : "/harness.js") +
      '"></script></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function open(scenario) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
  });
  const external = [],
    errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000); // Every HTTP response is a local synthetic fixture.
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/" + scenario);
  return { context, page, external, errors };
}
test("practice keeps the requested course while its catalog loads", async () => {
  const f = await open("course-delay"),
    { page } = f;
  try {
    await page.evaluate((id) => window.__practiceRoot(id), B);
    const course = page.locator('select[aria-label="练习课程"]:visible');
    const materials = page.locator('select[aria-label="练习资料"]:visible');
    await materials.waitFor();
    assert.equal(await course.inputValue(), B);
    assert.deepEqual(await materials.locator("option").allTextContents(), [
      "选择已上传的课件",
      "A-misleading-name.pdf",
    ]);
    assert.equal(typeof releaseCourses, "function");
    releaseCourses();
    await course
      .locator(`option[value="${B}"]`)
      .getByText("Course 1")
      .waitFor({ state: "attached" });
  } finally {
    if (releaseCourses) releaseCourses();
    await f.context.close();
  }
});
test("practice searches course materials locally without losing selection or fetching", async () => {
  const f = await open("filter"),
    { page } = f;
  try {
    const css = await require("postcss")([
      require("@tailwindcss/postcss")(),
    ]).process(fs.readFileSync(path.join(app, "app/globals.css"), "utf8"), {
      from: path.join(app, "app/globals.css"),
    });
    await page.addStyleTag({ content: css.css });
    await page.evaluate(() => window.__practiceRoot());
    const course = page.locator('select[aria-label="练习课程"]:visible');
    const materials = page.locator('select[aria-label="练习资料"]:visible');
    const search = page.getByRole("searchbox", { name: "搜索练习资料" });
    await materials.locator("option").nth(3).waitFor({ state: "attached" });
    for (const width of [375, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await course.selectOption("all");
      const before = requests.length;
      await search.fill("  MISLEADING   name  ");
      assert.equal(await materials.locator("option").count(), 3);
      await search.fill("a-MISLEADING");
      assert.equal(
        await search.evaluate((el) => document.activeElement === el),
        true,
      );
      await search.press("Tab");
      assert.equal(
        await search.evaluate((el) => document.activeElement === el),
        false,
      );
      await page.screenshot({ path: `/tmp/practice-search-${width}.png` });
      assert.deepEqual(await materials.locator("option").allTextContents(), [
        "选择已上传的课件",
        "A-misleading-name.pdf",
      ]);
      assert.deepEqual(requests.slice(before), []);
      await search.fill("not-a-match");
      await page
        .getByRole("region", { name: "回忆练习首页" })
        .getByText("没有匹配的课件，请换个关键词或清空搜索。", { exact: true })
        .waitFor();
      assert.equal(
        await search.getAttribute("data-first-practice"),
        "adjust-material-search",
      );
      await search.fill("");
      assert.equal(await search.getAttribute("data-first-practice"), null);
      assert.equal(await materials.locator("option").count(), 4);
      await course.selectOption(B);
      await search.fill("b-misleading");
      assert.equal(await materials.locator("option").count(), 1);
      await course.selectOption(A);
      assert.equal(await search.inputValue(), "");
      assert.deepEqual(await materials.locator("option").allTextContents(), [
        "选择已上传的课件",
        "B-misleading-name.pdf",
      ]);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    await page.evaluate(
      ({ A, material }) => window.__practiceRoot(A, material),
      { A, material },
    );
    await search.fill("unmatched-while-selected");
    assert.equal(await materials.inputValue(), material);
    assert.equal(
      await materials.locator(`option[value="${material}"]`).count(),
      1,
    );
    await page.evaluate(() => {
      window.__blockCourse = true;
    });
    await search.fill("b-misleading");
    await course.selectOption(B);
    assert.equal(await course.inputValue(), A);
    assert.equal(await search.inputValue(), "b-misleading");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("practice materials follow the selected course and preserve the current course on blocked switches", async () => {
  const f = await open("filter"),
    { page } = f;
  try {
    const css = await require("postcss")([
      require("@tailwindcss/postcss")(),
    ]).process(fs.readFileSync(path.join(app, "app/globals.css"), "utf8"), {
      from: path.join(app, "app/globals.css"),
    });
    await page.addStyleTag({ content: css.css });
    await page.evaluate(() => window.__practiceRoot());
    const course = page.locator('select[aria-label="练习课程"]:visible'),
      materials = page.locator('select[aria-label="练习资料"]:visible');
    await course.locator("option").nth(2).waitFor({ state: "attached" });
    for (const width of [375, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await course.selectOption(B);
      await page
        .getByRole("button", { name: "选择课程资料", exact: true })
        .click();
      assert.equal(await page.evaluate(() => window.__courseDestination), B);
      await page.screenshot({ path: `/tmp/practice-course-${width}.png` });
      assert.deepEqual(await materials.locator("option").allTextContents(), [
        "选择已上传的课件",
        "A-misleading-name.pdf",
      ]);
      await course.selectOption(A);
      assert.deepEqual(await materials.locator("option").allTextContents(), [
        "选择已上传的课件",
        "B-misleading-name.pdf",
      ]);
      await course.selectOption("all");
      assert.equal(await materials.locator("option").count(), 4);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    await page.evaluate(
      ({ A, material }) => window.__practiceRoot(A, material),
      { A, material },
    );
    await course.waitFor();
    assert.equal(await course.inputValue(), A);
    await page.evaluate(() => (window.__blockCourse = true));
    await course.selectOption(B);
    await page
      .getByText("当前练习仍有未完成操作，请先处理后切换课程。")
      .waitFor();
    assert.equal(await course.inputValue(), A);
    await page.evaluate(() => {
      window.__blockCourse = false;
      window.__practiceRoot(
        "11111111-1111-4111-8111-111111111111",
        "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      );
    });
    await page.waitForFunction(
      () =>
        document.querySelector('select[aria-label="练习课程"]:not([disabled])')
          ?.value === "all",
    );
    assert.equal(await course.inputValue(), "all");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("current-course default, explicit all courses, course changes and mobile details stay isolated", async () => {
  const f = await open("filter");
  const { page } = f;
  try {
    const list = page.getByRole("region", {
      name: "本人已上传课件",
      exact: true,
    });
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(
      await list.locator(".material-library-list button").count(),
      1,
    );
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    await page.getByRole("dialog", { name: "B-misleading-name.pdf" }).waitFor();
    await page.evaluate((course) => window.__course(course), B);
    await list
      .getByRole("button", { name: "A-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await list.getByLabel("资料课程范围").selectOption("all");
    assert.equal(
      await list.locator(".material-library-list button").count(),
      3,
    );

    await page.evaluate((course) => window.__course(course), A);
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(await list.getByLabel("资料课程范围").inputValue(), "current");
    await page.evaluate(() => window.__course("ECON"));
    assert.equal(
      await list.locator(".material-library-list button").count(),
      1,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(f.external, []);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("a read failure is distinct from empty; retry reads the list without upload POSTs", async () => {
  const f = await open("retry");
  try {
    await f.page.getByRole("alert").waitFor();
    assert.equal(
      await f.page
        .getByRole("status")
        .filter({ hasText: "这个课程还没有资料" })
        .first()
        .count(),
      0,
    );
    await f.page
      .getByRole("button", { name: "重新读取本人课件", exact: true })
      .click();
    await f.page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(reads.get("/retry"), 2);
    assert.deepEqual(
      mutations.filter((pathname) => !pathname.endsWith("/eligibility")),
      [],
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
  const empty = await open("empty");
  try {
    await empty.page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    assert.equal(await empty.page.getByRole("alert").count(), 0);
  } finally {
    await empty.context.close();
  }
});

test("ten rows per page, boundary controls, retained page and immediate fixed mobile card without reads", async () => {
  const f = await open("pages");
  const { page } = f;
  try {
    const list = page.getByRole("region", {
      name: "本人已上传课件",
      exact: true,
    });
    await list
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    assert.equal(
      await list.locator(".material-library-list button").count(),
      10,
    );
    assert.equal(
      await list
        .getByRole("button", { name: "上一页", exact: true })
        .isDisabled(),
      true,
    );
    await list.getByRole("button", { name: "第 3 页", exact: true }).click();
    assert.equal(
      await list.locator(".material-library-list button").count(),
      1,
    );
    assert.equal(
      await list
        .getByRole("button", { name: "下一页", exact: true })
        .isDisabled(),
      true,
    );
    await page.evaluate(() => window.__visible(false));
    await page.getByText("其他页面", { exact: true }).waitFor();
    await page.evaluate(() => window.__visible(true));
    await list
      .getByRole("button", { name: "Lecture 21.pdf", exact: true })
      .waitFor();
    const before = requests.length;
    await list
      .getByRole("button", { name: "Lecture 21.pdf", exact: true })
      .click();
    const card = page.locator(".material-actions-card");
    await card.waitFor();
    assert.deepEqual(
      requests
        .slice(before)
        .filter(
          (path) =>
            ![
              "/api/local/v2/courses",
              "/api/local/v2/materials/mine",
              "/auth/me",
            ].includes(path),
        ),
      [],
      "opening a card does not read eligibility, original, history or lifecycle",
    );
    assert.deepEqual(
      await card
        .locator(".material-fixed-actions button,.material-fixed-actions a")
        .allTextContents(),
      [
        "打开资料",
        "练习本资料",
        "去精细追问",
        "查看相关练习记录",
        "帮我理解",
        "生成练习题",
      ],
    );
    assert.ok((await card.textContent()).includes("2026/10/17"));
    assert.ok(
      (
        await card
          .getByRole("link", { name: "打开资料", exact: true })
          .getAttribute("href")
      ).includes("originalId=dddddddd"),
    );
    assert.equal(
      await card
        .getByRole("button", { name: "练习本资料", exact: true })
        .isDisabled(),
      true,
    );
    const bounds = await card.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
    await page.screenshot({
      path: path.join(evidence, "mobile-card-360.png"),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    assert.equal(
      await list
        .getByRole("button", { name: "Lecture 21.pdf", exact: true })
        .evaluate((node) => node === document.activeElement),
      true,
    );
    await page.evaluate(() => window.__enable());
    await list
      .getByRole("button", { name: "Lecture 21.pdf", exact: true })
      .click();
    await page.screenshot({
      path: path.join(evidence, "mobile-card-enabled-360.png"),
      fullPage: true,
    });
    await card.getByRole("button", { name: "去精细追问", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__practice), {
      id: undefined,
      mode: "drill",
      materialVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000021",
    });
    await page.evaluate((course) => window.__course(course), B);
    await page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    await page.evaluate((course) => window.__course(course), A);
    await list
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({
      path: path.join(evidence, "desktop-list-1280.png"),
      fullPage: true,
    });
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("related history excludes every other material and action selection reads only needed data", async () => {
  const f = await open("records");
  const { page } = f;
  try {
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate(() => window.__enable());
    const lifecycleRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/local/v2/materials/lifecycle" && response.ok(),
    );
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    const card = page.getByRole("dialog");
    await lifecycleRead;
    const before = requests.length;
    await card
      .getByRole("button", { name: "查看相关练习记录", exact: true })
      .click();
    await card.getByText("RELATED MATERIAL", { exact: true }).waitFor();
    assert.equal(
      await card.getByText("UNRELATED MATERIAL", { exact: true }).count(),
      0,
    );
    assert.deepEqual(
      requests.slice(before).filter((path) => path !== "/auth/me"),
      ["/api/local/v2/learning/history"],
    );
    await card
      .getByRole("button", { name: "关闭资料操作", exact: true })
      .click();
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("confirmed synthetic deletion of final row returns to a valid page and cancelled delete keeps data", async () => {
  const f = await open("delete");
  const { page } = f;
  try {
    await page
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    await page.evaluate(() => window.__enable());
    await page.getByRole("button", { name: "第 3 页", exact: true }).click();
    await page
      .getByRole("button", { name: "Lecture 21.pdf", exact: true })
      .click();
    const card = page.getByRole("dialog");
    const remove = card.getByRole("button", {
      name: "删除资料",
      exact: true,
    });
    await remove.waitFor();
    const before = mutations.length;
    page.once("dialog", (dialog) => dialog.dismiss());
    await remove.click();
    assert.equal(mutations.length, before);
    page.once("dialog", (dialog) => dialog.accept());
    await remove.click();
    await card.waitFor({ state: "detached" });
    await page
      .getByRole("button", { name: "Lecture 11.pdf", exact: true })
      .waitFor();
    assert.equal(await page.locator(".material-library-list > li").count(), 10);
    assert.equal(
      await page
        .getByRole("button", { name: "下一页", exact: true })
        .isDisabled(),
      true,
    );
    assert.deepEqual(mutations.slice(before), [
      "/api/local/v2/materials/withdraw",
    ]);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("material-scoped followup never chooses another source", async () => {
  const f = await open("scoped");
  const { page } = f;
  try {
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    const writesBefore = mutations.length;
    const openedBefore = openInputs.length;
    await page.evaluate(() => window.__drill());
    await page
      .getByText("本次读取到 1 个可练习的小问题。", { exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "开始一个小问题", exact: true })
      .click();
    await page.getByRole("alert").first().waitFor();
    assert.equal(openInputs.at(-1).source.materialVersionId, material);
    assert.deepEqual(mutations.slice(writesBefore), [
      "/api/local/v2/learning/open",
    ]);
    assert.equal(openInputs.length, openedBefore + 1);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("browser Back restores course, material page and scroll using the existing route/cache hooks", async () => {
  const f = await open("courses?course=" + A + "&ctab=materials");
  const { page } = f;
  try {
    await page
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "第 2 页", exact: true }).click();
    await page
      .getByRole("button", { name: "Lecture 11.pdf", exact: true })
      .click();
    const top = await page.evaluate(() => window.scrollY);
    assert.ok(top > 0);
    await page.getByRole("button", { name: "练习本资料", exact: true }).click();
    await page.getByText("练习目的地", { exact: true }).waitFor();
    await page.goBack();
    await page
      .getByRole("button", { name: "Lecture 11.pdf", exact: true })
      .waitFor();
    await page.waitForFunction(
      (expected) => Math.abs(window.scrollY - expected) < 2,
      top,
    );
    assert.ok(page.url().includes("course=" + A));
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("search-style numeric pagination highlights the current page and shortens its mobile window", async () => {
  const f = await open("pagination");
  const { page } = f;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    const nav = page.getByRole("navigation", { name: "资料分页", exact: true });
    await nav.getByRole("button", { name: "第 100 页", exact: true }).click();
    await page
      .getByRole("button", { name: "Lecture 991.pdf", exact: true })
      .waitFor();
    await nav.getByRole("button", { name: "第 98 页", exact: true }).click();
    await page
      .getByRole("button", { name: "Lecture 971.pdf", exact: true })
      .waitFor();
    assert.equal(
      await nav.locator('button[aria-current="page"]:visible').innerText(),
      "98",
    );
    const desktopNumbers = await nav
      .getByRole("button", { name: /^第 / })
      .count();
    assert.equal(desktopNumbers, 6);
    await nav.screenshot({
      path: path.join(evidence, "numeric-pagination-desktop-1280.png"),
    });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await nav.getByRole("button", { name: /^第 / }).count(), 3);
      assert.deepEqual(
        await nav.getByRole("button", { name: /^第 / }).allTextContents(),
        ["1", "98", "100"],
      );
      assert.equal(
        await nav.locator(".material-pagination-gap:visible").count(),
        2,
      );
      const current = nav.locator('button[aria-current="page"]:visible');
      const colors = await current.evaluate((node) => ({
        background: getComputedStyle(node).backgroundColor,
        color: getComputedStyle(node).color,
      }));
      assert.notEqual(colors.background, colors.color);
      const positions = await nav
        .getByRole("button")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().top),
        );
      assert.ok(Math.max(...positions) - Math.min(...positions) < 2);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (width === 390)
        await nav.screenshot({
          path: path.join(evidence, "numeric-pagination-mobile-390.png"),
        });
    }
    await nav.getByRole("button", { name: "第 1 页", exact: true }).click();
    await page
      .getByRole("button", { name: "Lecture 1.pdf", exact: true })
      .waitFor();
    assert.equal(
      await nav
        .getByRole("button", { name: "上一页", exact: true })
        .isDisabled(),
      true,
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

async function deleteCard(f) {
  await f.page
    .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
    .waitFor();
  await f.page.evaluate(() => window.__enable());
  await f.page
    .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
    .click();
  const card = f.page.getByRole("dialog");
  const remove = card.getByRole("button", { name: "删除资料", exact: true });
  await remove.waitFor();
  await f.page.waitForFunction(
    () => !document.querySelector(".material-delete-trigger")?.disabled,
  );
  return { card, remove };
}

test("compact delete: one accurate confirmation, double clicks send one operation and cancel restores entry focus", async () => {
  const f = await open("delete-once");
  try {
    const { page } = f;
    const { card, remove } = await deleteCard(f);
    let confirmations = 0;
    page.on("dialog", async (dialog) => {
      confirmations++;
      assert.match(dialog.message(), /B-misleading-name.pdf/);
      assert.match(dialog.message(), /隐藏 2 道关联练习题/);
      assert.match(dialog.message(), /已保存的作答与评分历史、本人原件仍保留/);
      assert.match(dialog.message(), /30 天/);
      await (confirmations === 1 ? dialog.dismiss() : dialog.accept());
    });
    const before = mutations.length;
    await remove.click();
    assert.equal(mutations.length, before);
    assert.ok(await card.isVisible());
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    assert.equal(
      await page
        .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    await page.waitForFunction(
      () => !document.querySelector(".material-delete-trigger")?.disabled,
    );
    await page.locator(".material-delete-trigger").evaluate((el) => {
      el.click();
      el.click();
    });
    await card.waitFor({ state: "detached" });
    assert.equal(confirmations, 2, "one cancel plus one confirmed action");
    assert.equal(mutations.length - before, 1);
    await page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    await page.evaluate(() => window.__visible(false));
    await page.getByText("其他页面", { exact: true }).waitFor();
    await page.evaluate(() => window.__visible(true));
    await page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    await page.evaluate((course) => window.__course(course), B);
    await page
      .getByRole("button", { name: "A-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate((course) => window.__course(course), A);
    await page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("compact delete: unknown reply retains original operation across navigation and exact retry", async () => {
  const f = await open("delete-retry");
  try {
    const { page } = f;
    const { card, remove } = await deleteCard(f);
    page.once("dialog", (dialog) => dialog.accept());
    await remove.click();
    await card.waitFor({ state: "detached" });
    const retry = page.getByRole("button", {
      name: "确认上次删除",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(
      withdrawInputs.filter((row) => row.scenario === "/delete-retry").length,
      1,
      "an unknown response is not automatically resent",
    );
    // The confirmed delete runs in the background; changing the directory
    // course must retain the original operation without starting another write.
    await page.evaluate((course) => window.__course(course), B);
    await page
      .getByRole("button", { name: "A-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate((course) => window.__course(course), A);
    await retry.waitFor();
    assert.equal(
      withdrawInputs.filter((row) => row.scenario === "/delete-retry").length,
      1,
    );
    // A view lifetime change reconstructs the identity-bound transaction from
    // its account ledger. Mount may read, but must never replay the mutation.
    await page.evaluate(() => window.__visible(false));
    await page.getByText("其他页面", { exact: true }).waitFor();
    await page.evaluate(() => window.__visible(true));
    await retry.waitFor();
    assert.equal(
      withdrawInputs.filter((row) => row.scenario === "/delete-retry").length,
      1,
      "restoring a pending account ledger is read-only",
    );
    await retry.click();
    // Confirmed background entries leave the status list. Require the exact
    // receipt-backed ledger state rather than waiting for transient copy.
    await page.waitForFunction(() =>
      JSON.parse(
        sessionStorage.getItem(
          "material-withdrawals:99999999-9999-4999-8999-999999999999",
        ) || "[]",
      ).some(
        (entry) =>
          entry.id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" &&
          entry.phase === "confirmed" &&
          entry.operation === null,
      ),
    );
    await retry.waitFor({ state: "detached" });
    assert.equal(
      await page
        .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
        .count(),
      0,
    );
    const inputs = withdrawInputs.filter(
      (row) => row.scenario === "/delete-retry",
    );
    assert.equal(inputs.length, 2);
    assert.deepEqual(inputs[0].input, inputs[1].input);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("compact delete: conflict readback sends no replacement, fresh consent starts a new operation", async () => {
  const f = await open("delete-conflict");
  try {
    const { page } = f;
    const { card, remove } = await deleteCard(f);
    let confirmations = 0;
    page.on("dialog", (dialog) => {
      confirmations++;
      void dialog.accept();
    });
    const lifecycleReads = requests.filter((url) =>
      url.startsWith("/api/local/v2/materials/lifecycle"),
    ).length;
    await remove.click();
    await page.getByText("删除未完成，资料已保留。", { exact: true }).waitFor();
    assert.ok(
      requests.filter((url) =>
        url.startsWith("/api/local/v2/materials/lifecycle"),
      ).length > lifecycleReads,
      "409 is reconciled by a read before offering fresh consent",
    );
    await card.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "重新操作", exact: true }).click();
    await remove.waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".material-delete-trigger")?.disabled,
    );
    assert.equal(
      withdrawInputs.filter((row) => row.scenario === "/delete-conflict")
        .length,
      1,
    );
    await remove.click();
    await card.waitFor({ state: "detached" });
    const inputs = withdrawInputs.filter(
      (row) => row.scenario === "/delete-conflict",
    );
    assert.equal(inputs.length, 2);
    assert.notEqual(inputs[0].input.operationId, inputs[1].input.operationId);
    assert.equal(confirmations, 2);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("compact delete: unknown impact still allows deletion without a lock", async () => {
  const f = await open("delete-unknown");
  try {
    const { page } = f;
    const { card, remove } = await deleteCard(f);
    assert.equal(await remove.locator(".material-delete-lock").count(), 0);
    assert.equal(await remove.isDisabled(), false);
    page.once("dialog", async (dialog) => {
      assert.match(dialog.message(), /隐藏关联练习题/);
      assert.doesNotMatch(dialog.message(), /隐藏 null/);
      await dialog.dismiss();
    });
    const before = mutations.length;
    await remove.click();
    assert.equal(mutations.length, before);
    assert.ok(await card.isVisible());
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("compact delete: hung lifecycle check times out with a retry, not a lock wait", async () => {
  const f = await open("delete-hang");
  const before = mutations.length;
  try {
    const { page } = f;
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate(() => window.__enable());
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    const card = page.getByRole("dialog");
    const remove = card.getByRole("button", { name: "删除资料", exact: true });
    await remove.waitFor();
    await card.getByText("正在确认能否删除…", { exact: true }).waitFor();
    assert.equal(await remove.locator(".material-delete-lock").count(), 0);
    assert.ok(await remove.isDisabled());
    await card
      .getByText("资料状态确认超时，请重试。", { exact: true })
      .waitFor({ timeout: 8000 });
    const retry = card
      .locator(".material-lifecycle-action")
      .getByRole("button", { name: "重试", exact: true });
    await retry.waitFor();
    assert.ok(await retry.isEnabled());
    assert.equal(mutations.length, before);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("compact delete: confirmed delete shows 正在删除 then success", async () => {
  const f = await open("delete-progress");
  try {
    const { page } = f;
    const { remove } = await deleteCard(f);
    page.once("dialog", (dialog) => dialog.accept());
    await remove.click();
    await page.getByRole("status").filter({ hasText: "正在删除…" }).waitFor();
    await page
      .getByRole("status")
      .filter({ hasText: "这个课程还没有资料" })
      .first()
      .waitFor();
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("inline material details use the same single confirmation and clear withdrawn preview", async () => {
  const f = await open("delete-inline");
  try {
    const { page } = f;
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate(() => window.__inline());
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    const remove = page.getByRole("button", {
      name: "删除此资料",
      exact: true,
    });
    await remove.waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".material-delete-trigger")?.disabled,
    );
    let confirmations = 0;
    page.on("dialog", (dialog) => {
      confirmations++;
      assert.match(dialog.message(), /B-misleading-name.pdf/);
      void dialog.accept();
    });
    await remove.click();
    await page
      .getByRole("region", { name: "当前本人课件", exact: true })
      .waitFor({ state: "detached" });
    assert.equal(confirmations, 1);
    assert.equal(
      withdrawInputs.filter((row) => row.scenario === "/delete-inline").length,
      1,
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("processing entry includes retained draft warning in one confirmation and updates deleted state", async () => {
  const f = await open("delete-processing");
  try {
    const { page } = f;
    await page.getByText("归档详情与管理", { exact: true }).click();
    await page
      .getByRole("button", { name: "管理与删除资料", exact: true })
      .click();
    const remove = page.getByRole("button", {
      name: "删除此资料",
      exact: true,
    });
    await remove.waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".material-delete-trigger")?.disabled,
    );
    let confirmations = 0;
    page.on("dialog", (dialog) => {
      confirmations++;
      assert.match(dialog.message(), /SYNTHETIC-processing.pdf/);
      assert.match(dialog.message(), /未保存的上传草稿；草稿仍留在本页/);
      void dialog.accept();
    });
    await remove.click();
    await page
      .getByRole("button", { name: "查看恢复选项", exact: true })
      .waitFor();
    assert.equal(confirmations, 1);
    assert.equal(await page.evaluate(() => window.__change.action), "withdraw");
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("material card retains a newer history operation even when its protection text repeats", async () => {
  const f = await open("delete-history-race");
  try {
    const { page } = f;
    const card = page.getByRole("dialog");
    await card
      .getByRole("button", { name: "查看相关练习记录", exact: true })
      .click();
    await page.waitForFunction(
      () => typeof window.reportHistoryProtection === "function",
    );
    await page.evaluate(() => window.reportHistoryProtection(true));
    let confirmations = 0;
    page.on("dialog", (dialog) => {
      confirmations++;
      void dialog.accept();
    });
    await page.waitForFunction(
      () => !document.querySelector(".material-delete-trigger")?.disabled,
    );
    const posted = page.waitForRequest((request) =>
      request.url().endsWith("/materials/withdraw"),
    );
    await card.getByRole("button", { name: "删除资料", exact: true }).click();
    await posted;
    await page.evaluate(() => {
      window.reportHistoryProtection(false);
      window.reportHistoryProtection(true);
    });
    await card
      .getByRole("status")
      .filter({ hasText: "确认后产生的练习操作仍留在当前窗口" })
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.body.dataset.closed),
      undefined,
    );
    assert.equal(confirmations, 1);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("empty understanding source opens preparation for the same material", async () => {
  const f = await open("empty-understanding");
  try {
    await f.page.evaluate(() => window.__enable());
    await f.page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    await f.page
      .getByRole("dialog")
      .getByRole("button", { name: "帮我理解", exact: true })
      .click();
    await f.page
      .getByRole("button", { name: "去补识别或生成练习题", exact: true })
      .click();
    await f.page
      .getByRole("heading", { name: "生成练习题", exact: true })
      .waitFor();
    assert.equal(await f.page.evaluate(() => window.__practice), undefined);
    assert.deepEqual(f.external, []);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("generate panel replaces the material menu with one on-screen start button", async () => {
  const shots = "/opt/cursor/artifacts";
  fs.mkdirSync(shots, { recursive: true });
  const f = await open("generate-panel");
  try {
    const { page } = f;
    page.on("dialog", (dialog) => dialog.accept());
    await page.evaluate(() => {
      window.__enable();
      localStorage.clear();
      sessionStorage.clear();
    });
    for (const [width, name] of [
      [1280, "generate-after-desktop.png"],
      [390, "generate-after-mobile.png"],
    ]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await page
        .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
        .click();
      const card = page.getByRole("dialog");
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await card.getByRole("button", { name: "生成练习题", exact: true }).click();
      await card.getByRole("heading", { name: "生成练习题", exact: true }).waitFor();
      const start = card.getByRole("button", { name: "开始生成", exact: true });
      await start.waitFor();
      assert.equal(
        await card.getByRole("button", { name: "删除资料", exact: true }).count(),
        0,
      );
      assert.equal(
        await card.getByRole("button", { name: "去练习", exact: true }).count(),
        0,
      );
      const box = await start.boundingBox();
      assert.ok(box);
      assert.ok(box.y + box.height <= 800, "start button stays on first screen");
      await page.screenshot({ path: path.join(shots, name) });
      await start.click();
      await card.getByText("已提交，正在后台生成").waitFor();
      await page.screenshot({
        path: path.join(shots, name.replace("-after-", "-pending-")),
      });
      await card.getByRole("button", { name: "关闭资料操作", exact: true }).click();
      await card.waitFor({ state: "hidden" }).catch(async () => {
        await card.waitFor({ state: "detached" });
      });
    }
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

for (const entry of ["card", "inline"])
  test(`combined understanding ${entry}: delete cancel and 409 readback retain draft, hide source and restore`, async () => {
    const f = await open("delete-understanding-" + entry);
    try {
      const { page } = f;
      await page
        .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
        .waitFor();
      await page.evaluate(() => window.__enable());
      if (entry === "inline") await page.evaluate(() => window.__inline());
      await page
        .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
        .click();
      if (entry === "card")
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "帮我理解", exact: true })
          .click();
      else
        await page
          .getByRole("button", { name: "需要讲解？", exact: true })
          .click();
      const understanding = page.getByRole("region", {
        name: "帮我理解当前资料",
        exact: true,
      });
      await understanding
        .getByText("SYNTHETIC_UNDERSTANDING_SOURCE", { exact: true })
        .waitFor();
      const question = understanding.getByRole("textbox", {
        name: "针对当前资料的问题",
        exact: true,
      });
      await question.fill("SYNTHETIC_UNDERSTANDING_DRAFT");
      const remove = page.getByRole("button", {
        name: entry === "card" ? "删除资料" : "删除此资料",
        exact: true,
      });
      const before = mutations.length;
      if (entry === "card") {
        const back = page.getByRole("button", {
          name: "返回资料操作",
          exact: true,
        });
        page.once("dialog", async (dialog) => {
          assert.match(dialog.message(), /尚未保存、核对/);
          await dialog.dismiss();
        });
        await back.click();
        assert.equal(mutations.length, before);
        assert.equal(
          await question.inputValue(),
          "SYNTHETIC_UNDERSTANDING_DRAFT",
        );
        page.once("dialog", async (dialog) => {
          assert.match(dialog.message(), /尚未保存、核对/);
          await dialog.accept();
        });
        await back.click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "帮我理解", exact: true })
          .click();
        assert.equal(
          await question.inputValue(),
          "SYNTHETIC_UNDERSTANDING_DRAFT",
        );
        page.once("dialog", async (dialog) => {
          assert.match(dialog.message(), /尚未保存、核对/);
          await dialog.accept();
        });
        await back.click();
      }
      page.once("dialog", async (dialog) => {
        assert.match(
          dialog.message(),
          entry === "inline" ? /未保存/ : /确认移入回收站/,
        );
        await dialog.dismiss();
      });
      await remove.click();
      assert.equal(mutations.length, before);
      if (entry === "inline")
        assert.equal(
          await question.inputValue(),
          "SYNTHETIC_UNDERSTANDING_DRAFT",
        );
      page.once("dialog", async (dialog) => {
        assert.match(
          dialog.message(),
          entry === "inline" ? /未保存/ : /确认移入回收站/,
        );
        await dialog.accept();
      });
      const conflict = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/local/v2/materials/withdraw") &&
          response.status() === 409,
      );
      const readback =
        entry === "card"
          ? page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname ===
                  "/api/local/v2/materials/lifecycle" &&
                response.status() === 200,
            )
          : null;
      await remove.click();
      await conflict;
      if (entry === "card") {
        const current = await (await readback).json();
        assert.equal(current.lifecycle.state, "withdrawn");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.getByText("资料回收站", { exact: true }).click();
        await page
          .getByRole("button", { name: "刷新本人回收站", exact: true })
          .click();
        await page
          .getByRole("button", { name: "恢复到本人资料", exact: true })
          .click();
        await page
          .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
          .click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "帮我理解", exact: true })
          .click();
      } else {
        await page
          .locator(".material-lifecycle-panel")
          .getByRole("button", { name: "重试", exact: true })
          .first()
          .click();
        await page
          .getByRole("button", { name: "恢复此资料", exact: true })
          .waitFor();
        await understanding.waitFor({ state: "hidden" });
        assert.equal(
          await page
            .locator(
              '.material-understanding textarea[aria-label="针对当前资料的问题"]',
            )
            .inputValue(),
          "SYNTHETIC_UNDERSTANDING_DRAFT",
        );
        await page
          .getByRole("button", { name: "恢复此资料", exact: true })
          .click();
      }
      await understanding.waitFor({ state: "visible" });
      assert.equal(
        await question.inputValue(),
        "SYNTHETIC_UNDERSTANDING_DRAFT",
      );
      assert.equal(
        withdrawInputs.filter(
          (row) => row.scenario === "/delete-understanding-" + entry,
        ).length,
        1,
        "cancel sends nothing and 409 readback/restore never resends withdrawal",
      );
      assert.deepEqual(f.errors, []);
    } finally {
      await f.context.close();
    }
  });

test("combined inline delete consent does not discard an understanding draft changed while awaiting receipt", async () => {
  const f = await open("delete-understanding-race");
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const { page } = f;
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    await page.evaluate(() => {
      window.__enable();
      window.__inline();
    });
    await page
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    const understanding = page.getByRole("region", {
      name: "帮我理解当前资料",
      exact: true,
    });
    await page.getByRole("button", { name: "需要讲解？", exact: true }).click();
    const question = understanding.getByRole("textbox", {
      name: "针对当前资料的问题",
      exact: true,
    });
    await question.fill("CONSENTED_DRAFT");
    await page.route("**/api/local/v2/materials/withdraw", async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    let confirmations = 0;
    page.on("dialog", async (dialog) => {
      confirmations++;
      await (confirmations === 1 ? dialog.accept() : dialog.dismiss());
    });
    const posted = page.waitForRequest((request) =>
      request.url().endsWith("/materials/withdraw"),
    );
    await page.getByRole("button", { name: "删除此资料", exact: true }).click();
    await posted;
    await question.fill("NEW_UNDERSTANDING_DRAFT_AFTER_CONSENT");
    release();
    await page
      .getByRole("button", { name: "恢复此资料", exact: true })
      .waitFor();
    // Background withdrawal keeps the editor mounted and hides its unavailable source.
    // No content is discarded, so it needs no second discard confirmation. The
    // hidden-input and post-restore assertions below protect the newer draft.
    assert.equal(
      confirmations,
      1,
      "background withdrawal retains the editor instead of requiring discard consent",
    );
    assert.equal(
      await page
        .locator(
          '.material-understanding textarea[aria-label="针对当前资料的问题"]',
        )
        .inputValue(),
      "NEW_UNDERSTANDING_DRAFT_AFTER_CONSENT",
    );
    await page.getByRole("button", { name: "恢复此资料", exact: true }).click();
    await understanding.waitFor({ state: "visible" });
    assert.equal(
      await question.inputValue(),
      "NEW_UNDERSTANDING_DRAFT_AFTER_CONSENT",
    );
    assert.deepEqual(f.errors, []);
  } finally {
    release();
    await f.context.close();
  }
});
