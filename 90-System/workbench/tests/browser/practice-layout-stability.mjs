// Real practice/guide React components, client and queue; synthetic loopback only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "practice-layout-")),
  dir =
    process.env.PRACTICE_STABILITY_DIR || "/tmp/unnc-practice-layout-stability";
fs.mkdirSync(dir, { recursive: true });
const baseline = process.env.PRACTICE_STABILITY_BASELINE;
const owner = randomUUID(),
  mid = randomUUID(),
  course = randomUUID(),
  sid = randomUUID(),
  setId = randomUUID(),
  date = "2026-10-28T10:00:00.000Z";
const questions = Array.from({ length: 6 }, (_, i) => ({
  questionId: "Q" + (i + 1),
  prompt: `请用自己的话解释概念 ${i + 1}，并给出一个具体例子。 Explain the concept using the supplied source.`,
  sources: [{ page: i + 1, excerptHash: "a".repeat(64) }],
}));
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "one",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const fresh = () => ({
  ownerId: owner,
  sessionId: sid,
  revision: randomUUID(),
  mode: "recall",
  source: {
    selection: {
      materialVersionId: mid,
      setId,
      setRevision: "one",
      questionIds: questions.map((q) => q.questionId),
    },
    questions,
    fingerprint: "b".repeat(64),
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
});
const courseValue = {
  courseId: course,
  name: "Synthetic course",
  code: "SYN",
  aliases: [],
  academicYear: "2026-2027",
  term: "semester_1",
};
const contents = `import{useEffect}from'react';import{createRoot}from'react-dom/client';import{PrivateLearningPanel}from'./app/learning/PrivateLearningPanel';import{ViewReadCacheProvider}from'./hooks/use-retained-state';import{FirstPracticeProvider,useFirstPracticePublisher}from'./app/account/first-practice-state';import{FirstUseGuide}from'./app/account/FirstUseGuide';
const owner='${owner}',mid='${mid}',sid='${sid}',course='${course}';const guide=new URLSearchParams(location.search).get('guide')==='1';localStorage.setItem('unnc:first-practice-guide:v2:'+owner,JSON.stringify({status:guide?'active':'paused',courseId:course,materialId:mid,sessionId:sid}));
function Library(){const publish=useFirstPracticePublisher();useEffect(()=>publish(owner,'library',{ready:true,error:false,courses:[${JSON.stringify(courseValue)}],materials:[]}),[publish]);return null;}
window.__scrollCalls=[];window.__focusCalls=[];window.__shifts=[];const nativeScroll=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=function(options){if(window.__traceEnabled)window.__scrollCalls.push({id:this.id,tag:this.tagName,options});return nativeScroll.call(this,options);};const nativeFocus=HTMLElement.prototype.focus;HTMLElement.prototype.focus=function(options){if(window.__traceEnabled)window.__focusCalls.push({id:this.id,tag:this.tagName});return nativeFocus.call(this,options);};new PerformanceObserver(list=>{if(window.__traceEnabled)for(const entry of list.getEntries())window.__shifts.push({value:entry.value,recent:entry.hadRecentInput,sources:entry.sources?.map(s=>s.node?.className||s.node?.id||s.node?.tagName)});}).observe({type:'layout-shift',buffered:true});
function App(){return <ViewReadCacheProvider scope='synthetic' accountId={owner}><FirstPracticeProvider><Library/><div className='paper-workbench'><main className='workspace'><section className='stage2-workspace'>{guide&&<FirstUseGuide accountId={owner} csrfToken='synthetic' location={{view:'practice',mode:'recall',mid,psid:sid}} onCourses={()=>{}} onProcessing={()=>{}} onPractice={()=>{}} onReport={()=>{}}/>}<PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' mode='synthetic' presentation='practice' materialVersionId={mid} practiceSessionId={sid}/></section></main></div></FirstPracticeProvider></ViewReadCacheProvider>};createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  stdin: { contents, resolveDir: app, loader: "tsx" },
  outfile: temp + "/harness.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: baseline
    ? [
        {
          name: "baseline-source",
          setup(builder) {
            builder.onLoad(
              {
                filter:
                  /\/(?:app\/(?:learning\/(?:PrivateLearningPanel|RecallAnswerPage|SavedPracticeDialog)|account\/(?:FirstUseGuide|first-practice-state))|lib\/learning\/autosave)\.tsx?$/,
              },
              ({ path: file }) => {
                let source = execFileSync(
                  "git",
                  [
                    "show",
                    baseline +
                      ":90-System/workbench/" +
                      path.relative(app, file),
                  ],
                  { cwd: app, encoding: "utf8" },
                );
                if (
                  process.env.PRACTICE_STABILITY_PATCH &&
                  file.endsWith("RecallAnswerPage.tsx")
                ) {
                  source = source.replace(
                    'import "./recall-answer-page.css";',
                    'import "./recall-answer-page.css"; import {PracticeSaveFeedback} from "./PracticeSaveFeedback";',
                  );
                  const header = source.indexOf(
                    '<header className="recall-answer-header">',
                  );
                  source =
                    source.slice(0, header) +
                    source.slice(header).replace(
                      /<p className="recall-answer-status" role="status">[\s\S]*?<\/p>/,
                      `<PracticeSaveFeedback progress={<>已填写 {completed} / {session.source.questions.length} 题</>} status={saveStatus} recovery={(saveFailed && dirty.length > 0) || props.pending || props.conflict}>
                      {props.messages}
                      {saveFailed && dirty.length > 0 && !locked && !props.pending && <button type="button" data-first-practice="save-recovery" onClick={retryAutoSave}>重试自动保存</button>}
                    </PracticeSaveFeedback>`,
                    );
                  const lastMessage = source.lastIndexOf("{props.messages}");
                  source =
                    source.slice(0, lastMessage) +
                    source.slice(lastMessage).replace("{props.messages}", "");
                  source = source.replace(
                    /\{saveFailed && dirty\.length > 0 && !locked && !props\.pending && \(\s*<button\s+data-first-practice="save-recovery"[\s\S]*?重试自动保存[\s\S]*?<\/button>\s*\)\}/,
                    "",
                  );
                }
                return {
                  contents: source,
                  loader: file.endsWith("tsx") ? "tsx" : "ts",
                  resolveDir: path.dirname(file),
                };
              },
            );
            builder.onLoad(
              { filter: /app\/learning\/recall-answer-page\.css$/ },
              ({ path: file }) => ({
                contents: execFileSync(
                  "git",
                  [
                    "show",
                    baseline +
                      ":90-System/workbench/" +
                      path.relative(app, file),
                  ],
                  { cwd: app, encoding: "utf8" },
                ),
                loader: "css",
                resolveDir: path.dirname(file),
              }),
            );
          },
        },
      ]
    : [],
});
const states = new Map();
const canonical = (v) =>
  JSON.stringify(v, function (_k, x) {
    return x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => a.localeCompare(b, "en")),
        )
      : x;
  });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://local");
  if (["/harness.js", "/harness.css"].includes(u.pathname)) {
    res.setHeader(
      "Content-Type",
      u.pathname.endsWith("js") ? "text/javascript" : "text/css",
    );
    return res.end(fs.readFileSync(temp + u.pathname));
  }
  if (!u.pathname.startsWith("/api/")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>:root{--primary:#31559e;--border:#ddd;--background:#faf9f4;--foreground:#273138;--muted-foreground:#61707c}body{margin:16px;font-family:system-ui;background:var(--background)}*{box-sizing:border-box}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  }
  const state = states.get(req.headers["x-scenario"]);
  const json = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
  };
  if (req.method === "GET" && u.pathname.endsWith("/tutorial-completion"))
    return json({ complete: false });
  if (u.pathname.endsWith("/history"))
    return json({
      history: [
        {
          sessionId: sid,
          revision: state.session.revision,
          state: "active",
          mode: "recall",
          createdAt: date,
          updatedAt: date,
        },
      ],
    });
  if (u.pathname.endsWith("/session")) return json({ session: state.session });
  if (u.pathname.endsWith("/initial-questions"))
    return res.end(
      JSON.stringify({
        setId,
        materialVersionId: mid,
        revision: "one",
        provenance: "existing_verified",
        questions,
      }),
    );
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  delete input.contractVersion;
  state.posts.push(input);
  await new Promise((r) => setTimeout(r, 600));
  const prior = state.ops.get(input.operationId);
  if (prior) return json({ receipt: prior, session: state.session });
  if (input.expectedRevision !== state.session.revision)
    return json(
      {
        error: {
          code: "REVISION_CONFLICT",
          retryable: false,
          requestId: randomUUID(),
        },
      },
      409,
    );
  const existing = state.session.answers.findIndex(
    (a) => a.questionId === input.questionId,
  );
  const answer = {
    answerId: randomUUID(),
    questionId: input.questionId,
    text: input.answer,
    savedAt: new Date().toISOString(),
    grade: null,
  };
  if (existing >= 0) state.session.answers[existing] = answer;
  else state.session.answers.push(answer);
  state.session.revision = randomUUID();
  const receipt = {
    status: "saved",
    operationId: input.operationId,
    requestHash: createHash("sha256").update(canonical(input)).digest("hex"),
    sessionId: sid,
    revision: state.session.revision,
  };
  state.ops.set(input.operationId, receipt);
  if (state.failNext) {
    state.failNext = false;
    return json(
      {
        error: {
          code: "UNAVAILABLE",
          retryable: true,
          requestId: randomUUID(),
        },
      },
      503,
    );
  }
  return json({ receipt, session: state.session });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  }),
  results = [];
try {
  for (const width of process.env.PRACTICE_STABILITY_WIDTH
    ? [Number(process.env.PRACTICE_STABILITY_WIDTH)]
    : [320, 375, 390, 1280])
    for (const guide of [false, true]) {
      const name = width + "-" + guide,
        state = { session: fresh(), ops: new Map(), posts: [] };
      states.set(name, state);
      const context = await browser.newContext({
          viewport: { width, height: 844 },
          extraHTTPHeaders: { "x-scenario": name },
        }),
        page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") console.log("BROWSER_ERROR", m.text());
      });
      await context.route("**/*", (r) => {
        assert.equal(new URL(r.request().url()).origin, origin);
        return r.continue();
      });
      try {
        await page.goto(origin + "/?guide=" + (guide ? "1" : "0"));
        const field = page.locator("#recall-Q3");
        await field.waitFor().catch(async (error) => {
          console.log(
            JSON.stringify({
              errors,
              body: await page.locator("body").innerText(),
            }),
          );
          throw error;
        });
        await field.evaluate((el) => {
          el.scrollIntoView({ block: "center" });
          el.focus();
        });
        await page.waitForTimeout(200);
        await page.evaluate(() => {
          window.__traceEnabled = true;
          window.__samples = [];
          window.__capture = (label) => {
            const input = document.querySelector(
                window.__anchor || "#recall-Q3",
              ),
              rect = input.getBoundingClientRect(),
              guide = document.querySelector(".first-practice-guide");
            window.__samples.push({
              label,
              scrollY,
              docY: rect.top + scrollY,
              clientY: rect.top,
              active: document.activeElement?.id,
              headerHeight: document
                .querySelector(".recall-answer-header")
                .getBoundingClientRect().height,
              guideHeight: guide?.getBoundingClientRect().height || 0,
              messages: [
                ...document.querySelectorAll(".recall-answer-page > [role]"),
              ].map((el) => ({
                role: el.getAttribute("role"),
                text: el.textContent,
                height: el.getBoundingClientRect().height,
              })),
            });
          };
          window.__capture("initial");
        });
        for (let n = 0; n < 22; n++) {
          await page.keyboard.type("x");
          await page.waitForTimeout(n % 4 === 3 ? 350 : 85);
          await page.evaluate((n) => window.__capture("typing-" + n), n);
        }
        await page.waitForTimeout(1600);
        await page.evaluate(() => window.__capture("settled"));
        const success = await page.evaluate(() => ({
          samples: window.__samples,
          scroll: window.__scrollCalls,
          focus: window.__focusCalls,
          shifts: window.__shifts,
        }));
        await page.screenshot({
          path: path.join(dir, `settled-${width}-${guide}.png`),
          fullPage: true,
        });
        // An intentional question change is a new measurement baseline, not a
        // page jump. Subsequent save transitions must preserve that new anchor.
        await page.evaluate(() => {
          window.__traceEnabled = false;
        });
        const nextField = page.locator("#recall-Q4");
        await nextField.evaluate((el) => {
          el.scrollIntoView({ block: "center" });
          el.focus();
        });
        await page.waitForTimeout(100);
        await page.evaluate(() => {
          window.__anchor = "#recall-Q4";
          window.__samples = [];
          window.__scrollCalls = [];
          window.__focusCalls = [];
          window.__shifts = [];
          window.__traceEnabled = true;
          window.__capture("multi-initial");
        });
        for (let n = 0; n < 10; n++) {
          await page.keyboard.type("y");
          await page.waitForTimeout(n % 3 === 2 ? 350 : 85);
          await page.evaluate((n) => window.__capture("multi-typing-" + n), n);
        }
        await page.waitForTimeout(1600);
        await page.evaluate(() => window.__capture("multi-settled"));
        const multi = await page.evaluate(() => ({
          samples: window.__samples,
          scroll: window.__scrollCalls,
          focus: window.__focusCalls,
        }));
        await page.evaluate(() => {
          window.__traceEnabled = false;
          window.__anchor = "#recall-Q3";
        });
        await field.evaluate((el) => {
          el.scrollIntoView({ block: "center" });
          el.focus();
        });
        await page.evaluate(() => {
          window.__traceEnabled = true;
          window.__capture("pre-failure");
        });
        state.failNext = true;
        await field.fill(
          "A new synthetic answer triggers the deliberately lost receipt",
        );
        await page.waitForTimeout(1100);
        await page.evaluate(() => window.__capture("failed"));
        const failedGeometry = await page.evaluate(() =>
          window.__samples.slice(-2),
        );
        await page.evaluate(() => (window.__traceEnabled = false));
        if (process.env.PRACTICE_STABILITY_PATCH || !baseline) {
          await page
            .getByRole("button", { name: "保存与恢复", exact: true })
            .click();
          const popup = page.getByRole("dialog", {
            name: "本轮保存状态与恢复",
          });
          await popup.waitFor();
          await popup.getByRole("alert").waitFor();
          const bounds = await popup.boundingBox();
          assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
          await page.screenshot({
            path: path.join(dir, `recovery-${width}-${guide}.png`),
          });
          await page.keyboard.press("Escape");
          await popup.waitFor({ state: "hidden" });
          assert.equal(
            await page
              .getByRole("button", { name: "保存与恢复", exact: true })
              .evaluate((el) => el === document.activeElement),
            true,
          );
          await page
            .getByRole("button", { name: "保存与恢复", exact: true })
            .click();
        }
        const recovery = page.getByRole("button", {
          name: "确认上次保存结果",
          exact: true,
        });
        await recovery.waitFor();
        await page.evaluate(() => (window.__traceEnabled = false));
        await recovery.click();
        await page.waitForTimeout(850);
        if (process.env.PRACTICE_STABILITY_PATCH || !baseline) {
          await page
            .getByRole("button", { name: "保存详情", exact: true })
            .waitFor();
          await page.keyboard.press("Escape");
          await page
            .getByRole("dialog", { name: "本轮保存状态与恢复" })
            .waitFor({ state: "hidden" });
          assert.equal(
            await page
              .getByRole("button", { name: "保存详情", exact: true })
              .evaluate((el) => el === document.activeElement),
            true,
          );
          await page
            .getByRole("button", { name: "保存详情", exact: true })
            .click();
          await field.click();
          await page
            .getByRole("dialog", { name: "本轮保存状态与恢复" })
            .waitFor({ state: "hidden" });
          assert.equal(
            await field.inputValue(),
            "A new synthetic answer triggers the deliberately lost receipt",
          );
        }
        const trace = await page.evaluate(() => ({
          samples: window.__samples,
          scroll: window.__scrollCalls,
          focus: window.__focusCalls,
          shifts: window.__shifts,
        }));
        const summary = {
          width,
          guide,
          baseline,
          successDocRange:
            Math.max(...success.samples.map((s) => s.docY)) -
            Math.min(...success.samples.map((s) => s.docY)),
          successViewportRange:
            Math.max(...success.samples.map((s) => s.clientY)) -
            Math.min(...success.samples.map((s) => s.clientY)),
          successScrollRange:
            Math.max(...success.samples.map((s) => s.scrollY)) -
            Math.min(...success.samples.map((s) => s.scrollY)),
          multiDocRange:
            Math.max(...multi.samples.map((s) => s.docY)) -
            Math.min(...multi.samples.map((s) => s.docY)),
          multiViewportRange:
            Math.max(...multi.samples.map((s) => s.clientY)) -
            Math.min(...multi.samples.map((s) => s.clientY)),
          multiScrollRange:
            Math.max(...multi.samples.map((s) => s.scrollY)) -
            Math.min(...multi.samples.map((s) => s.scrollY)),
          failureDocDelta: failedGeometry[1].docY - failedGeometry[0].docY,
          headerRange:
            Math.max(...success.samples.map((s) => s.headerHeight)) -
            Math.min(...success.samples.map((s) => s.headerHeight)),
          guideRange:
            Math.max(...success.samples.map((s) => s.guideHeight)) -
            Math.min(...success.samples.map((s) => s.guideHeight)),
          programmaticScrolls: success.scroll,
          programmaticFocus: success.focus,
          errors,
        };
        results.push(summary);
        fs.writeFileSync(
          path.join(dir, `trace-${width}-${guide}.json`),
          JSON.stringify({ summary, trace, multi, success }, null, 2),
        );
        console.log(JSON.stringify(summary));
        assert.deepEqual(errors, []);
        assert.deepEqual(success.scroll, []);
        assert.deepEqual(success.focus, []);
        assert.deepEqual(multi.scroll, []);
        assert.deepEqual(multi.focus, []);
        assert.ok(success.samples.every((s) => s.active === "recall-Q3"));
        assert.ok(multi.samples.every((s) => s.active === "recall-Q4"));
        if (process.env.PRACTICE_STABILITY_PATCH || !baseline) {
          for (const metric of [
            "successDocRange",
            "successViewportRange",
            "successScrollRange",
            "multiDocRange",
            "multiViewportRange",
            "multiScrollRange",
            "failureDocDelta",
          ])
            assert.ok(
              Math.abs(summary[metric]) <= 1,
              metric + " should remain stable: " + summary[metric],
            );
        }
      } finally {
        await context.close();
      }
    }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(temp, { recursive: true, force: true });
}
