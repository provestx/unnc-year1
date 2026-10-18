// Real React/Chromium with synthetic loopback metadata only; no models or D1.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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
  contributor: null,
}));
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { Stage2Workspace } from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
const root = createRoot(document.getElementById("root"));
const props = { presentation: "courses", principal: { kind: "account", accountId: "99999999-9999-4999-8999-999999999999", dataOwner: "99999999-9999-4999-8999-999999999999", username: "synthetic", role: "user", capabilities: ["own:uploads:write", "own:intake:confirm"], grantRevision: "one" }, csrfToken: "synthetic", mode: "disabled", currentCourseId: ${JSON.stringify(A)}, onChanged() {}, onProtectionChange() {} };
window.__course = (course) => { props.currentCourseId = course; root.render(<Stage2Workspace {...props} />); };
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
const reads = new Map();
const mutations = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "POST") mutations.push(url.pathname);
  const json = (value, code = 200) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    res.writeHead(200, {
      "Content-Type": url.pathname.endsWith("js")
        ? "application/javascript"
        : "text/css",
    });
    res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (url.pathname === "/api/local/v2/courses")
    return json({ contractVersion: "unnc-stage2-v1", courses });
  if (url.pathname === "/api/local/v2/materials/mine") {
    assert.equal(req.headers["x-workbench-material-course"], "1");
    const scenario = new URL(req.headers.referer).pathname;
    reads.set(scenario, (reads.get(scenario) ?? 0) + 1);
    if (scenario === "/retry" && reads.get(scenario) === 1)
      return json({}, 503);
    return json({
      contractVersion: "unnc-stage2-v1",
      materials: scenario === "/empty" ? [] : materials,
    });
  }
  if (url.pathname === "/api/local/v2/materials/preview")
    return json({ contractVersion: "unnc-stage2-v1", personalOriginal: null });
  if (url.pathname.startsWith("/api/")) return json({}, 503);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px} [hidden]{display:none!important}</style></head><body><div id="root"></div><script src="/harness.js"></script></body></html>',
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
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/" + scenario);
  return { context, page, external, errors };
}
test("current-course default, explicit all courses, course changes and mobile details stay isolated", async () => {
  const f = await open("courses");
  const { page } = f;
  try {
    const list = page.getByRole("region", {
      name: "本人已上传课件",
      exact: true,
    });
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(await list.getByRole("button").count(), 1);
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .click();
    await page
      .getByRole("region", { name: "当前本人课件", exact: true })
      .waitFor();
    await page.evaluate((course) => window.__course(course), B);
    await list
      .getByRole("button", { name: "A-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("region", { name: "当前本人课件", exact: true })
        .isVisible(),
      false,
    );
    await list.getByLabel("资料课程范围").selectOption("all");
    assert.equal(await list.getByRole("button").count(), 3);
    await page
      .getByRole("region", { name: "当前本人课件", exact: true })
      .waitFor();
    await page.evaluate((course) => window.__course(course), A);
    await list
      .getByRole("button", { name: "B-misleading-name.pdf", exact: true })
      .waitFor();
    assert.equal(await list.getByLabel("资料课程范围").inputValue(), "current");
    await page.evaluate(() => window.__course("ECON"));
    assert.equal(await list.getByRole("button").count(), 1);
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
        .getByText("当前课程暂无已上传课件。", { exact: true })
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
      .getByText("当前课程暂无已上传课件。", { exact: true })
      .waitFor();
    assert.equal(await empty.page.getByRole("alert").count(), 0);
  } finally {
    await empty.context.close();
  }
});
