import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "/workspace/unnc-focus-proof/90-System/workbench/node_modules/playwright/index.mjs";
import { testWorker } from "/workspace/unnc-focus-proof/90-System/workbench/tests/browser/fixture.mjs";

const app = "/workspace/unnc-focus-proof/90-System/workbench";
const evidence = path.dirname(import.meta.filename);
const worker = await testWorker();
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
const checks = [], errors = [], external = [];
const report = { kind: "Only synthetic 503 mobile error layout and retry; no complete focus suite rerun and no real-tab acceptance", browser: browser.version(), sources: Object.fromEntries(["app/page.tsx", "app/globals.css", "dist/server/index.js", "dist/server/BUILD_ID"].map(file => [file, createHash("sha256").update(fs.readFileSync(path.join(app, file))).digest("hex")])), checks, errors, external };
const save = () => fs.writeFileSync(path.join(evidence, "candidate-mobile-session-error-report.json"), JSON.stringify(report, null, 2) + "\n");
try {
  for (const width of [390, 320]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    await ctx.route("**/*", route => new URL(route.request().url()).origin === worker.url ? route.continue() : (external.push(route.request().url()), route.abort()));
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名", { exact: true }).fill("admin");
    await page.getByLabel("密码", { exact: true }).fill("synthetic-admin-only");
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    await page.locator(".page-heading").waitFor();
    await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
    await page.goto(worker.url + "/practice/mastery");
    await page.getByRole("button", { name: "开始掌握检测", exact: true }).click();
    await page.locator(".answer-input").waitFor();
    await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
    const readyDocumentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const value = `SYNTHETIC_MOBILE_ERROR_DRAFT_${width}`;
    await page.locator(".answer-input").fill(value);
    await page.locator(".answer-input").evaluate(input => { window.__errorOriginalInput = input; input.focus(); input.setSelectionRange(10,20,"backward"); });
    const afterInputDocumentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const failure = route => route.fulfill({ status: 503, json: { error: "SYNTHETIC_SESSION_UNAVAILABLE" } });
    await page.route("**/auth/me", failure);
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
    await page.locator(".session-unconfirmed").waitFor();
    const layout = await page.locator(".session-unconfirmed").evaluate(panel => {
      const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      const header = panel.querySelector("h1"), input = document.querySelector(".answer-input");
      const headerStyle = getComputedStyle(header);
      const children = [...panel.children].map(element => ({ tag: element.tagName, bounds: rect(element), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
      return { overflowElements: [...document.querySelectorAll("body *")].map(element => ({ tag: element.tagName, className: typeof element.className === "string" ? element.className : "", rect: rect(element), width: getComputedStyle(element).width, minWidth: getComputedStyle(element).minWidth, visibility: getComputedStyle(element).visibility })).filter(item => item.rect.right > innerWidth + 1 || item.rect.left < -1).sort((a,b) => b.rect.right - a.rect.right).slice(0,30), viewport: innerWidth, flexDirection: getComputedStyle(panel).flexDirection, alignItems: getComputedStyle(panel).alignItems, bounds: rect(panel), header: { bounds: rect(header), fontSize: parseFloat(headerStyle.fontSize), lineHeight: parseFloat(headerStyle.lineHeight), text: header.textContent }, children, documentWidth: document.documentElement.scrollWidth, panelScrollWidth: panel.scrollWidth, panelClientWidth: panel.clientWidth, privateInput: { sameInput: input === window.__errorOriginalInput, originalConnected: window.__errorOriginalInput?.isConnected, visibility: getComputedStyle(input).visibility, inert: Boolean(input.closest("[inert]")), value: input.value }, privacyHidden: document.documentElement.hasAttribute("data-workbench-session-hidden") };
    });
    const privateControlsInitial = await page.locator(".question-actions button, .history-all-button").evaluateAll(elements => elements.map(element => ({ text: element.textContent, visibility: getComputedStyle(element).visibility, transitionProperty: getComputedStyle(element).transitionProperty, transitionDuration: getComputedStyle(element).transitionDuration })));
    await page.waitForTimeout(300);
    const privateControlsAfter300ms = await page.locator(".question-actions button, .history-all-button").evaluateAll(elements => elements.map(element => ({ text: element.textContent, visibility: getComputedStyle(element).visibility, transitionProperty: getComputedStyle(element).transitionProperty, transitionDuration: getComputedStyle(element).transitionDuration })));
    const retryVisible = await page.getByRole("button", { name: "重新检查会话", exact: true }).isVisible();
    const loginVisible = await page.getByRole("link", { name: "重新登录", exact: true }).isVisible();
    await page.screenshot({ path: path.join(evidence, `candidate-mobile-session-error-${width}.png`), fullPage: true });
    await page.unroute("**/auth/me", failure);
    await page.getByRole("button", { name: "重新检查会话", exact: true }).click();
    await page.locator("#workbench-session-validation").waitFor({ state: "detached" });
    const recovered = await page.locator(".answer-input").evaluate(input => ({ sameInput: input === window.__errorOriginalInput, active: document.activeElement === input, selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, selectionDirection: input.selectionDirection, value: input.value, visibility: getComputedStyle(input).visibility, inert: Boolean(input.closest("[inert]")), privacyHidden: document.documentElement.hasAttribute("data-workbench-session-hidden"), loader: Boolean(document.querySelector("[data-workbench-loading-screen]")) }));
    await page.screenshot({ path: path.join(evidence, `candidate-mobile-session-recovered-${width}.png`), fullPage: true });
    const noOverflow = layout.documentWidth <= width && layout.bounds.left >= 0 && layout.bounds.right <= width && layout.panelScrollWidth <= layout.panelClientWidth && layout.children.every(child => child.bounds.left >= 0 && child.bounds.right <= width && child.scrollWidth <= child.clientWidth);
    const readable = layout.header.bounds.width >= 200 && layout.header.bounds.height <= layout.header.lineHeight * 2 + 1;
    const privateControlsHiddenImmediately = privateControlsInitial.every(control => control.visibility === "hidden");
    const pass = privateControlsHiddenImmediately && recovered.active && recovered.selectionStart === 10 && recovered.selectionEnd === 20 && recovered.selectionDirection === "backward" && layout.flexDirection === "column" && layout.alignItems === "stretch" && noOverflow && readable && retryVisible && loginVisible && layout.privacyHidden && layout.privateInput.sameInput && layout.privateInput.originalConnected && layout.privateInput.visibility === "hidden" && layout.privateInput.inert && layout.privateInput.value === value && recovered.sameInput && recovered.value === value && recovered.visibility === "visible" && !recovered.inert && !recovered.privacyHidden && !recovered.loader;
    checks.push({ name: `mobile-503-layout-and-retry-${width}`, width, readyDocumentWidth, afterInputDocumentWidth, privateControlsInitial, privateControlsAfter300ms, layout, retryVisible, loginVisible, recovered, privateControlsHiddenImmediately, noOverflow, readable, pass });
    save();
    await ctx.close();
  }
} finally {
  save();
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await worker.close();
}
assert.deepEqual(errors, []);
assert.deepEqual(external, []);
assert.equal(checks.length, 2);
assert.ok(checks.every(check => check.pass), "Inspect mobile layout raw report and screenshots");
