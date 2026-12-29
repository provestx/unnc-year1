// Recall practice and the materials page share one browser location.
// Choosing a practice material must not open that material when the student
// later arrives on 课程与资料. An explicit open keeps the list and the detail
// panel both fully on screen, under the studio bar.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-materials-detail-"));
const harness = `
import { createRoot } from "react-dom/client";
import { useWorkbenchLocation } from ${JSON.stringify(path.join(app, "hooks/use-workbench-location.ts"))};
import { MaterialActionsCard } from ${JSON.stringify(path.join(app, "app/materials/MaterialActionsCard.tsx"))};
import { WorkbenchBrand } from ${JSON.stringify(path.join(app, "components/workbench-brand.tsx"))};
import ${JSON.stringify(path.join(app, "app/design-tokens.css"))};
import ${JSON.stringify(path.join(app, "app/paper-workbench.css"))};
import ${JSON.stringify(path.join(app, "app/warm-study-atelier.css"))};
import ${JSON.stringify(path.join(app, "app/stage2-workspace.css"))};

const material = {
  materialVersionId: ${JSON.stringify(materialId)},
  filename: "04A_政府干预_讲义_政府干预_讲义_政府干预_讲义.pdf",
  displayName: "04A_政府干预_讲义_政府干预_讲义_政府干预_讲义.pdf",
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
  capabilities: ["own:uploads:write"],
  grantRevision: "one",
};

function App() {
  const { location, navigate } = useWorkbenchLocation(() => false);
  const open =
    location.view === "courses" && location.mid === material.materialVersionId;
  return (
    <div className="paper-workbench">
      <nav className="studio-topbar" aria-label="书桌主导航">
        <div className="studio-topbar-inner">
          <button type="button" className="studio-brand-trigger" aria-label="返回今天">
            <WorkbenchBrand />
          </button>
          <div className="studio-nav-links">
            <button
              type="button"
              className="studio-nav-tab"
              onClick={() => navigate({ view: "courses" })}
            >
              课程与资料
            </button>
            <button
              type="button"
              className="studio-nav-tab"
              onClick={() =>
                navigate({
                  view: "courses",
                  ctab: "materials",
                  mid: material.materialVersionId,
                })
              }
            >
              打开这份资料
            </button>
          </div>
          <div className="studio-topbar-actions">
            <button type="button" className="studio-avatar-chip">
              <span className="studio-avatar-dot">P</span>
              <span className="studio-avatar-name">synthetic</span>
            </button>
          </div>
        </div>
      </nav>
      <main id="workbench-main" className="workspace course-workspace">
        <section id="owned-material-library" aria-label="资料目录">
          <h3>资料目录</h3>
          <p>{material.filename}</p>
          <button onClick={() => navigate({
            view: "courses", ctab: "materials", mid: material.materialVersionId,
          })}>
            资料详情
          </button>
        </section>
        {open ? (
          <MaterialActionsCard
            material={material}
            courseName="测试"
            principal={principal}
            csrfToken="synthetic"
            learningEnabled
            lifecycleEnabled={false}
            mode="synthetic"
            onClose={() => navigate({ mid: "" })}
            onChanged={() => {}}
            onMaterialChange={() => {}}
            onProtectionChange={() => {}}
            onBeforeWithdraw={async () => true}
          />
        ) : null}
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

for (const width of [390, 1440]) {
  test(`material detail keeps forward and reverse Tab inside and returns focus at ${width}px`, async (t) => {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    t.after(() => page.close());
    await page.goto(`${origin}/practice/recall?mid=${materialId}`);
    const opener = page.getByRole("button", { name: "资料详情", exact: true });
    await opener.click();
    const drawer = page.getByRole("dialog", { name: /政府干预/ });
    await drawer.waitFor();
    assert.equal(await drawer.getAttribute("aria-modal"), "true");
    const focus = () => drawer.evaluate((panel) => {
      const node = document.activeElement;
      const box = node.getBoundingClientRect();
      const target = document.elementFromPoint(
        box.x + box.width / 2, box.y + box.height / 2,
      );
      return {
        inside: panel.contains(node),
        visible: node.contains(target),
        title: node === panel.querySelector("h3"),
      };
    });
    assert.equal((await focus()).title, true);
    for (const key of ["Shift+Tab", "Tab"]) {
      let steps = 0;
      let current;
      do {
        await page.keyboard.press(key);
        current = await focus();
        assert.equal(current.inside, true);
        assert.equal(current.visible, true);
        assert.ok(++steps < 20, "keyboard focus cycles through the drawer");
      } while (!current.title);
      assert.ok(steps > 2, "the other drawer controls remain reachable");
    }
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await page.locator("#owned-material-library button:focus").waitFor();
    assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
    assert.equal(new URL(page.url()).searchParams.has("mid"), false);
  });
}

test("recall practice material selection does not auto-open the materials detail", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/practice/recall?mid=${materialId}`);
  await page.waitForFunction(
    (id) =>
      location.pathname === "/practice/recall" &&
      new URLSearchParams(location.search).get("mid") === id,
    materialId,
  );
  await page.getByRole("button", { name: "课程与资料", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/courses");
  assert.equal(new URL(page.url()).searchParams.get("mid"), null);
  assert.equal(await page.locator(".material-actions-card").count(), 0);
  await page.getByRole("heading", { name: "资料目录", exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

test("an intentional materials detail sits with the list below the studio bar", async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/practice/recall?mid=${materialId}`);
  await page.getByRole("button", { name: "打开这份资料", exact: true }).click();
  await page.locator("aside.material-actions-card").waitFor();
  const layout = await page.evaluate(() => {
    const topbar = document
      .querySelector(".studio-topbar")
      .getBoundingClientRect();
    const card = document
      .querySelector(".material-actions-card")
      .getBoundingClientRect();
    const close = document
      .querySelector('[aria-label="关闭资料操作"]')
      .getBoundingClientRect();
    const list = document
      .querySelector("#owned-material-library")
      .getBoundingClientRect();
    const title = document.querySelector(".material-actions-card h3");
    const titleBox = title.getBoundingClientRect();
    const hit = document.elementFromPoint(
      close.left + close.width / 2,
      close.top + close.height / 2,
    );
    return {
      topbarBottom: topbar.bottom,
      cardTop: card.top,
      cardBottom: card.bottom,
      cardLeft: card.left,
      cardRight: card.right,
      closeTop: close.top,
      closeBottom: close.bottom,
      closeHeight: close.height,
      closeHit:
        hit === document.querySelector('[aria-label="关闭资料操作"]') ||
        document.querySelector('[aria-label="关闭资料操作"]').contains(hit),
      titleTop: titleBox.top,
      titleWidth: titleBox.width,
      barHeight: topbar.height,
      listTop: list.top,
      listLeft: list.left,
      listWidth: list.width,
      innerHeight: innerHeight,
      innerWidth: innerWidth,
      font: getComputedStyle(title).fontFamily,
      kicker: getComputedStyle(
        document.querySelector(".material-actions-card header p"),
      ).display,
    };
  });
  assert.equal(new URL(page.url()).searchParams.get("mid"), materialId);
  assert.ok(layout.cardTop >= layout.topbarBottom - 1, JSON.stringify(layout));
  assert.ok(layout.cardTop - layout.topbarBottom <= 28, JSON.stringify(layout));
  assert.ok(
    layout.barHeight >= 48 && layout.barHeight <= 72,
    JSON.stringify(layout),
  );
  assert.ok(layout.closeTop >= layout.topbarBottom - 1, JSON.stringify(layout));
  assert.ok(layout.titleTop >= layout.topbarBottom - 1, JSON.stringify(layout));
  assert.ok(
    layout.closeBottom <= layout.cardBottom + 1,
    JSON.stringify(layout),
  );
  assert.ok(layout.closeHeight >= 32, JSON.stringify(layout));
  assert.equal(layout.closeHit, true, JSON.stringify(layout));
  assert.ok(layout.cardRight <= layout.innerWidth, JSON.stringify(layout));
  assert.ok(
    layout.innerHeight - layout.cardBottom > 40,
    JSON.stringify(layout),
  );
  assert.ok(layout.listTop >= layout.topbarBottom - 1, JSON.stringify(layout));
  assert.ok(layout.listLeft + 80 < layout.cardLeft, JSON.stringify(layout));
  assert.ok(layout.listWidth > 200, JSON.stringify(layout));
  assert.match(layout.font, /Songti SC|Georgia|serif/i);
  assert.equal(layout.kicker, "none");
  assert.ok(
    layout.titleWidth <= layout.cardRight - layout.cardLeft,
    JSON.stringify(layout),
  );
  await page.screenshot({
    path: path.join(
      process.env.BROWSER_EVIDENCE_DIR || temp,
      "materials-detail-layout.png",
    ),
    fullPage: false,
  });
  assert.deepEqual(errors, []);
  await page.close();
});

test("a narrow materials detail stays above the mobile dock with the desktop brand hidden", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/courses?mid=${materialId}`);
  await page.locator("aside.material-actions-card").waitFor();
  const layout = await page.evaluate(() => {
    const topbar = document.querySelector(".studio-topbar");
    const card = document
      .querySelector(".material-actions-card")
      .getBoundingClientRect();
    const close = document
      .querySelector('[aria-label="关闭资料操作"]')
      .getBoundingClientRect();
    const hit = document.elementFromPoint(
      close.left + close.width / 2,
      close.top + Math.min(close.height / 2, 8),
    );
    return {
      brandDisplay: getComputedStyle(
        topbar.querySelector(".studio-brand-trigger"),
      ).display,
      dockPosition: getComputedStyle(topbar).position,
      dockTop: topbar.getBoundingClientRect().top,
      dockBottom: topbar.getBoundingClientRect().bottom,
      cardTop: card.top,
      cardBottom: card.bottom,
      cardLeft: card.left,
      cardRight: card.right,
      cardWidth: card.width,
      closeHeight: close.height,
      closeHit:
        hit === document.querySelector('[aria-label="关闭资料操作"]') ||
        document.querySelector('[aria-label="关闭资料操作"]').contains(hit),
      innerHeight: innerHeight,
      innerWidth: innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  assert.equal(layout.brandDisplay, "none", JSON.stringify(layout));
  assert.equal(layout.dockPosition, "fixed", JSON.stringify(layout));
  assert.equal(layout.dockBottom, layout.innerHeight, JSON.stringify(layout));
  assert.ok(layout.cardTop > 40, JSON.stringify(layout));
  assert.ok(
    Math.abs(layout.dockTop - layout.cardBottom) <= 1,
    JSON.stringify(layout),
  );
  assert.ok(layout.cardLeft <= 1, JSON.stringify(layout));
  assert.ok(layout.cardRight <= layout.innerWidth + 1, JSON.stringify(layout));
  assert.ok(layout.cardWidth > layout.innerWidth * 0.9, JSON.stringify(layout));
  assert.ok(layout.closeHeight >= 32, JSON.stringify(layout));
  assert.equal(layout.closeHit, true, JSON.stringify(layout));
  assert.ok(
    layout.scrollWidth <= layout.innerWidth + 1,
    JSON.stringify(layout),
  );
  await page.screenshot({
    path: path.join(
      process.env.BROWSER_EVIDENCE_DIR || temp,
      "materials-detail-narrow.png",
    ),
  });
  assert.deepEqual(errors, []);
  await page.close();
});
