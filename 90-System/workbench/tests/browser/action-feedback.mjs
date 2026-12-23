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
  css =
    fs.readFileSync(path.join(app, "app/action-feedback.css"), "utf8") +
    fs.readFileSync(path.join(app, "app/account/today-calendar.css"), "utf8") +
    ".spin{animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}",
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
      import {actionPendingProps} from "./lib/action-feedback.ts";
      import {TodayCalendar} from "./app/account/TodayCalendar.tsx";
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
      function QueueRefresh() {
        const {pending, run} = useActionPending();
        return <button id="queue-refresh" type="button" disabled={pending} {...actionPendingProps(pending, {spinner:"icon"})} onClick={() => run(() => new Promise((resolve) => setTimeout(resolve, 4000)))}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={pending ? "spin" : undefined}><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
          刷新进度
        </button>;
      }
      function ReviewList() {
        const {pending, pendingKey, run} = useActionPending();
        const items = [
          {id:"item-a", title:"What association did the study report between time spent on food preparation and fruit and vegetable consumption?"},
          {id:"item-b", title:"What was the study's purpose, and which relationships did it quantitatively assess?"},
        ];
        return <div id="review-list">
          <button id="start-review" type="button" disabled={pending} {...actionPendingProps(pendingKey==="start")}>开始复习</button>
          <ul className="calendar-review-cards">
            {items.map((item) => (
              <li key={item.id}>
                <button type="button" className="review-card" data-card={item.id} disabled={pending}>
                  <span className="calendar-review-label">复习建议</span>
                  <strong>{item.title}</strong>
                </button>
                <button type="button" className="calendar-schedule-primary" data-schedule={item.id} disabled={pending} {...actionPendingProps(pendingKey===item.id)} onClick={() => run(() => new Promise((resolve) => setTimeout(resolve, 4000)), item.id)}>
                  {pendingKey===item.id ? "正在安排…" : "按建议安排"}
                </button>
              </li>
            ))}
          </ul>
          <h2 id="busy-heading" aria-busy="true">标题不应转圈</h2>
          <section id="busy-section" aria-busy="true">容器不应转圈</section>
        </div>;
      }
      const reviews = [
        {id:"item-a", title:"Question A lastword", reason:"上次没有答对", date:"2026-11-10", originalDate:"2026-11-10", deferred:false, deferReason:null, materialVersionId:"11111111-1111-4111-8111-111111111111", sessionId:"22222222-2222-4222-8222-222222222222", answerId:"33333333-3333-4333-8333-333333333333"},
        {id:"item-b", title:"Question B lastword", reason:"上次没有答对", date:"2026-11-10", originalDate:"2026-11-10", deferred:false, deferReason:null, materialVersionId:"11111111-1111-4111-8111-111111111111", sessionId:"44444444-4444-4444-8444-444444444444", answerId:"55555555-5555-4555-8555-555555555555"},
      ];
      function CalendarList() {
        const {pending, pendingKey, run} = useActionPending();
        return <div id="calendar-harness">
          <TodayCalendar
            today="2026-11-10"
            tasks={[]}
            initialView={{selected:"2026-11-10", module:"review"}}
            calendar={{activity:{}, coverage:"complete", reviews, reviewCoverage:"complete", reviewVerified:true}}
            onTask={() => {}}
            onReview={(item) => { window.lastReview=item.id; return run(() => new Promise((resolve) => setTimeout(resolve, 4000)), "review:"+item.sessionId+":"+item.answerId); }}
            onSchedule={(item) => run(() => new Promise((resolve) => setTimeout(resolve, 4000)), "schedule:"+item.id)}
            reviewBusy={pending}
            reviewPendingKey={pendingKey?.startsWith("review:") ? pendingKey.slice(7) : null}
            scheduleBusy={pending}
            schedulePendingId={pendingKey?.startsWith("schedule:") ? pendingKey.slice(9) : null}
          />
        </div>;
      }
      function App() {
        return <>
          <ActionPressRoot />
          <WorkbenchNavProgress />
          <ImmediateAction />
          <SlowLegacy />
          <NavDemo />
          <QueueRefresh />
          <ReviewList />
          <CalendarList />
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
const cancelSize = () =>
  page
    .locator("#cancel")
    .evaluate((button) => [button.offsetWidth, button.offsetHeight]);
const idleSize = await cancelSize();
const pending = await measure("#cancel", "busy,text");
assert.deepEqual(
  await cancelSize(),
  idleSize,
  "pending must preserve button size",
);
await page.getByRole("status").filter({ hasText: "已取消处理" }).waitFor();
const legacy = await measure("#legacy", "busy");
const nav = await measure("#nav", "nav");
const reduced = await page.emulateMedia({ reducedMotion: "reduce" });
void reduced;
const reducedSpinner = await page.evaluate(() => {
  const node = document.createElement("button");
  node.setAttribute("data-action-pending", "true");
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
  node.setAttribute("data-action-pending", "true");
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
const queueRefresh = await page.evaluate(async () => {
  const node = document.querySelector("#queue-refresh");
  const after = (el) => getComputedStyle(el, "::after").content;
  const idle = node.getBoundingClientRect();
  node.click();
  const deadline = Date.now() + 2000;
  while (node.getAttribute("aria-busy") !== "true" && Date.now() < deadline)
    await new Promise((resolve) => requestAnimationFrame(resolve));
  const busy = node.getBoundingClientRect();
  return {
    text: node.textContent.replace(/\s+/g, " ").trim(),
    busy: node.getAttribute("aria-busy"),
    pending: node.getAttribute("data-action-pending"),
    after: after(node),
    idleW: idle.width,
    busyW: busy.width,
    idleH: idle.height,
    busyH: busy.height,
  };
});
assert.equal(queueRefresh.text, "刷新进度");
assert.equal(queueRefresh.busy, "true");
assert.equal(queueRefresh.pending, null);
assert.match(queueRefresh.after, /none|^$/);
assert.equal(queueRefresh.idleW, queueRefresh.busyW);
assert.equal(queueRefresh.idleH, queueRefresh.busyH);
const list = await page.evaluate(async () => {
  const after = (node) => getComputedStyle(node, "::after").content;
  document.querySelector('[data-schedule="item-b"]').click();
  const deadline = Date.now() + 2000;
  while (
    document
      .querySelector('[data-schedule="item-b"]')
      .getAttribute("aria-busy") !== "true" &&
    Date.now() < deadline
  )
    await new Promise((resolve) => requestAnimationFrame(resolve));
  const start = document.querySelector("#start-review");
  const cardA = document.querySelector('[data-card="item-a"]');
  const cardB = document.querySelector('[data-card="item-b"]');
  const a = document.querySelector('[data-schedule="item-a"]');
  const b = document.querySelector('[data-schedule="item-b"]');
  const title = cardB.querySelector("strong");
  return {
    startBusy: start.getAttribute("aria-busy"),
    startPending: start.getAttribute("data-action-pending"),
    startAfter: after(start),
    cardABusy: cardA.getAttribute("aria-busy"),
    cardBBusy: cardB.getAttribute("aria-busy"),
    cardBAfter: after(cardB),
    titleAfter: after(title),
    headingAfter: after(document.querySelector("#busy-heading")),
    sectionAfter: after(document.querySelector("#busy-section")),
    aBusy: a.getAttribute("aria-busy"),
    aPending: a.getAttribute("data-action-pending"),
    aText: a.textContent,
    aAfter: after(a),
    bBusy: b.getAttribute("aria-busy"),
    bPending: b.getAttribute("data-action-pending"),
    bText: b.textContent.trim(),
    bAfter: after(b),
    bW: b.getBoundingClientRect().width,
  };
});
assert.equal(list.startBusy, null);
assert.equal(list.startPending, null);
assert.equal(list.cardABusy, null);
assert.equal(list.cardBBusy, null);
assert.match(list.cardBAfter, /none|^$/);
assert.match(list.titleAfter, /none|^$/);
assert.match(list.headingAfter, /none|^$/);
assert.match(list.sectionAfter, /none|^$/);
assert.equal(list.aBusy, null);
assert.equal(list.aText, "按建议安排");
assert.match(list.aAfter, /none|^$/);
assert.equal(list.bBusy, "true");
assert.equal(list.bPending, "true");
assert.equal(list.bText, "正在安排…");
assert.notEqual(list.bAfter, "none");
const reviewDeck = page.locator("#calendar-harness .review-deck");
assert.match(await reviewDeck.innerText(), /Question A/);
assert.match(await reviewDeck.innerText(), /按建议安排/);
await reviewDeck.getByRole("button", { name: "下一张" }).click();
assert.match(await reviewDeck.innerText(), /Question B/);
assert.doesNotMatch(await reviewDeck.innerText(), /Question A/);
const calendarClick = await page.evaluate(async () => {
  const after = (node) =>
    node ? getComputedStyle(node, "::after").content : null;
  const buttons = [
    ...document.querySelectorAll(
      "#calendar-harness .calendar-schedule-primary",
    ),
  ];
  const start = document.querySelector("#calendar-harness .calendar-start");
  const cards = [
    ...document.querySelectorAll(
      "#calendar-harness .calendar-review-cards > li > button",
    ),
  ];
  const titles = [
    ...document.querySelectorAll(
      "#calendar-harness .calendar-review-cards strong",
    ),
  ];
  const idleW = buttons[0]?.getBoundingClientRect().width;
  buttons[0]?.click();
  const deadline = Date.now() + 2000;
  while (
    buttons[0]?.getAttribute("aria-busy") !== "true" &&
    Date.now() < deadline
  )
    await new Promise((resolve) => requestAnimationFrame(resolve));
  return {
    count: buttons.length,
    startBusy: start?.getAttribute("aria-busy") ?? null,
    startPending: start?.getAttribute("data-action-pending") ?? null,
    startAfter: after(start),
    startDisabled: start?.disabled ?? null,
    cardBusy: cards.map((node) => node.getAttribute("aria-busy")),
    cardAfter: cards.map((node) => after(node)),
    titleAfter: titles.map((node) => after(node)),
    labels: buttons.map(
      (node) =>
        node.querySelector(".action-control-label")?.textContent.trim() ||
        node.textContent.trim(),
    ),
    busy: buttons.map((node) => node.getAttribute("aria-busy")),
    pending: buttons.map((node) => node.getAttribute("data-action-pending")),
    idleW,
    idleH: buttons[0]?.getBoundingClientRect().height,
    busyW: buttons[0]?.getBoundingClientRect().width,
    after: after(buttons[0]),
  };
});
assert.equal(calendarClick.count, 1, JSON.stringify(calendarClick));
assert.equal(calendarClick.startBusy, null);
assert.equal(calendarClick.startPending, null);
assert.equal(calendarClick.startDisabled, true);
assert.deepEqual(calendarClick.cardBusy, [null]);
for (const content of calendarClick.cardAfter) assert.match(content, /none|^$/);
for (const content of calendarClick.titleAfter)
  assert.match(content, /none|^$/);

assert.equal(calendarClick.labels[0], "正在安排…");
assert.deepEqual(calendarClick.busy, ["true"]);
assert.deepEqual(calendarClick.pending, ["true"]);
assert.notEqual(calendarClick.after, "none");
assert.equal(calendarClick.idleW, calendarClick.busyW);
assert.ok(
  calendarClick.idleH >= 40 && calendarClick.idleH <= 56,
  JSON.stringify({ height: calendarClick.idleH }),
);
await page.waitForFunction(
  () => !document.querySelector("#calendar-harness .calendar-start")?.disabled,
  null,
  { timeout: 6000 },
);
const calendarStart = await page.evaluate(async () => {
  const after = (node) =>
    node ? getComputedStyle(node, "::after").content : null;
  const start = document.querySelector("#calendar-harness .calendar-start");
  const cards = [
    ...document.querySelectorAll(
      "#calendar-harness .calendar-review-cards > li > button",
    ),
  ];
  const buttons = [
    ...document.querySelectorAll(
      "#calendar-harness .calendar-schedule-primary",
    ),
  ];
  const idle = start?.getBoundingClientRect();
  start?.click();
  const deadline = Date.now() + 2000;
  while (start?.getAttribute("aria-busy") !== "true" && Date.now() < deadline)
    await new Promise((resolve) => requestAnimationFrame(resolve));
  const busy = start?.getBoundingClientRect();
  const style = start ? getComputedStyle(start, "::after") : null;
  return {
    startBusy: start?.getAttribute("aria-busy") ?? null,
    startPending: start?.getAttribute("data-action-pending") ?? null,
    startAfter: after(start),
    startDisabled: start?.disabled ?? null,
    cardBusy: cards.map((node) => node.getAttribute("aria-busy")),
    cardAfter: cards.map((node) => after(node)),
    cardDisabled: cards.map((node) => node.disabled),
    scheduleBusy: buttons.map((node) => node.getAttribute("aria-busy")),
    idleW: idle?.width,
    busyW: busy?.width,
    idleH: idle?.height,
    busyH: busy?.height,
    spinnerRight: style?.insetInlineEnd,
    spinnerWidth: style?.width,
  };
});
assert.equal(await page.evaluate(() => window.lastReview), "item-b");
assert.equal(calendarStart.startBusy, "true");
assert.equal(calendarStart.startPending, "true");
assert.notEqual(calendarStart.startAfter, "none");
assert.deepEqual(calendarStart.cardBusy, ["true"]);
assert.deepEqual(calendarStart.cardAfter, [calendarStart.startAfter]);
assert.deepEqual(calendarStart.cardDisabled, [true]);
assert.deepEqual(calendarStart.scheduleBusy, [null]);
assert.equal(calendarStart.idleW, calendarStart.busyW);
assert.equal(calendarStart.idleH, calendarStart.busyH);
await page.emulateMedia({ colorScheme: "dark" });
const dark = await page.evaluate(() => {
  document.documentElement.style.colorScheme = "dark";
  document.documentElement.style.setProperty("--primary", "#93c5fd");
  document.documentElement.style.setProperty("--card", "#1e293b");
  document.documentElement.style.setProperty("--foreground", "#e2e8f0");
  document.documentElement.style.background = "#0f172a";
  document.documentElement.style.color = "#e2e8f0";
  const start = document.querySelector("#calendar-harness .calendar-start");
  const after = start ? getComputedStyle(start, "::after") : null;
  const card = document.querySelector(
    "#calendar-harness .calendar-review-cards > li",
  );
  const heading = document.querySelector(
    "#calendar-harness .calendar-heading h2",
  );
  return {
    spinnerColor: after?.borderTopColor,
    spinnerDisplay: after?.content,
    cardBg: card ? getComputedStyle(card).backgroundColor : null,
    headingColor: heading ? getComputedStyle(heading).color : null,
  };
});
assert.notEqual(dark.spinnerDisplay, "none");
assert.ok(dark.spinnerColor && dark.spinnerColor !== "rgba(0, 0, 0, 0)");
await browser.close();
await new Promise((resolve) => server.close(resolve));
console.log(JSON.stringify(table, null, 2));
