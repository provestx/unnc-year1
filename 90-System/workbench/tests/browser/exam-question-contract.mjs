// Full local UI, Worker, D1, provider fixture and downloaded PDFs. The
// Safari report is a source of test data, not a browser under automation.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { unzipSync } from "fflate";
import { chromium, webkit } from "playwright";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  old,
  second,
  first,
  shortageAsks,
} from "../fixtures/market-choices.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

const f = await startNativeFixture({ exams: true });
const out = process.env.EXAM_SAMPLES || f.temp;
fs.mkdirSync(out, { recursive: true });
const browser =
  process.env.TEST_BROWSER === "webkit"
    ? await webkit.launch()
    : await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      });
const options = { ignoreHTTPSErrors: Boolean(process.env.TEST_TLS_CERT) };
const page = await browser.newPage({
  ...options,
  viewport: { width: 1280, height: 900 },
});
const button = (name) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const api = (id, query = "", body, context = page.context()) =>
  f.api(
    context,
    "/api/local/v2/exams" + (body ? "" : "?id=" + id + query),
    body,
  );
const sent = () =>
  fs
    .readFileSync(path.join(f.temp, "worker.log"), "utf8")
    .split("SYNTHETIC_MODEL_SEND unnc-exams-v1").length - 1;
const getBatch = async (state) =>
  (
    await (
      await page.waitForResponse(
        async (r) =>
          r.url().endsWith("/v2/exams") &&
          r.request().method() === "POST" &&
          (await r.json()).batch?.state === state,
      )
    ).json()
  ).batch;
const parts = ["paper", "sheet", "key", "review"];
async function blocked(id) {
  for (const part of [...parts, "formula"])
    assert.equal((await api(id, "&book=1&part=" + part)).status(), 404, part);
  const { draft } = await (await api(id, "&draft=2")).json();
  assert.equal(draft.issue.number, 2);
  assert.deepEqual(draft.calculation, { qd: 30, qs: 10, excessDemand: 20 });
  assert.equal(draft.question.stem, second.stem);
  assert.doesNotMatch(
    JSON.stringify(draft),
    /"(?:correct|answer|review|steps)"/u,
  );
  assert.equal((await api(id, "&draft=1")).status(), 404);
}
async function archive(count, prefix = "") {
  await page
    .getByRole("checkbox", { name: "包含答案与解析" })
    .setChecked(count === 4);
  const wait = page.waitForEvent("download", { timeout: 150000 });
  await button(
    (count === 2 ? "下载空白练习" : "下载含答案完整版") +
      " ZIP · " +
      count +
      " 份",
  ).click();
  const dest = path.join(out, prefix + count + ".zip");
  await (await wait).saveAs(dest);
  const files = unzipSync(fs.readFileSync(dest));
  assert.equal(Object.keys(files).length, count);
  const result = [];
  for (const name of Object.keys(files).sort()) {
    const job = getDocument({
      data: files[name],
      useSystemFonts: true,
      verbosity: 0,
    });
    try {
      const pdf = await job.promise;
      let content = "";
      for (let i = 1; i <= pdf.numPages; i++) {
        const text = await (await pdf.getPage(i)).getTextContent();
        content += text.items.map((t) => t.str ?? "").join("");
      }
      result.push(content.replace(/\s+/gu, ""));
    } finally {
      await job.destroy();
    }
  }
  return result;
}
function localDb() {
  const dir = path.join(
    f.temp,
    "state",
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  const files = fs
    .readdirSync(dir)
    .filter((n) => /^[a-f0-9]+\.sqlite$/u.test(n));
  assert.equal(files.length, 1);
  return new DatabaseSync(path.join(dir, files[0]));
}
let failed = true;
try {
  await f.login(page);
  const seed = await f.seedLearning(page.context());
  await page.goto(f.url + "/");
  await page
    .locator(
      ".studio-nav-tab[aria-label='课程与资料']:visible, a.nav-item[href='/courses']:visible",
    )
    .first()
    .click();
  await button("考试").click();
  await page.waitForURL(/\/exams/u);
  await page.getByRole("checkbox", { name: new RegExp(seed.filename) }).check();
  await button("分析所选资料").click();
  await page.getByLabel("难度", { exact: true }).first().fill("单选复算");
  await page.getByLabel("语言", { exact: true }).fill("English");
  await page.getByLabel("时长（分钟）").fill("15");
  const sections = page.locator("form section details.exam-item");
  await sections.last().locator("summary").click();
  await button("移除此题型").click();
  await sections.first().locator("summary").click();
  await sections.first().getByLabel("题数", { exact: true }).fill("2");
  await sections.first().getByLabel("选项数量").selectOption("4");
  const stopped = getBatch("failed");
  await button("确认生成 1 套").click();
  const b = await stopped;
  assert.equal(b.done, 0);
  assert.deepEqual(b.questionIssues, [
    { book: 1, number: 2, reason: "no_match", source: 1, page: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(b), /1\.4%|shortage|Q_d|Q_s|pending/u);
  await blocked(b.id);
  const other = await browser.newPage(options);
  await f.login(other, "native_bob");
  assert.equal(
    (await api(b.id, "&draft=2", undefined, other.context())).status(),
    404,
  );
  await other.close();
  await page.reload();
  await page.locator(".exam-history").first().click();
  const resume = button("修正第 2 题");
  await resume.waitFor();
  assert.equal(sent(), 3);
  const complete = getBatch("complete");
  await resume.click();
  const done = await complete;
  assert.equal(sent(), 4);
  assert.equal(done.questionIssues, undefined);
  const version = done.questionVersions[0];
  assert.match(version, /^[a-f0-9]{64}$/u);
  for (const part of parts) {
    const { reading } = await (await api(b.id, "&book=1&part=" + part)).json();
    assert.equal(reading.questionVersion, version);
    assert.deepEqual(
      reading.questions.map((q) => q.parts[0].marks),
      [2, 2],
    );
    if (["key", "review"].includes(part)) {
      assert.deepEqual(
        reading.questions.map((q) => q.correct),
        [2, 1],
      );
      assert.equal(reading.questions[0].parts[0].answer, first.options[1]);
      assert.equal(reading.questions[1].parts[0].answer, second.options[0]);
    } else
      assert.doesNotMatch(
        JSON.stringify(reading),
        /"(?:correct|answer|review|refs|steps)"/u,
      );
  }
  await button("展开答案与复盘").click();
  await button("预览分步答案").click();
  const view = page.locator(".exam-document");
  await view.waitFor();
  assert.doesNotMatch(await view.innerText(), /待核对/u);
  assert.match(await view.innerText(), /A shortage of 20 units/u);
  await button("返回文件").click();
  const practice = await archive(2);
  assert.equal(
    await button("收起答案与复盘").getAttribute("aria-expanded"),
    "true",
  );
  const full = await archive(4);
  assert.deepEqual(full.slice(0, 2), practice);
  for (const text of full) {
    assert.ok(text.includes(version.slice(0, 10)));
    assert.match(text, /15minutes.*4marks/u);
  }
  assert.doesNotMatch(
    practice.join(""),
    /Showallcalculations|待核对|参考答案|复盘/u,
  );
  assert.match(full[2], /Q1B2Q2A2/u);
  assert.match(full[2], /Ashortageof20units/u);
  assert.match(full[3], /作答预算7\.5分钟/u);
  assert.match(full[3], /熟练参考用时/u);
  assert.match(full[3], /新编数值/u);
  assert.match(full[3], /原题定位/u);

  // Recreate only an old, erroneous completed row in this test's disposable
  // database. No customer records, no provider or production credentials.
  const legacy = {
    ...done,
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    questionVersions: undefined,
  };
  const db = localDb();
  try {
    const row = db
      .prepare("SELECT owner_id,course_id FROM exam_batches WHERE batch_id=?")
      .get(b.id);
    const stored = JSON.parse(
      db
        .prepare("SELECT output FROM exam_steps WHERE batch_id=? AND ordinal=0")
        .get(b.id).output,
    );
    stored.questions[0].unverifiedParts = [0];
    stored.questions[1] = {
      ...old,
      refs: stored.questions[1].refs,
      unverifiedParts: [0],
    };
    db.prepare("INSERT INTO exam_batches VALUES (?,?,?,?,?,?)").run(
      row.owner_id,
      legacy.id,
      row.course_id,
      Date.now(),
      legacy.revision,
      JSON.stringify(legacy),
    );
    db.prepare("INSERT INTO exam_steps VALUES (?,?,0,1,?)").run(
      row.owner_id,
      legacy.id,
      JSON.stringify(stored),
    );
  } finally {
    db.close();
  }
  const historical = (await (await api(legacy.id)).json()).batch;
  assert.equal(historical.state, "failed");
  assert.equal(historical.questionIssues[0].number, 2);
  const history = await (
    await f.api(
      page.context(),
      "/api/local/v2/exams?courseId=" + done.input.courseId,
    )
  ).json();
  const row = history.list.find((item) => item.id === legacy.id);
  assert.equal(row.state, "failed");
  assert.equal(row.done, 0);
  assert.deepEqual(row.questionIssues, historical.questionIssues);
  assert.doesNotMatch(JSON.stringify(history), /1\.4%|shortage|Q_d|Q_s/u);
  assert.equal(
    history.list.find((item) => item.id === done.id).state,
    "complete",
  );
  await blocked(legacy.id);
  assert.equal(sent(), 4);
  const write = async (batch, action) =>
    (
      await (
        await api(batch.id, "", {
          action,
          id: batch.id,
          revision: batch.revision,
        })
      ).json()
    ).batch;
  const queued = await write(historical, "retry");
  assert.equal(queued.state, "queued");
  const fixed = await write(queued, "advance");
  assert.equal(fixed.state, "complete");
  assert.equal(sent(), 5);
  const { reading } = await (await api(legacy.id, "&book=1&part=key")).json();
  assert.deepEqual(
    reading.questions.map((q) => [q.correct, q.unverifiedParts]),
    [
      [2, undefined],
      [1, undefined],
    ],
  );
  const verify = localDb();
  try {
    const rows = verify
      .prepare(
        "SELECT ordinal,output FROM exam_steps WHERE batch_id=? ORDER BY ordinal",
      )
      .all(legacy.id);
    assert.deepEqual(
      rows.map((r) => r.ordinal),
      [-1, 0],
    );
    assert.equal(
      JSON.parse(rows[1].output).questions[1].options[0],
      old.options[0],
    );
    verify
      .prepare(
        "UPDATE exam_steps SET output=json_set(output,'$.questions[1].parts[0].review','changed') WHERE batch_id=? AND ordinal=-1",
      )
      .run(legacy.id);
  } finally {
    verify.close();
  }
  for (const part of parts)
    assert.equal((await api(legacy.id, "&book=1&part=" + part)).status(), 422);
  for (const [index, ask] of shortageAsks.entries()) {
    await button("返回选材").click();
    await button("15 分钟快练").click();
    await page
      .getByRole("checkbox", { name: new RegExp(seed.filename) })
      .check();
    await button("分析所选资料").click();
    await button("确认生成 1 套").waitFor();
    if (await button("调整快练设置").isVisible())
      await button("调整快练设置").click();
    await page
      .getByLabel("难度", { exact: true })
      .first()
      .fill("同一市场 " + (index + 1));
    await page.getByLabel("语言", { exact: true }).fill("English");
    const before = sent();
    const ready = getBatch("complete");
    await button("确认生成 1 套").click();
    const market = await ready;
    assert.equal(sent() - before, index === 1 ? 2 : 1, ask);
    assert.equal(market.questionIssues, undefined);
    await button("展开答案与复盘").click();
    const files = await archive(4, "market-" + (index + 1) + "-");
    for (const text of files) {
      assert.ok(text.includes(market.questionVersions[0].slice(0, 10)));
      assert.match(text, /15minutes.*4marks/u);
      assert.doesNotMatch(text, /待核对/u);
    }
    for (const text of [files[0], files[2]]) {
      assert.ok(text.includes(ask.replace(/\s+/gu, "")), ask);
      assert.match(text, /Ashortageof20units/u);
    }
    assert.match(files[1], /Q1.*Q2/u);
    assert.match(files[2], /Q1B2Q2A2.*B\.15credits.*A\.Ashortageof20units/u);
    assert.match(files[3], /参考答案B.*参考答案A/u);
    console.log("PASS", ask, "provider sends after planning", sent() - before);
  }
  failed = false;
  console.log(
    "Question contract: owner-only draft, reload, Q2-only retry, B/A keys, identical 2+4 PDFs, preserved legacy record and stale content refusal.",
  );
} finally {
  if (failed)
    console.error((await page.locator("body").innerText()).slice(-650));
  await browser.close();
  await f.close({ failed });
}
