// Manual local acceptance only. Requires EXAM_LIVE=1, an absolute EXAM_SAMPLES,
// --subject math|economics|both and --mode mock|notes. Never retry a model
// request or overwrite a previous run. Only the exam provider bridge can send.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { unzipSync } from "fflate";
import { startNativeFixture } from "./native-fixture.mjs";
import { examMaterials } from "./exam-live-materials.mjs";

const {
  values: {
    subject,
    mode,
    "api-only": apiOnly,
    "language-steps": languageSteps,
    "repair-steps": repairSteps,
  },
} = parseArgs({
  options: {
    subject: { type: "string" },
    mode: { type: "string" },
    "language-steps": { type: "boolean", default: false },
    "repair-steps": { type: "boolean", default: false },
    "api-only": { type: "boolean", default: false },
  },
});
assert.equal(
  process.env.EXAM_LIVE,
  "1",
  "Live acceptance requires EXAM_LIVE=1",
);
assert.ok(
  ["math", "economics", "both"].includes(subject),
  "Specify --subject math|economics|both",
);
assert.ok(["mock", "notes"].includes(mode), "Specify --mode mock|notes");
const root = process.env.EXAM_SAMPLES;
assert.ok(
  root && path.isAbsolute(root),
  "EXAM_SAMPLES must be an absolute directory",
);
const mock = mode === "mock",
  maxCalls = mock ? 5 : 3;
const names = mock
  ? {
      paper: "试卷",
      sheet: "答题卡",
      key: "分步答案",
      review: "中文复盘",
      formula: "公式表",
    }
  : {
      notes: "讲义",
      paper: "独立练习",
      key: "分步答案",
      index: "术语、公式与图表",
    };
const subjects = subject === "both" ? ["math", "economics"] : [subject];
const folder = (s) => path.join(root, s + "-" + mode);
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
for (const s of subjects) fs.mkdirSync(folder(s), { mode: 0o700 });

function usage(f) {
  const log = fs.readFileSync(path.join(f.temp, "worker.log"), "utf8");
  assert.ok(
    !log.includes("SYNTHETIC_MODEL_SEND unnc-exams-v1"),
    "Received synthetic model data",
  );
  return [...log.matchAll(/EXAM_PROVIDER_USAGE (\{[^\n]+\})/g)].map(
    ([, line]) => {
      const { provider, model, status, usage } = JSON.parse(line);
      return { provider, model, status, usage };
    },
  );
}
function citations(data, files) {
  if (!data || typeof data !== "object") return;
  if ("excerpt" in data) {
    assert.equal(data.unit, "slide");
    const slide = files[data.source - 1]?.slides[data.page - 1];
    assert.ok(
      data.excerpt && slide?.includes(data.excerpt),
      "Citation must match its source and page",
    );
  }
  for (const value of Object.values(data)) citations(value, files);
}
function validateBook({ paper, key, sheet, notes, review, formula }) {
  for (const reading of [paper, sheet].filter(Boolean)) {
    assert.doesNotMatch(
      JSON.stringify(reading),
      /"(?:correct|answer|review|steps|refs|eliminations|strategy)"\s*:/,
    );
    assert.equal(reading.questions.length, key.questions.length);
  }
  for (const [i, q] of key.questions.entries()) {
    assert.equal(paper.questions[i].stem, q.stem);
    assert.deepEqual(paper.questions[i].options, q.options);
    assert.deepEqual(
      paper.questions[i].parts,
      q.parts.map(({ ask, marks }) => ({ ask, marks })),
    );
    if (sheet) {
      assert.equal(sheet.questions[i].stem, "");
      assert.deepEqual(
        sheet.questions[i].parts.map(({ drawing, ...part }) => {
          if (drawing !== undefined) assert.equal(drawing, true);
          return part;
        }),
        q.parts.map(({ marks }) => ({ ask: "", marks })),
      );
      assert.deepEqual(
        sheet.questions[i].options,
        q.options.map(() => ""),
      );
    }
    if (q.options.length) {
      assert.equal(q.options.length, new Set(q.options).size);
      assert.equal(q.options[q.correct - 1], q.parts[0].answer);
    }
    for (const p of q.parts) {
      assert.ok(p.answer && p.steps.length);
      assert.equal(
        p.marks,
        p.steps.reduce((s, t) => s + t.marks, 0),
      );
    }
  }
  if (mock) {
    const qs = key.questions;
    assert.equal(qs.length, 3);
    assert.equal(qs.filter((q) => q.options.length).length, 2);
    const long = qs.find((q) => !q.options.length);
    assert.ok(long.chart?.lines.length);
    assert.deepEqual(
      long.parts.map((p) => p.marks),
      [4, 4],
    );
    assert.ok(long.parts.some((p) => p.steps.length >= 2));
    assert.equal(
      qs.flatMap((q) => q.parts).reduce((n, p) => n + p.marks, 0),
      12,
    );
    assert.match(JSON.stringify(review ?? key), /\p{Script=Han}/u);
    if (formula) assert.ok(formula.formulae?.length);
  } else {
    assert.ok(notes.chapter.concepts.length && key.questions.length);
    assert.ok(notes.chapter.concepts.every((c) => c.refs.length));
    assert.match(JSON.stringify(notes.chapter.concepts), /\p{Script=Han}/u);
  }
}

async function run(subject) {
  const dir = folder(subject);
  const { name, code, files } = examMaterials(subject, mode);
  const write = (filename, data) =>
    fs.writeFileSync(path.join(dir, filename), JSON.stringify(data, null, 2));
  write(
    "sources.json",
    files.map(({ filename, role, slides }) => ({ filename, role, slides })),
  );
  const result = {
    subject,
    mode,
    apiOnly,
    unsupportedParts: [],
    complete: false,
    trace: [],
    usage: [],
    books: [],
    documents: [],
  };
  const save = () => write("result.json", result);
  save();
  const { startExamProvider } = await import("./exam-live-provider.mjs");
  const provider = await startExamProvider({ languageSteps });
  let f, browser, page;
  try {
    f = await startNativeFixture({
      exams: true,
      examLive: { port: provider.port, token: provider.token },
      usernames: ["native_alice"],
    });
    const browserEnv = { ...process.env };
    for (const name of [
      "GRADER_API_KEY",
      "DEEPSEEK_API_KEY",
      "DEEPSEEK_API_TOKEN",
      "CLOUDFLARE_API_TOKEN",
    ])
      delete browserEnv[name];
    browser = await chromium.launch({
      env: browserEnv,
      executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    });
    page = await browser.newPage({ viewport: { width: 1280, height: 1150 } });
    page.setDefaultTimeout(20000);
    const context = page.context();
    const button = (name) =>
      page
        .getByRole("button", { name, exact: true })
        .filter({ visible: true })
        .first();
    const shot = (filename) =>
      page.screenshot({
        path: path.join(dir, filename + ".png"),
        fullPage: true,
      });
    const get = async (params) => {
      const res = await f.api(
        context,
        "/api/local/v2/exams?" + new URLSearchParams(params),
      );
      if (
        apiOnly &&
        ["review", "formula"].includes(params.part) &&
        [400, 404, 422].includes(res.status())
      ) {
        result.unsupportedParts.push({
          book: params.book,
          part: params.part,
          status: res.status(),
        });
        return {};
      }
      assert.equal(res.status(), 200);
      return res.json();
    };
    // Allow one create, one confirmation and exactly one advance per scheduled step.
    const submitted = new Set();
    let advances = 0,
      permitted = maxCalls;
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== f.url) return route.abort();
      if (
        url.pathname === "/api/local/v2/exams" &&
        request.method() === "POST"
      ) {
        const { action, revision } = request.postDataJSON();
        const key = action === "advance" ? action + "." + revision : action;
        if (
          !["advance", "confirm", "create"].includes(action) ||
          submitted.has(key) ||
          (action === "advance" && ++advances > permitted)
        )
          return route.abort();
        submitted.add(key);
      }
      return route.continue();
    });
    await f.login(page, "native_alice");
    const ids = [];
    for (const [i, file] of files.entries()) {
      fs.writeFileSync(path.join(dir, file.filename), file.bytes);
      const { materialVersionId, confirmationInput } = await f.seedLearning(
        context,
        { ...file, name, code, reuseCourse: i > 0 },
      );
      ids.push(materialVersionId);
      const courseId = confirmationInput.classification.courseId;
      for (const [j, text] of file.slides.entries()) {
        const { preview } = await get({
          courseId,
          preview: materialVersionId,
          page: j + 1,
        });
        assert.equal(preview.title, file.filename);
        assert.equal(preview.page, j + 1);
        assert.equal(preview.unit, "slide");
        assert.equal(preview.text, text);
      }
    }
    await page.goto(f.url + "/");
    await page
      .locator(
        ".studio-nav-tab[aria-label='课程与资料']:visible, a.nav-item[href='/courses']:visible",
      )
      .first()
      .click();
    await button("考试").click();
    await page.waitForURL(/\/exams/);
    if (!mock) await button("考前讲义").click();
    for (const { filename, role } of files) {
      const row = page.locator(".exam-item").filter({ hasText: filename });
      await row.getByRole("checkbox").check();
      await row.getByLabel("资料用途").selectOption(role);
    }
    await shot("selection");
    const advance = async () => {
      const response = await page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/local/v2/exams") &&
          r.request().method() === "POST" &&
          r.request().postDataJSON().action === "advance",
        { timeout: 165000 },
      );
      const { batch, error } = await response.json();
      result.trace.push({
        status: response.status(),
        state: batch?.state,
        progress: batch?.progress,
        failure: batch?.failure,
        repair: batch?.repair,
        missing: batch?.missing,
        translating: batch?.translating,
        error: error?.code,
      });
      result.batch = batch;
      result.usage = usage(f);
      save();
      assert.equal(response.status(), 200);
      assert.equal(
        result.usage.length,
        result.trace.length,
        "Expected one provider observation per step",
      );
      const observation = result.usage.at(-1);
      assert.ok(
        observation.model && observation.usage,
        "Missing provider model or usage",
      );
      assert.ok(
        ["confirm", "queued", "complete"].includes(batch.state),
        "Generation stopped at " + batch.state,
      );
      return batch;
    };
    const analysis = advance();
    await button("分析所选资料").click();
    const proposed = await analysis;
    result.proposal = proposed;
    save();
    assert.equal(proposed.state, "confirm");
    assert.deepEqual(
      proposed.input.sources.map((s) => s.versionId),
      ids,
    );
    assert.deepEqual(
      proposed.input.sources.map((s) => s.role),
      files.map((f) => f.role),
    );
    citations(proposed.evidence, files);
    const plan = proposed.plan;
    await page
      .getByText(/确认(考点和题型|章节) ·/)
      .first()
      .waitFor();
    await shot("proposal");
    assert.ok(plan.excluded.trim(), "Missing source exclusions");
    if (mock) {
      assert.equal(plan.minutes, 25);
      assert.deepEqual(
        plan.sections.map((s) => [s.choice, s.count, s.marks]),
        [
          [true, 2, 2],
          [false, 1, 8],
        ],
      );
      await page.getByLabel("套数", { exact: true }).fill("2");
      const section = page.locator("section details.exam-item").last();
      await section.locator("summary").click();
      await section
        .getByLabel("字数、图表与分问要求")
        .fill(
          "Include a labelled chart with plotted data, a formula and two 4-mark subquestions with multi-step solutions. " +
            (subject === "economics"
              ? "Include a 40 to 60 word explanation in part (b)."
              : "Show algebra and interpret the result."),
        );
      await section.locator("summary").click();
    } else
      assert.equal(
        plan.topics.length,
        2,
        "Expected exactly two chapters before confirming",
      );
    await page
      .getByLabel("语言", { exact: true })
      .fill(
        "English questions, bilingual English and Chinese notes and worked answers, Chinese review",
      );
    await shot("blueprint");
    let next = advance();
    await button(mock ? "确认生成 2 套" : "确认生成 2 章").click();
    for (let i = 1; i < maxCalls; i++) {
      let b = await next;
      if (b.repair) {
        assert.ok(
          repairSteps && permitted < 8,
          "Repair not authorised or exhausted",
        );
        assert.equal(b.progress, i - 1);
        assert.equal(b.state, "queued");
        permitted++;
        b = await advance();
        assert.ok(!b.repair);
      }
      if (b.translating) {
        // Only an explicitly authorised, language-only continuation may
        // add a provider request. Never retry a failed generation.
        assert.ok(
          languageSteps && permitted < 8,
          "Language continuation not authorised or exhausted",
        );
        assert.equal(b.progress, i - 1);
        assert.equal(b.state, "queued");
        permitted++;
        b = await advance();
        assert.ok(!b.translating);
      }
      assert.equal(b.total, maxCalls - 1);
      assert.equal(b.progress, i);
      assert.equal(b.state, i === maxCalls - 1 ? "complete" : "queued");
      if (b.state === "queued") next = advance();
    }
    const { batch } = await get({ id: proposed.id });
    result.batch = batch;
    save();
    assert.equal(batch.done, 2);
    assert.equal(batch.state, "complete");
    if (!apiOnly) await page.locator(".exam-progress[data-complete]").waitFor();
    const view = page.locator(".exam-document");
    for (let book = 1; book <= 2; book++) {
      const parts = {};
      result.books.push(parts);
      if (!apiOnly && book > 1)
        await page
          .locator(".exam-file-grid nav button")
          .nth(book - 1)
          .click();
      for (const [part, label] of Object.entries(names)) {
        if (part === "index" && book !== 2) continue;
        if (
          part === "formula" &&
          batch.formulaBooks &&
          !batch.formulaBooks.includes(book)
        )
          continue;
        parts[part] = (
          await get({
            id: batch.id,
            book,
            part,
            revision: batch.revision,
          })
        ).reading;
        if (mock && parts[part]) {
          const version = batch.questionVersions[book - 1];
          assert.match(version, /^[a-f0-9]{64}$/);
          assert.equal(parts[part].questionVersion, version);
        }
        save();
        if (apiOnly || (part === "formula" && !parts[part].formulae?.length))
          continue;
        if (
          ["key", "review"].includes(part) &&
          (await button("展开答案与复盘").isVisible())
        )
          await button("展开答案与复盘").click();
        await button("预览" + label).click();
        await view.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const stem = book + "-" + part;
        await shot(stem);
        await page.pdf({
          path: path.join(dir, stem + "-print.pdf"),
          preferCSSPageSize: true,
        });
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 60000 }),
          button("下载 PDF").click(),
        ]);
        const filename = path.join(dir, stem + ".pdf");
        await download.saveAs(filename);
        const bytes = fs.readFileSync(filename);
        assert.ok(
          bytes.length > 10000 && bytes.subarray(0, 5).toString() === "%PDF-",
        );
        const rendered = await view.evaluate((el) => ({
          maths: el.querySelectorAll(".katex").length,
          charts: el.querySelectorAll("figure svg").length,
          fallback: el.querySelectorAll(".study-math-fallback").length,
        }));
        result.documents.push({ book, part, bytes: bytes.length, ...rendered });
        await button("返回文件").click();
        save();
      }
    }
    if (mock && !apiOnly) {
      if (await button("展开答案与复盘").isVisible())
        await button("展开答案与复盘").click();
      const packs = {};
      for (const [name, label, count] of [
        ["practice", "下载空白练习", 4],
        ["full", "下载含答案完整版", 8],
      ]) {
        await page
          .getByRole("checkbox", { name: "包含答案与解析" })
          .setChecked(name === "full");
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 120000 }),
          button(label + " ZIP · " + count + " 份").click(),
        ]);
        const file = path.join(dir, name + ".zip");
        await download.saveAs(file);
        packs[name] = unzipSync(fs.readFileSync(file));
        assert.equal(Object.keys(packs[name]).length, count);
      }
      for (const [file, bytes] of Object.entries(packs.practice)) {
        assert.match(file, /^模拟卷 0[12]\/0[12] (?:试卷|答题卡)\.pdf$/);
        assert.deepEqual(bytes, packs.full[file]);
      }
      assert.equal(
        (await get({ id: batch.id })).batch.revision,
        batch.revision,
      );
    }
    for (const book of result.books) {
      citations(book, files);
      validateBook(book);
    }
    if (!apiOnly)
      assert.ok(
        result.documents.some((d) => d.maths) &&
          result.documents.some((d) => d.charts),
      );
    assert.ok(result.documents.every((d) => !d.fallback));
    if (!mock) assert.equal(result.books[1].index.overview.length, 2);
    assert.equal(usage(f).length, permitted);
    result.complete = true;
    console.log(
      subject,
      mode,
      "completed",
      permitted,
      "provider requests",
      dir,
    );
  } catch (e) {
    if (page)
      await page
        .screenshot({ path: path.join(dir, "stopped.png"), fullPage: true })
        .catch(() => {});
    throw e;
  } finally {
    try {
      await browser?.close();
      if (f) result.usage = usage(f);
    } finally {
      save();
      try {
        await f?.close();
      } finally {
        await provider.close();
      }
    }
  }
}
for (const s of subjects) await run(s);
