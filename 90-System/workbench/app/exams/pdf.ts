import {
  documentPlan,
  answerLetter,
  currentEdition,
  timeBudget,
  reviewAdvice,
  sourceNote,
  sourceQuote,
  valueNote,
} from "./paper-plan";
import { withChinese } from "../../lib/exams/language";
import {
  score,
  type Batch,
  type Chart,
  type Part,
  type Reading,
  type Question,
  type Chapter,
  type Reference,
} from "../../lib/exams/contract";
import { unitName } from "./client";
import { createPaper, type Paper } from "./typeset";
import { chapterDisplay, studyGuide } from "./notes-display";
import {
  guideMarks,
  intervalEndpoints,
  legend,
  coordinate,
} from "./notes-figure";
import { writeGuide } from "./notes-pdf";

export type Edition = {
  batch: Batch;
  book: number;
  course: string;
  reading: Reading;
  part: Part;
};
const titles = {
  paper: "试卷",
  key: "分步答案",
  review: "中文复盘",
  formula: "公式表",
  sheet: "答题卡",
  notes: "考前讲义",
  index: "术语公式与图表总览",
};
const levels = { foundation: "基础", standard: "进阶", stretch: "挑战" };
const letter = (i: number) => String.fromCharCode(65 + i);
const sub = (index: number) => "(" + String.fromCharCode(97 + index) + ")";
const total = (q: Question) => q.parts.reduce((s, p) => s + p.marks, 0);
// Keep both endpoints exactly as supplied. Round an interior tick only
// within one thousandth of the span. Some spans have <5 distinct doubles.
function ticks(min: number, max: number) {
  const span = max - min;
  const values = [min];
  for (const f of [0.25, 0.5, 0.75]) {
    const raw = min + span * f;
    if (raw <= values[values.length - 1] || raw >= max) continue;
    let v = raw;
    for (let digits = 1; digits <= 17; digits++) {
      const rounded = Number(raw.toPrecision(digits));
      if (
        Math.abs(rounded - raw) <= span / 1000 &&
        rounded > values[values.length - 1] &&
        rounded < max
      ) {
        v = rounded;
        break;
      }
    }
    values.push(v);
  }
  return [...values, max];
}

function plot(p: Paper, c: Chart, guide = false, compact = false) {
  const marks = guide ? guideMarks(c) : [];
  const endpoints = guide ? intervalEndpoints(c) : undefined;
  const axis = guide ? coordinate : String;
  const doc = p.doc,
    points = c.lines.flatMap((l) => l.points);
  const xs = points.map((a) => a[0]),
    ys = points.map((a) => a[1]);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs);
  const lo = Math.min(...ys),
    hi = Math.max(...ys);
  const minY = lo === hi ? lo - 1 : lo,
    maxY = lo === hi ? hi + 1 : hi;
  const span = compact ? 102 : guide ? 127 : 146;
  const capStyle = { size: 9.5, indent: 39, right: 39, color: "#383838" };
  const captions = c.lines.map(
    (l) =>
      l.name +
      "   " +
      (guide
        ? legend(l, marks, endpoints)
        : l.points.map(([a, b]) => "(" + a + ", " + b + ")").join("   ")),
  );
  const seriesStyle = { size: 9, indent: 68, gap: 3 };
  p.need(
    guide
      ? span +
          85 +
          p.height(c.title, { size: 11, bold: true }) +
          p.height(c.caption || "", capStyle) +
          captions.reduce((h, v) => h + p.height(v, seriesStyle), 0)
      : 129 + span + 18 * c.lines.length,
  );
  p.para(c.title, {
    bold: true,
    center: true,
    size: 11,
    gap: 4,
    keep: 89 + span,
  });
  p.para(c.y, { size: 9, indent: 48, gap: 4 });
  const xt = ticks(minX, maxX),
    yt = ticks(minY, maxY);
  const width = (v: number) =>
    doc.font("SC").fontSize(8.5).widthOfString(axis(v));
  const left = Math.max(128, 64 + Math.max(...yt.map(width))),
    right = 468;
  const base = p.y + span + 6,
    x = (v: number) => left + ((v - minX) / (maxX - minX)) * (right - left),
    y = (v: number) => base - ((v - minY) / (maxY - minY)) * span;
  doc.save();
  for (const yy of yt) {
    p.rule(y(yy), right - left, left, 0.25, "#c8c8c8");
    p.label(axis(yy), 56, y(yy) - 6, left - 64, 8.5, false, "right");
  }
  // Reserve the last label before placing interior labels so even the
  // narrowest axis retains both ends at a readable size.
  let occupied = 0;
  const finalStart = right - width(maxX) / 2;
  for (const xx of xt) {
    const half = width(xx) / 2 + 1;
    if (
      xx !== maxX &&
      (x(xx) - half < occupied || x(xx) + half + 7 > finalStart)
    )
      continue;
    p.label(axis(xx), x(xx) - half, base + 4, 2 * half, 8.5, false, "center");
    occupied = x(xx) + half + 7;
    doc
      .lineWidth(0.45)
      .moveTo(x(xx), base)
      .lineTo(x(xx), base + 3)
      .stroke("#222222");
  }
  doc
    .lineWidth(0.8)
    .moveTo(left, p.y)
    .lineTo(left, base)
    .lineTo(475, base)
    .stroke("#111111");
  const colors = ["#16395b", "#984717", "#364939", "#4f3b61"];
  const pattern = [0, 6, 2, 9];
  for (const [i, l] of c.lines.entries()) {
    doc.save().lineWidth(1.4);
    if (i) doc.dash(pattern[i], { space: 3 });
    for (const [j, [a, b]] of l.points.entries()) {
      if (j) doc.lineTo(x(a), y(b));
      else doc.moveTo(x(a), y(b));
    }
    doc.stroke(colors[i]).restore();
    for (const [a, b] of endpoints ?? l.points) {
      if (endpoints) doc.circle(x(a), y(b), 2.7).fill("#173E5C");
      else doc.circle(x(a), y(b), 1.9).fillAndStroke("white", colors[i]);
    }
  }
  if (marks.length === 3) {
    const [, s, d] = marks;
    p.rule(y(s.y), x(d.x) - x(s.x), x(s.x), 2.4, "#9b4426");
  }
  for (const m of marks) {
    const px = x(m.x),
      py = y(m.y);
    if (m.name !== "E")
      doc
        .save()
        .dash(2, { space: 2 })
        .lineWidth(0.65)
        .moveTo(px, m.name === "V" ? p.y : py)
        .lineTo(px, base)
        .stroke("#47637C")
        .restore();
    doc.circle(px, py, 2.7).fill("#173E5C");
    const left = m.name === "Qs" ? px - 19 : px + 3;
    doc.rect(left, py - 12, 15, 11).fill("white");
    p.label(m.name, left, py - 13, 15, 8.5, true, "center");
  }
  doc.restore();
  p.y = base + 20;
  p.para(c.x, { center: true, size: 9, gap: 7 });
  for (const [i, line] of captions.entries()) {
    p.need(Math.min(185, p.height(line, seriesStyle)));
    doc.save();
    if (i) doc.dash(pattern[i], { space: 3 });
    p.rule(p.y + 7, 21, 95, 1.4, colors[i]);
    doc.restore();
    p.para(line, seriesStyle);
  }
  if (c.caption) p.para(c.caption, capStyle);
  p.gap(8);
}

export async function makePdf(
  { batch, book, part, course, reading }: Edition,
  signal?: AbortSignal,
) {
  if (!currentEdition(batch, book, reading))
    throw new Error("本卷已更新或仍有题目需修正，请重新打开考试记录。");
  const plan = documentPlan(batch, part, reading),
    mock = batch.input.mode === "mock",
    title = part === "paper" && !mock ? "独立练习" : titles[part];
  const ref = (mock ? "Mock paper " : "Topic ") + String(book).padStart(2, "0");
  const version = reading.questionVersion
    ? "    /    " + reading.questionVersion.slice(0, 10)
    : "";
  const name = course + " · " + (part === "index" ? "" : ref + " · ") + title;
  const reminder = "AI 生成的练习材料，请结合原文核对推导、图表与评分建议。";
  if (part === "notes" && reading.chapter) {
    const guide = studyGuide(batch, reading.chapter);
    const display = chapterDisplay(batch, reading.chapter);
    const topic = plan.topics[book - 1];
    const p = await createPaper(
      [guide, display, topic, plan.excluded],
      name,
      ref.toUpperCase() + "   /   " + title,
      signal,
    );
    writeGuide(p, guide, display, topic, plan.excluded || "", (page, c) =>
      plot(page, c, true, guide.units.length === 1 && c.lines.length === 1),
    );
    return { file: await p.finish(reminder), name };
  }
  const p = await createPaper([reading, plan], name, name, signal);
  const paper = part === "paper",
    sheet = part === "sheet",
    key = part === "key";
  const sum = score(plan);
  function references(rs?: Reference[], question?: Question) {
    for (const r of rs ?? [])
      p.para(
        (question ? sourceNote(batch, r) + " · " : "") +
          (part === "notes"
            ? "资料 " + r.source
            : batch.sources[r.source - 1].title) +
          "  /  " +
          unitName(r.unit, r.page) +
          "   " +
          (question ? sourceQuote(batch, r) : "“" + r.excerpt + "”"),
        { indent: 12, size: 9, color: "#424242", gap: 3 },
      );
    if (question && valueNote(question))
      p.para(valueNote(question), {
        indent: 12,
        size: 9,
        color: "#424242",
        gap: 3,
      });
  }
  function glossary(rows: Chapter["index"]) {
    if (!rows.length) return;
    p.table(
      ["主题", "公式、定义与适用条件", "出处"],
      rows.map((r) => [
        r.name,
        r.detail,
        r.refs
          .filter(
            (v, i, items) =>
              i ===
              items.findIndex(
                (t) =>
                  t.source === v.source &&
                  t.page === v.page &&
                  t.unit === v.unit,
              ),
          )
          .map(
            (x) =>
              batch.sources[x.source - 1].title +
              " · " +
              unitName(x.unit, x.page),
          )
          .join("\n"),
      ]),
      [0.22, 0.53, 0.25],
    );
  }
  const sections = plan.sections.flatMap((s, i) =>
    Array.from({ length: s.count }, () => i),
  );
  if (paper && mock) {
    p.gap(50);
    p.para(
      "PRACTICE EXAMINATION      /      " +
        String(book).padStart(2, "0") +
        version,
      { size: 11, bold: true, gap: 18 },
    );
    p.rule(p.y, 483, 56, 1.2);
    p.gap(14);
    p.para(course, { size: 24, bold: true, gap: 16 });
    p.para(plan.minutes + " minutes     /     " + sum + " marks", {
      size: 14,
      gap: 30,
    });
    let time = 0,
      used = 0;
    p.table(
      ["Section", "Question type", "Items", "Marks", "Budgeted time"],
      plan.sections.map((s, i) => {
        used += s.marks * s.count;
        const until = Math.round((plan.minutes * used) / sum),
          minutes = until - time;
        time = until;
        return [
          letter(i),
          s.type,
          String(s.count),
          String(s.count * s.marks),
          minutes ? minutes + " min" : "<1 min",
        ];
      }),
      [0.14, 0.34, 0.12, 0.14, 0.26],
    );
    p.gap(20);
    p.para("Instructions", { size: 14, bold: true, keep: 28 });
    const rules = plan.rules?.length
      ? plan.rules
      : [
          "Read each section before you begin. Write your responses on the separate answer sheet.",
          "Use the marks shown in brackets to plan your time. Show your working where requested.",
        ];
    rules.forEach((r, i) =>
      p.para(i + 1 + ".   " + r, { size: 11.5, indent: 10 }),
    );
    p.gap(18);
    p.para(
      "This is an independent practice paper. Suggested timings are for self-study only.",
      { size: 10, color: "#333333" },
    );
    p.newPage();
  } else {
    p.para(part === "index" ? "STUDY INDEX" : ref.toUpperCase() + version, {
      bold: true,
      size: 10,
      gap: 7,
    });
    p.para(title, { size: 21, bold: true, gap: 8 });
    p.para(
      mock
        ? course + "   /   " + plan.minutes + " minutes   /   " + sum + " marks"
        : part === "index"
          ? course
          : plan.topics[book - 1],
      { size: 13, gap: 12 },
    );
    p.rule(p.y, 483, 56, 1);
    p.gap(14);
  }
  if (sheet) {
    p.para(
      "Name __________________________________     ID _____________________",
      { size: 11, gap: 14 },
    );
    p.table(
      ["Section", "Items", "Available", "Awarded"],
      plan.sections.map((s, i) => [
        letter(i) + "   " + s.type,
        String(s.count),
        String(s.marks * s.count),
        "",
      ]),
      [0.45, 0.14, 0.2, 0.21],
    );
  }
  if (part === "index") {
    for (const [i, entry] of (reading.overview ?? []).entries()) {
      if (i) p.newPage();
      p.heading("第 " + (i + 1) + " 章     " + plan.topics[i]);
      glossary(entry.index);
      for (const f of entry.figures) {
        plot(p, f.chart, true);
        references(f.refs);
      }
      if (!entry.index.length && !entry.figures.length)
        p.para("本章无可单列的公式、术语或图表。");
    }
  }
  if (part === "formula") {
    const terms = reading.formulae ?? [];
    if (terms.length) glossary(terms);
    else p.para("本卷所选资料没有可单列的公式。");
  }
  if (key) {
    const choices = reading.questions.flatMap((q, i) =>
      q.correct ? [["Q" + (i + 1), answerLetter(q), String(total(q))]] : [],
    );
    if (choices.length)
      p.table(["Question", "Answer", "Marks"], choices, [0.4, 0.3, 0.3]);
  }
  for (const [i, q] of reading.questions.entries()) {
    const section = plan.sections[sections[i]];
    const id = "Q" + (i + 1),
      marks = total(q);
    if (part === "review") {
      p.heading(id + "     " + (q.topic ?? section.type));
      p.para(
        levels[section.level] +
          "   /   " +
          marks +
          " 分   /   " +
          timeBudget(plan, marks) +
          (q.correct ? "   /   参考答案 " + answerLetter(q) : ""),
        { size: 10 },
      );
      if (q.strategy) p.para(reviewAdvice(q.strategy));
      for (const [j, r] of q.parts.entries())
        p.para(
          (q.parts.length > 1 ? sub(j) + "   " : "") +
            reviewAdvice(withChinese(r.review, r.reviewZh), "易错点与改进"),
          { indent: 14 },
        );
      references(q.refs, q);
      continue;
    }
    const header = mock
      ? sections[i] !== sections[i - 1]
      : !i || !!q.options.length !== !!reading.questions[i - 1].options.length;
    const optionStyle = { indent: 22, gap: 3 };
    const options = sheet
      ? []
      : q.options.map((opt, n) => {
          // Plain numbers and coordinates need no rasterized TeX.
          const value = opt.replace(
            /^\$([+−-]?\d+(?:[./]\d+)?|\(\s*[+−-]?\d+(?:[./]\d+)?\s*,\s*[+−-]?\d+(?:[./]\d+)?\s*\))\$$/u,
            "$1",
          );
          const text = letter(n) + ".    " + value;
          return { text, height: p.height(text, optionStyle) };
        });
    // Keep short sets intact. On longer questions reserve enough for
    // the first two alternatives while allowing a break before the last pair.
    const optionHeight = options.reduce((n, o) => n + o.height, 0);
    const keepOptions =
      optionHeight <= 240
        ? optionHeight
        : Math.min(
            320,
            options[0].height + (options.length >= 4 ? options[1].height : 0),
          );
    const space = sheet
      ? q.options.length
        ? 44
        : 230
      : q.chart
        ? 360
        : 98 + keepOptions;
    p.need(space + (header ? 56 : 0));
    if (mock && header) {
      p.heading(
        "Section " +
          letter(sections[i]) +
          "     " +
          section.type +
          "      /      " +
          section.count * section.marks +
          " marks",
      );
      if (paper && section.instructions)
        p.para(section.instructions, { size: 10, keep: 40 });
    } else if (!mock && header) {
      p.heading(q.options.length ? "Multiple choice" : "Written practice");
    }

    if (sheet && q.options.length) {
      p.label(id, 56, p.y, 44, 12, true);
      for (const n of q.options.keys()) {
        const x = 113 + 52 * n;
        p.doc
          .circle(x, p.y + 9, 5)
          .lineWidth(0.7)
          .stroke("#222222");
        p.label(letter(n), x + 10, p.y, 28, 12);
      }
      p.label("[" + marks + "]", 487, p.y, 52, 11, true, "right");
      p.gap(31);
      continue;
    }
    if (!sheet || q.parts.length > 1)
      p.para(id + "    " + (sheet ? "" : q.stem), {
        bold: true,
        mark: "[" + marks + "]",
        size: 12,
        keep: 28,
      });
    if (!sheet && q.chart) plot(p, q.chart);
    for (const [j, r] of q.parts.entries()) {
      const prefix = q.parts.length > 1 ? sub(j) + "   " : "";
      if (sheet) {
        const n = Math.min(r.drawing ? 5 : 23, Math.max(4, r.marks + 2));
        p.need(40 + (r.drawing ? 160 : 0) + n * 22);
        p.para(id + "   " + prefix, {
          bold: true,
          mark: "[" + r.marks + "]",
          size: 11,
          indent: 10,
          gap: 6,
        });
        if (r.drawing) {
          p.doc.rect(66, p.y, 470, 150).lineWidth(0.5).stroke("#777777");
          p.gap(160);
        }
        for (let line = 0; line < n; line++) {
          p.gap(22);
          p.rule(p.y, 470, 66, 0.4, "#878787");
        }
        p.gap(14);
        continue;
      }
      p.para(prefix + r.ask, {
        indent: 16,
        mark: q.parts.length > 1 ? "[" + r.marks + "]" : "",
        keep: options.length ? keepOptions : key ? 95 : 0,
      });
      for (const [n, opt] of options.entries()) {
        // Never leave the final option on its own if the last pair fits
        // on a fresh page. Oversized options retain normal row pagination.
        const pair =
          n === options.length - 2 ? opt.height + options[n + 1].height : 0;
        const block = pair && pair <= 712 ? pair : opt.height;
        if (block <= 712) p.need(block);
        p.para(opt.text, optionStyle);
      }
      if (key) {
        if (q.unverifiedParts?.includes(j)) {
          p.para("计算结果待核对，请结合题设复算以下步骤。", { indent: 16 });
          if (!q.options.length)
            p.para(withChinese(r.answer, r.answerZh), { indent: 16 });
        } else {
          p.para(
            (q.correct ? letter(q.correct - 1) + ".   " : "Answer    ") +
              withChinese(r.answer, r.answerZh),
            { indent: 16, bold: true },
          );
        }
        for (const step of r.steps ?? [])
          p.para(withChinese(step.text, step.textZh), {
            indent: 28,
            size: 11,
            mark: "(" + step.marks + ")",
            gap: 4,
          });
        if (!mock && r.review)
          p.para("错因复盘    " + withChinese(r.review, r.reviewZh), {
            indent: 16,
            size: 10,
          });
      }
    }
    if (key) {
      if (!q.unverifiedParts?.includes(0) && q.eliminations?.length)
        p.table(
          ["Option", "Reasoning  /  选项辨析"],
          q.eliminations.map((reason, i) => [letter(i), reason]),
          [0.13, 0.87],
        );
      references(q.refs, mock ? q : undefined);
    }
    p.gap(16);
  }
  // Never spill a stand-alone disclaimer onto an otherwise empty page.
  const remind =
    key || part === "notes" || part === "review" || part === "formula";
  return {
    file: await p.finish(remind ? reminder : undefined),
    name,
  };
}

export function saveFile(file: Blob, name: string, extension: "pdf" | "zip") {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  const safe = Array.from(name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "-"))
    .slice(-60)
    .join("");
  a.download = safe + "." + extension;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function downloadPdf(edition: Edition, signal?: AbortSignal) {
  const { file, name } = await makePdf(edition, signal);
  signal?.throwIfAborted();
  saveFile(file, name, "pdf");
}
