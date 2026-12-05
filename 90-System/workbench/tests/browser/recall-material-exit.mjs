// A selected recall material used to stay stuck: 更换 only expanded the
// picker, and the empty 练习课件 option was disabled. The student can leave
// that selection from the summary and from the expanded picker.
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
const materialId = "11111111-1111-4111-8111-111111111111";
const accountId = "22222222-2222-4222-8222-222222222222";
const courseId = "33333333-3333-4333-8333-333333333333";
const filename = "04A_政府干预_讲义.pdf";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-recall-exit-"));
const harness = `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Stage2Workspace } from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
import ${JSON.stringify(path.join(app, "app/paper-workbench.css"))};
import ${JSON.stringify(path.join(app, "app/warm-study-atelier.css"))};
import ${JSON.stringify(path.join(app, "app/stage2-workspace.css"))};
import ${JSON.stringify(path.join(app, "app/practice-workspace.css"))};
import ${JSON.stringify(path.join(app, "app/sidebar-root-navigation.css"))};

const material = {
  materialVersionId: ${JSON.stringify(materialId)},
  filename: ${JSON.stringify(filename)},
  displayName: ${JSON.stringify(filename)},
  courseId: ${JSON.stringify(courseId)},
  committedAt: "2026-11-26T08:04:16.000Z",
  uploadedAt: "2026-11-26T08:04:16.000Z",
  originalId: "44444444-4444-4444-8444-444444444444",
  sourceReady: "questions",
};
const principal = {
  kind: "account",
  accountId: ${JSON.stringify(accountId)},
  dataOwner: ${JSON.stringify(accountId)},
  username: "synthetic",
  role: "user",
  capabilities: ["own:uploads:write", "own:learning:write"],
  grantRevision: "one",
};

function App() {
  const [mid, setMid] = useState(${JSON.stringify(materialId)});
  return (
    <div className="paper-workbench">
      <main className="workspace practice-page">
        <Stage2Workspace
          presentation="practice"
          principal={principal}
          csrfToken="synthetic"
          mode="synthetic"
          learningEnabled={false}
          learningMode="disabled"
          practiceMode="recall"
          practiceMaterialVersionId={mid || undefined}
          onPractice={(_session, _mode, next) => setMid(next || "")}
          onChanged={() => {}}
          onProtectionChange={() => {}}
        />
      </main>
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
const courses = {
  contractVersion: "unnc-stage2-v1",
  courses: [
    {
      courseId,
      academicYear: "2026-2027",
      term: "semester_1",
      name: "测试",
      code: "TEST",
      aliases: [],
    },
  ],
};
const materials = {
  contractVersion: "unnc-stage2-v1",
  materials: [
    {
      materialVersionId: materialId,
      filename,
      displayName: filename,
      courseId,
      committedAt: "2026-11-26T08:04:16.000Z",
      uploadedAt: "2026-11-26T08:04:16.000Z",
      originalId: "44444444-4444-4444-8444-444444444444",
      sourceReady: "questions",
    },
  ],
};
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
  if (url.pathname === "/api/local/v2/courses") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Workbench-Read-Owner", accountId);
    response.setHeader("X-Workbench-Read-Grant", "one");
    response.end(JSON.stringify(courses));
    return;
  }
  if (url.pathname === "/api/local/v2/materials/mine") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(materials));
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
  if (url.pathname === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
    return;
  }
  response.statusCode = 404;
  response.setHeader("Content-Type", "application/json");
  response.end("{}");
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

async function openSelected(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page
    .locator(".practice-current-source", { hasText: filename })
    .waitFor();
  return errors;
}

async function assertUnselected(page) {
  await page
    .getByRole("heading", { name: "开始回忆练习", exact: true })
    .waitFor();
  assert.equal(await page.getByText("当前资料：").count(), 0);
  const picker = page.locator(
    ".practice-root-entry select[aria-label='练习课件']",
  );
  await picker.waitFor();
  assert.equal(await picker.inputValue(), "");
  assert.equal(
    await page.locator(".stage2-workspace").getAttribute("data-practice-root"),
    "true",
  );
}

test("the compact recall selector can exit the selected material", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = await openSelected(page);
  await page.screenshot({
    path: "/opt/cursor/artifacts/recall-material-selected.png",
  });
  await page.getByRole("button", { name: "退出当前课件", exact: true }).click();
  await assertUnselected(page);
  await page.screenshot({
    path: "/opt/cursor/artifacts/recall-material-exited.png",
  });
  assert.deepEqual(errors, []);
  await page.close();
});

test("the expanded 练习课件 menu can clear the selected material", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = await openSelected(page);
  await page.getByRole("button", { name: "更换", exact: true }).click();
  const menu = page.locator(
    ".practice-material-picker select[aria-label='练习课件']",
  );
  await menu.waitFor();
  assert.equal(await menu.inputValue(), materialId);
  await page.screenshot({
    path: "/opt/cursor/artifacts/recall-material-expanded.png",
  });
  await menu.selectOption({ label: "不选择课件" });
  await assertUnselected(page);
  assert.deepEqual(errors, []);
  await page.close();
});
