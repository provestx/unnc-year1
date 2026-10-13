import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "/workspace/unnc-focus-proof/90-System/workbench/node_modules/playwright/index.mjs";
import { testWorker } from "/workspace/unnc-focus-proof/90-System/workbench/tests/browser/fixture.mjs";

const evidence = path.dirname(import.meta.filename);
const app = "/workspace/unnc-focus-proof/90-System/workbench";
const worker = await testWorker();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const checks = [], errors = [], external = [];
const report = {
  kind: "Additional deterministic browser diagnostic; synthetic focus/visibility events are not real tab or OS app switching",
  browser: browser.version(),
  sources: Object.fromEntries(["app/page.tsx", "dist/server/index.js", "dist/server/BUILD_ID"].map(file => [file, createHash("sha256").update(fs.readFileSync(path.join(app, file))).digest("hex")])),
  checks, errors, external,
};
const save = () => fs.writeFileSync(path.join(evidence, "candidate-caret-report.json"), JSON.stringify(report, null, 2) + "\n");
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
page.on("pageerror", e => errors.push(e.message));
await ctx.route("**/*", route => new URL(route.request().url()).origin === worker.url ? route.continue() : (external.push(route.request().url()), route.abort()));
const selector = ".answer-input";
async function shot(name) { await page.screenshot({ path: path.join(evidence, `candidate-caret-${name}.png`), fullPage: true }); }
async function probe() {
  return page.locator(selector).evaluate(input => ({
    sameInput: input === window.__caretOriginal,
    originalConnected: window.__caretOriginal?.isConnected,
    active: document.activeElement === input,
    activeTag: document.activeElement?.tagName,
    value: input.value,
    start: input.selectionStart,
    end: input.selectionEnd,
    direction: input.selectionDirection,
    inert: Boolean(input.closest("[inert]")),
    visibility: getComputedStyle(input).visibility,
    hasRects: input.getClientRects().length > 0,
    loader: Boolean(document.querySelector("[data-workbench-loading-screen]")),
    privacyHidden: document.documentElement.hasAttribute("data-workbench-session-hidden"),
    revalidating: document.documentElement.hasAttribute("data-workbench-revalidating"),
    url: location.href,
    scrollY,
  }));
}
async function prepare() {
  await page.locator(selector).fill("SYNTHETIC_UNSAVED_CARET_ANSWER");
  await page.locator(selector).evaluate(input => {
    window.__caretOriginal = input;
    input.focus();
    input.setSelectionRange(10, 19, "backward");
    scrollTo(0, Math.min(320, document.documentElement.scrollHeight - innerHeight));
  });
  return probe();
}
async function trigger(kind) {
  await page.evaluate(kind => {
    if (kind === "visibilitychange") {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.visibilityState;
    } else {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    }
  }, kind);
}
async function hold() {
  let release, arrive;
  const gate = new Promise(r => release = r), arrived = new Promise(r => arrive = r);
  const jobs = [];
  const handler = route => {
    const job = (async () => { const response = await route.fetch(); arrive(); await gate; await route.fulfill({ response }); })();
    jobs.push(job);
    return job;
  };
  await page.route("**/auth/me", handler);
  return { arrived, async close() { release(); await Promise.all(jobs); await page.unroute("**/auth/me", handler); } };
}
try {
  await page.goto(worker.url + "/auth/login");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("synthetic-admin-only");
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
  await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
  await page.goto(worker.url + "/practice/mastery");
  await page.getByRole("button", { name: "开始掌握检测", exact: true }).click();
  await page.locator(selector).waitFor();
  await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
  for (const kind of ["focus", "visibilitychange"]) {
    const before = await prepare();
    await shot(`${kind}-ready`);
    const held = await hold();
    try {
      await trigger(kind);
      await held.arrived;
      await page.waitForTimeout(80);
      await page.keyboard.type("Z");
      const pending = await probe();
      await shot(`${kind}-pending`);
      await held.close();
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-workbench-revalidating"));
      const after = await probe();
      await shot(`${kind}-restored`);
      await page.keyboard.type("!");
      const edited = await probe();
      const expected = before.value.slice(0, before.start) + "!" + before.value.slice(before.end);
      const pass = pending.inert && !pending.loader && !pending.privacyHidden && pending.visibility === "visible" && pending.value === before.value && after.sameInput && after.active && !after.inert && !after.loader && !after.privacyHidden && after.visibility === "visible" && after.start === before.start && after.end === before.end && after.direction === before.direction && after.value === before.value && edited.value === expected && pending.url === before.url && after.url === before.url && Math.abs(after.scrollY - before.scrollY) <= 1 && Math.abs(pending.scrollY - before.scrollY) <= 1;
      checks.push({ name: `${kind}-caret-and-editability`, before, pending, after, edited, expected, pass });
      save();
    } finally { await held.close(); }
  }
  const before = await prepare();
  const failure = route => route.fulfill({ status: 503, json: { error: "SYNTHETIC_SESSION_UNAVAILABLE" } });
  await page.route("**/auth/me", failure);
  await trigger("focus");
  await page.locator(".session-unconfirmed").waitFor();
  const failed = await probe();
  const errorVisible = await page.locator(".session-unconfirmed").isVisible();
  await shot("503-honest-error");
  await page.unroute("**/auth/me", failure);
  await page.getByRole("button", { name: "重新检查会话", exact: true }).click();
  await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
  const after = await probe();
  await shot("503-recovered-caret");
  checks.push({ name: "503-privacy-and-caret-recovery", before, failed, after, errorVisible, pass: errorVisible && failed.originalConnected && failed.inert && failed.privacyHidden && failed.visibility === "hidden" && after.sameInput && after.active && !after.inert && !after.privacyHidden && !after.loader && after.visibility === "visible" && after.value === before.value && after.start === before.start && after.end === before.end && after.direction === before.direction && after.url === before.url && Math.abs(after.scrollY - before.scrollY) <= 1 });
  save();
} finally {
  save();
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await worker.close();
}
assert.deepEqual(errors, []);
assert.deepEqual(external, []);
assert.equal(checks.length, 3);
assert.ok(checks.every(check => check.pass), "Inspect candidate-caret-report.json and screenshots");
