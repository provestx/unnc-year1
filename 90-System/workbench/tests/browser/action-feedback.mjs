// Isolated Chromium check of press/pending/nav feedback. No Worker, D1, or models.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../", import.meta.url)),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright"),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-action-feedback-")),
  bundle = path.join(temporary, "app.js"),
  css = fs.readFileSync(path.join(app, "app/action-feedback.css"), "utf8"),
  evidence =
    process.env.ACTION_FEEDBACK_EVIDENCE || "/tmp/unnc-action-feedback";
fs.mkdirSync(evidence, { recursive: true });
fs.chmodSync(temporary, 0o700);

await build({
  stdin: {
    contents: `import {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {ActionControl, ActionLive, ActionPressRoot, WorkbenchNavProgress} from "./components/action-control.tsx";
      import {useActionPending} from "./hooks/use-action-pending.ts";
      import {useWorkbenchLocation} from "./hooks/use-workbench-location.ts";
      function SlowLegacy() {
        const [busy, setBusy] = useState(false);
        return <button id="legacy" aria-busy={busy || undefined} onClick={async () => {
          await new Promise((resolve) => setTimeout(resolve, 450));
          setBusy(true);
        }}>刷新进度</button>;
      }
      function ImmediateAction() {
        const {pending, result, run} = useActionPending();
        return <>
          <ActionControl id="cancel" pending={pending} pendingLabel="正在取消…" onClick={() => run(() => new Promise((resolve) => setTimeout(() => resolve("已取消处理"), 800)))}>取消处理</ActionControl>
          <ActionLive result={result} />
        </>;
      }
      function NavDemo() {
        const nav = useWorkbenchLocation(() => false);
        return <button id="nav" onClick={() => nav.navigate({view:"tasks"})}>任务中心</button>;
      }
      function App() {
        return <>
          <ActionPressRoot />
          <WorkbenchNavProgress />
          <ImmediateAction />
          <SlowLegacy />
          <NavDemo />
        </>;
      }
      createRoot(document.getElementById("root")).render(<App/>);`,
    sourcefile: "synthetic-action-feedback.tsx",
    loader: "tsx",
    resolveDir: app,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: bundle,
  alias: { "@": app },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const script = fs.readFileSync(bundle);
const server = http.createServer((request, response) => {
  if (request.url === "/app.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(script);
  } else {
    response.setHeader("Content-Type", "text/html");
    response.end(
      `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const chrome =
  process.env.CHROMIUM_EXECUTABLE ||
  (fs.existsSync("/usr/bin/chromium")
    ? "/usr/bin/chromium"
    : "/usr/local/bin/google-chrome");
const browser = await chromium.launch({
  headless: true,
  executablePath: chrome,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.goto(origin);
await page.locator("#cancel").waitFor();

const measure = (selector, probe) =>
  page.evaluate(
    async ({ selector, probe }) => {
      const node = document.querySelector(selector);
      const started = performance.now();
      let first = null;
      const finish = (kind) => {
        if (first) return;
        first = { kind, ms: performance.now() - started };
      };
      const observer = new MutationObserver(() => {
        if (probe.includes("busy") && node.getAttribute("aria-busy") === "true")
          finish("aria-busy");
        if (
          probe.includes("pressed") &&
          node.getAttribute("data-action-pressed") === "true"
        )
          finish("pressed");
        if (
          probe.includes("nav") &&
          document.documentElement.hasAttribute("data-workbench-navigating")
        )
          finish("navigating");
        if (probe.includes("text") && /正在/.test(node.textContent || ""))
          finish("text");
      });
      observer.observe(document.documentElement, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
      });
      if (probe.includes("pressed")) {
        node.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerId: 1,
            pointerType: "mouse",
          }),
        );
      } else node.click();
      const deadline = Date.now() + 2000;
      while (!first && Date.now() < deadline)
        await new Promise((resolve) => requestAnimationFrame(resolve));
      observer.disconnect();
      return first;
    },
    { selector, probe },
  );

const pressed = await measure("#cancel", "pressed");
const pending = await measure("#cancel", "busy,text");
await page.getByRole("status").filter({ hasText: "已取消处理" }).waitFor();
const legacy = await measure("#legacy", "busy");
const nav = await measure("#nav", "nav");
const reduced = await page.emulateMedia({ reducedMotion: "reduce" });
void reduced;
const reducedSpinner = await page.evaluate(() => {
  const node = document.createElement("button");
  node.setAttribute("aria-busy", "true");
  document.body.append(node);
  const animation = getComputedStyle(node, "::after").animationName;
  node.remove();
  return animation;
});
const size = await page.evaluate(() => {
  const node = document.createElement("button");
  node.textContent = "开始复习";
  node.style.cssText =
    "display:inline-flex;align-items:center;font:16px sans-serif;padding:8px 12px";
  document.body.append(node);
  const idle = node.getBoundingClientRect();
  node.setAttribute("aria-busy", "true");
  const busy = node.getBoundingClientRect();
  const after = getComputedStyle(node, "::after");
  const measured = {
    idleW: idle.width,
    busyW: busy.width,
    idleH: idle.height,
    busyH: busy.height,
    position: after.position,
  };
  node.remove();
  return measured;
});

const table = {
  pressed,
  pending,
  legacy,
  nav,
  reducedSpinner,
  size,
  errors,
};
fs.writeFileSync(
  path.join(evidence, "click-to-feedback.json"),
  JSON.stringify(table, null, 2),
);
assert.equal(errors.length, 0, errors.join("\n"));
assert.ok(pressed && pressed.ms < 32, "press is same-frame: " + pressed?.ms);
assert.ok(pending && pending.ms < 50, "pending is immediate: " + pending?.ms);
assert.ok(legacy && legacy.ms > 300, "legacy waits for the delayed setState");
assert.ok(nav && nav.ms < 50, "route progress is immediate: " + nav?.ms);
assert.match(reducedSpinner, /none/i);
assert.equal(size.position, "absolute");
assert.equal(size.idleW, size.busyW);
assert.equal(size.idleH, size.busyH);
await browser.close();
await new Promise((resolve) => server.close(resolve));
console.log(JSON.stringify(table, null, 2));
