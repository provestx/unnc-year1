import type { Chart } from "../../lib/exams/contract";
import { unitName } from "./client";
import type { chapterDisplay, studyGuide } from "./notes-display";
import type { Paper } from "./typeset";

type Style = NonNullable<Parameters<Paper["para"]>[1]>;
type Guide = ReturnType<typeof studyGuide>;
const navy = "#163B57",
  teal = "#20594F",
  rust = "#913D21",
  gray = "#46545B";
const body: Style = { size: 10.8, gap: 6 };
const quiet: Style = { size: 9, gap: 4, color: gray };
const mainTitle: Style = { size: 14, bold: true, color: navy, gap: 6 };
const step: Style = { ...body, indent: 26, gap: 4 };

export function writeGuide(
  p: Paper,
  guide: Guide,
  display: ReturnType<typeof chapterDisplay>,
  title: string,
  excluded: string,
  plot: (p: Paper, chart: Chart) => void,
) {
  const { english, units, formulas, checks } = guide;
  const short = units.length === 1 && checks.length === 1;
  const t = (zh: string, en: string) => (english ? en : zh);
  const no = (i: number) => String(i + 1).padStart(2, "0");
  const height = (text: string, style: Style = body) => p.height(text, style);
  // Account for para's keep-together behaviour before drawing a title, rule or
  // number. Long multi-page paragraphs are allowed to flow below the first lines.
  const opening = (text: string, style: Style = body) =>
    Math.min(190, height(text, style));
  function titleRow(s: string, keep: number) {
    p.need(height(s, mainTitle) + keep + 20);
    p.gap(8);
    p.rule(p.y, 483, 56, 1.1, navy);
    p.gap(6);
    p.para(s, mainTitle);
  }
  function number(index: number, text: string, style: Style = step, keep = 0) {
    p.need(opening(text, style) + keep);
    p.label(no(index), 56, p.y + 0.4, 20, 10, true);
    p.para(text, style);
  }
  function highlight(text: string, style: Style, fill: string, accent: string) {
    const s = { ...body, ...style, indent: 12, right: 10, gap: 0 };
    const h = height(text, s) + 14;
    p.need(h <= 600 ? h + 7 : opening(text, s));
    if (h <= 600) {
      // Math glyphs are opaque for Safari printing. Keep the formula
      // panel white with a coloured outline so fractions blend in.
      p.doc
        .save()
        .lineWidth(0.65)
        .rect(56, p.y, 483, h)
        .fillAndStroke(
          text.includes("$") ? "#FFFFFF" : fill,
          accent === navy ? "#9BB4C3" : "#D9BBA6",
        )
        .rect(56, p.y, 2.6, h)
        .fill(accent)
        .restore();
      p.gap(7);
    }
    p.para(text, s);
    p.gap(h <= 600 ? 14 : 7);
  }
  function smallTitle(label: string, next: string, style: Style, keep = 0) {
    const sub = { size: 11, bold: true, color: teal, gap: 4 };
    p.need(height(label, sub) + opening(next, style) + keep + 4);
    p.gap(4);
    p.para(label, sub);
  }

  p.para(title, { size: 21, gap: 9, bold: true, color: navy, keep: 88 });
  if (short) {
    const u = units[0];
    const lead = u.focus === u.heading ? u.body || u.focus : u.focus;
    p.para(t("复习要点　", "Key idea   ") + lead, { ...body, color: navy });
  } else {
    titleRow(
      t("本章复习要点", "Chapter essentials"),
      opening(units[0].focus, step),
    );
    for (const [i, u] of units.entries()) {
      const line =
        u.heading === u.focus ? u.focus : u.heading + "   ·   " + u.focus;
      number(i, line, { ...step, gap: 6, color: navy });
    }
    p.gap(4);
  }
  for (const [i, u] of units.entries()) {
    const lead = u.condition
      ? t("适用条件　", "Condition   ") + u.condition
      : "";
    const first = lead || u.body || u.formula || u.example[0] || "";
    // Keep the last short section with its citations and scope notes
    // when the entire block fits. A forced page break precedes the quiz.
    if (
      checks.length >= 4 &&
      i === units.length - 1 &&
      !u.chart &&
      !u.transfer
    ) {
      const refs = display.references?.[i] ?? [];
      const endHeight =
        height(no(i) + "    " + u.heading, mainTitle) +
        28 +
        height(lead, { ...body, bold: true }) +
        height(u.body) +
        height(u.terms.join("   ·   "), quiet) +
        (u.formula
          ? height(u.formula, { size: 11.7, indent: 12, right: 10 }) + 22
          : 0) +
        u.example.reduce(
          (n, s) => n + height(s, step),
          u.example.length ? 34 : 0,
        ) +
        (u.pitfall
          ? height(t("易错点　", "Watch for   ") + u.pitfall, {
              ...body,
              indent: 12,
              right: 10,
            }) + 22
          : 0) +
        refs.reduce(
          (n, r) =>
            n +
            height(
              r.label + "   /   " + r.location + "     “" + r.excerpt + "”",
              quiet,
            ),
          0,
        ) +
        display.warnings.reduce(
          (n, [label, text]) => n + height(label + "   " + text, quiet),
          0,
        ) +
        (excluded
          ? height(t("排除范围　", "Outside scope   ") + excluded, quiet)
          : 0);
      if (endHeight <= 705) p.need(endHeight);
    }
    if (!short || title !== u.heading)
      titleRow(no(i) + "    " + u.heading, Math.max(70, opening(first) + 18));
    if (lead) p.para(lead, { ...body, bold: true, color: teal });
    if (u.body && !(short && u.focus === u.heading)) p.para(u.body, body);
    if (u.terms.length) p.para(u.terms.join("   ·   "), quiet);
    if (u.formula)
      highlight(u.formula, { center: true, size: 11.7 }, "#EAF2F5", navy);
    if (u.example.length) {
      const more = u.example.length > 1 ? opening(u.example[1], step) : 0;
      smallTitle(t("例题与步骤", "Worked example"), u.example[0], step, more);
      const last = u.example.length - 1;
      for (const [j, s] of u.example.entries()) {
        const emph = j > 0 && j === last;
        number(j, s, emph ? { ...step, color: navy, bold: true } : step);
      }
      p.gap(4);
    }
    if (u.chart) plot(p, u.chart);
    if (u.transfer) {
      const { prompt, answer, reason } = u.transfer;
      const lead = { ...body, bold: true };
      const conclusion = { ...body, color: teal };
      smallTitle(
        t("变式例题", "Try another case"),
        prompt,
        lead,
        opening(answer, conclusion) + opening(reason),
      );
      p.para(prompt, lead);
      p.para(answer, conclusion);
      p.para(reason, body);
    }
    const refs = display.references?.[i] ?? [];
    const citations = refs.map(
      (r) => r.label + "   /   " + r.location + "     “" + r.excerpt + "”",
    );
    if (u.pitfall) {
      const tip = t("易错点　", "Watch for   ") + u.pitfall;
      p.need(
        opening(tip, { ...body, indent: 12, right: 10 }) +
          25 +
          opening(citations[0] ?? "", quiet),
      );
      highlight(tip, { color: rust }, "#FBF1E8", rust);
    }
    for (const line of citations) p.para(line, quiet);
    p.gap(8);
  }
  const used = new Set(units.map((u) => u.formula));
  const rest = formulas.filter((f) => !used.has(f.detail));
  const formulaHeight = rest.reduce(
    (h, f) => h + height(f.name + "   ·   " + f.detail) + 23,
    52,
  );
  if (!short && rest.length && formulaHeight < 540) p.need(formulaHeight);
  for (const [i, f] of rest.entries()) {
    const label = f.name + "   ·   " + f.detail;
    const loc = f.refs
      .map(
        (r) =>
          t("资料 ", "Source ") + r.source + " / " + unitName(r.unit, r.page),
      )
      .join("    ");
    const keep = opening(label) + opening(loc, quiet);
    if (!i && !short) titleRow(t("常用公式", "Formula reference"), keep);
    p.need(keep);
    p.para(label, short ? { ...quiet, color: navy } : body);
    p.para(loc, quiet);
  }
  for (const [label, text] of display.warnings)
    p.para(label + "   " + text, quiet);
  if (excluded) p.para(t("排除范围　", "Outside scope   ") + excluded, quiet);

  if (!checks.length) return;
  const question = { ...step, gap: 10 };
  const label = t("即时自测", "Self-check");
  const problemHeights = checks.map((q) => height(q.prompt, question));
  const questionsHeight =
    problemHeights.reduce((a, b) => a + b, 0) + height(label, mainTitle) + 24;
  if (checks.length >= 4) p.newPage();
  else p.need(questionsHeight + checks.length * 13);
  const weights = checks.map((q, i) =>
    /画出|作图|sketch|plot/iu.test(q.prompt)
      ? 5
      : i >= checks.length / 2
        ? 2
        : 1,
  );
  const line = short
    ? 10
    : Math.max(
        14,
        Math.min(
          27,
          (771 - p.y - questionsHeight) / weights.reduce((a, b) => a + b, 0),
        ),
      );
  if (short) smallTitle(label, checks[0].prompt, question, line);
  else titleRow(label, opening(checks[0].prompt, question) + line * weights[0]);
  for (const [i, q] of checks.entries()) {
    number(i, q.prompt, question, weights[i] * line);
    for (let r = 0; r < weights[i]; r++) {
      p.rule(p.y + line - 9, 457, 82, 0.45, "#A7B6BF");
      p.gap(line);
    }
  }
  // A flip of the page hides the key. For a short legacy exercise a divider
  // and enough space to cover the entire key avoid an almost empty final sheet.
  if (checks.length >= 4) p.newPage();
  else if (!short) p.gap(24);
  const ans = { ...step, bold: true, color: teal },
    reason = { ...step, gap: 11 };
  // A longer worked solution can push the very last answer onto a new
  // sheet. Reduce only inter-answer space, never the body or equation size.
  if (checks.length >= 4) {
    const rows = checks.filter((q) => q.reason && q.reason !== q.answer);
    const total =
      height(t("答案与解析", "Answers and explanations"), mainTitle) +
      20 +
      checks.reduce((n, q) => n + height(q.answer, ans), 0) +
      rows.reduce((n, q) => n + height(q.reason, reason), 0);
    if (rows.length && total > 708 && total <= 708 + 5 * rows.length)
      reason.gap = 11 - Math.ceil((total - 708) / rows.length);
  }
  for (const [i, q] of checks.entries()) {
    const detail = q.reason !== q.answer ? q.reason : "";
    const h = opening(q.answer, ans) + opening(detail, reason);
    if (short)
      smallTitle(
        t("答案与解析", "Answers and explanations"),
        q.answer,
        ans,
        opening(detail, reason),
      );
    else if (!i) titleRow(t("答案与解析", "Answers and explanations"), h);
    p.need(h);
    number(i, q.answer, ans);
    if (detail) p.para(detail, reason);
  }
}
