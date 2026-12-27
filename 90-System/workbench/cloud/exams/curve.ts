import type { Question } from "../../lib/exams/contract";

type Point = [number, number];
type Model = { name: string; x: string; a: number; h: number; k: number };
const maxPoints = 16;
const close = (x: number, y: number) =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  Math.abs(x - y) <= 1e-8 * Math.max(1, Math.abs(x), Math.abs(y));
const concise = (n: number) => Number(n.toPrecision(12));

// Parse a complete numerical vertex or expanded form. Never fit a curve
// through observations: even three points on a polyline define a quadratic.
function models(text: string) {
  const found: Model[] = [];
  const coefficient = (s: string) => Number(/^[+-]?$/u.test(s) ? s + "1" : s);
  const normalized = text
    .replace(/\\(?:left|right)\b|\\[,;! ]/gu, "")
    .replace(/[−－]/gu, "-")
    .replace(/²|\^\{2\}/gu, "^2")
    .replace(/\\(?:times|cdot)\b|[×·]/gu, "*");
  for (const clause of normalized.split(/[$,;，；。\n]|\.(?=\s|$)/gu)) {
    const match =
      /(?:^|[^a-z])([a-z])(?:\(\s*([a-z])\s*\))?\s*=\s*([^=]{1,100})$/iu.exec(
        clause,
      );
    if (!match) continue;
    const [, name, variable, rhs] = match;
    const expr = rhs
      .replace(/\s+/gu, "")
      .replace(
        /^([+-]?\d+(?:\.\d+)?)([+-].*\)\^2)$/u,
        (_, offset, square) =>
          square + (/^[+-]/u.test(offset) ? offset : "+" + offset),
      );
    const vertex =
      /^([+-]?(?:\d+(?:\.\d+)?)?)\*?\(([a-z])([+-]\d+(?:\.\d+)?)\)\^2([+-]\d+(?:\.\d+)?)?$/iu.exec(
        expr,
      );
    const expanded =
      /^([+-]?(?:\d+(?:\.\d+)?)?)\*?([a-z])\^2(?:([+-](?:\d+(?:\.\d+)?)?)\*?\2)?([+-]\d+(?:\.\d+)?)?$/iu.exec(
        expr,
      );
    const parts = vertex ?? expanded;
    if (!parts || (variable && parts[2] !== variable) || name === parts[2])
      continue;
    const a = coefficient(parts[1]);
    if (!a || !Number.isFinite(a)) continue;
    const h = vertex
      ? -Number(parts[3])
      : -coefficient(parts[3] ?? "0") / (2 * a);
    const k = Number(parts[4] ?? 0) - (vertex ? 0 : a * h * h);
    if (Number.isFinite(h) && Number.isFinite(k))
      found.push({ name, x: parts[2], a, h, k });
  }
  return found;
}

function sampled({ a, h, k }: Model, points: Point[]): Point[] | undefined {
  const value = (x: number) => a * (x - h) ** 2 + k;
  if (
    !points.every(
      ([x, y], i) => close(y, value(x)) && (!i || points[i - 1][0] < x),
    )
  )
    return;
  const lo = points[0][0],
    hi = points[points.length - 1][0];
  const anchors = new Map<number, number>([
    [lo, points[0][1]],
    [hi, points[points.length - 1][1]],
  ]);
  const anchor = (x: number, y: number) => {
    if (x > lo && x < hi && !anchors.has(x)) anchors.set(x, y);
  };
  anchor(h, k);
  if (-k / a > 0) {
    const radius = Math.sqrt(-k / a);
    anchor(h - radius, 0);
    anchor(h + radius, 0);
  }
  // Keep the supplied samples where possible, then bisect the longest
  // chord (its midpoint has the largest interpolation error).
  const out: Point[] = [...anchors];
  for (const p of points) if (!anchors.has(p[0])) out.push(p);
  out.sort((p, q) => p[0] - q[0]);
  while (out.length > maxPoints) {
    let remove = -1,
      span = Infinity;
    for (let i = 1; i < out.length - 1; i++) {
      const width = out[i + 1][0] - out[i - 1][0];
      if (!anchors.has(out[i][0]) && width < span) {
        remove = i;
        span = width;
      }
    }
    if (remove < 0) return;
    out.splice(remove, 1);
  }
  while (out.length < maxPoints) {
    let index = 1;
    for (let i = 2; i < out.length; i++) {
      if (out[i][0] - out[i - 1][0] > out[index][0] - out[index - 1][0])
        index = i;
    }
    const l = out[index - 1][0],
      r = out[index][0],
      mid = concise((l + r) / 2);
    if (!(mid > l && mid < r)) break;
    out.splice(index, 0, [mid, concise(value(mid))]);
  }
  if (out.every(([x, y]) => Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7))
    return out;
}

export function sampleCurve(
  text: string,
  chart: NonNullable<Question["chart"]>,
): void {
  const context = [chart.title, chart.caption, text].join("\n");
  const segmented =
    /piecewise|polyline|scatter|line (?:graph|chart)|(?:straight )?(?:line )?segments?|折线|分段|散点|实测/iu;
  if (!/\^|²/u.test(context) || segmented.test(context)) return;
  const candidates = models(context);
  for (const line of chart.lines) {
    if (
      line.points.length < 2 ||
      line.points.length > maxPoints ||
      segmented.test(line.name)
    )
      continue;
    const id = /^\$?([a-z])(?:\(([a-z])\))?\$?$/iu;
    const label =
      id.exec(line.name.trim()) ??
      (chart.lines.length === 1 ? id.exec(chart.y.trim()) : null);
    if (
      !label &&
      (chart.lines.length > 1 ||
        line.points.length < 3 ||
        !/quadratic|parabol|曲线|抛物线|二次|\^|²/iu.test(chart.title))
    )
      continue;
    let selected: Point[] | undefined;
    for (const model of candidates) {
      if (
        label &&
        (label[1] !== model.name || (label[2] && label[2] !== model.x))
      )
        continue;
      if (/^[a-z]$/iu.test(chart.x) && chart.x !== model.x) continue;
      const result = sampled(model, line.points);
      if (!result) continue;
      if (
        selected &&
        selected.some(
          ([x, y], i) =>
            !result[i] || !close(x, result[i][0]) || !close(y, result[i][1]),
        )
      ) {
        selected = undefined;
        break;
      }
      selected = result;
    }
    if (selected) line.points = selected;
  }
}

// The numerical facts must come from one complete function and one explicit
// closed interval. Do not use coordinates or the model's claimed optimum to
// infer the parabola. Only integer / half-integer vertices are calculated here.
export function intervalExample(text: string, english: boolean) {
  if (
    /piecewise|integers?|whole|端点不含|分段|自然数|整数|开区间|不包括|不包含|排除|\\(?:lt|gt)\b/iu.test(
      text,
    )
  )
    return;
  const definitions = [
    ...text.matchAll(/\$([a-z]\(x\)|y)\s*=\s*([^=\n$]{1,80})\$/gu),
  ];
  const equations = definitions.flatMap((m) =>
    models(m[0]).map((model) => ({ model, expr: m[0], label: m[1] })),
  );
  const domains = [
    ...text.matchAll(/\$\[\s*(-?\d{1,3})\s*[,，]\s*(-?\d{1,3})\s*\]\$/gu),
  ];
  if (
    domains.length !== 1 ||
    !equations.length ||
    definitions.length !== equations.length ||
    /[<>]|\b(?:and|or)\s+(?:also|another)|[∪∩]|\\(?:cup|cap)\b|\\(?:ge|le)q?\b|[≤≥]/iu.test(
      // The sign of the leading coefficient describes the opening,
      // not an extra inequality on the input.
      text.replace(/\$a\s*=\s*-?\d+(?:\.\d+)?\s*[<>]\s*0\$/gu, ""),
    )
  )
    return;
  const { model, expr, label } = equations[0];
  const { a, h, k } = model;
  if (
    equations.some(
      (e) =>
        e.label !== label ||
        e.model.a !== a ||
        e.model.h !== h ||
        e.model.k !== k,
    ) ||
    ![a, 2 * h, 4 * k].every(
      (v) => Number.isSafeInteger(v) && Math.abs(v) <= 10000,
    )
  )
    return;
  const [lo, hi] = domains[0].slice(1).map(Number);
  if (lo >= hi) return;
  const point = (x: number): Point => [x, a * (x - h) ** 2 + k];
  const candidates = [point(lo), point(hi)];
  if (lo < h && h < hi) candidates.splice(1, 0, point(h));
  const value = (fn: typeof Math.min) => {
    const best = fn(...candidates.map((p) => p[1]));
    const where = candidates
      .filter((p) => p[1] === best)
      .map((p) => p[0])
      .join(", ");
    return "$" + best + "$ ($x=" + where + "$)";
  };
  const answer =
    (english ? "Minimum " : "最小值 ") +
    value(Math.min) +
    (english ? ". Maximum " : "。最大值 ") +
    value(Math.max) +
    (english ? "." : "。");
  const reason =
    (english
      ? "Compare both endpoints and the vertex if feasible. "
      : "比较两端点，顶点在区间内时一起比较。") +
    candidates
      .map(
        ([x, y]) =>
          "$" + (label === "y" ? "y" : model.name) + "(" + x + ")=" + y + "$",
      )
      .join(english ? ", " : "，") +
    (english ? "." : "。");
  const chart = {
    title: (english ? "Closed interval   " : "闭区间上的图像　") + expr,
    x: "x",
    y: label,
    lines: [{ name: label, points: sampled(model, candidates) ?? candidates }],
    caption: reason + " " + answer,
  };
  return { chart, answer, reason };
}

// A worked illustration can quote a formula in prose. Replacing a student's
// key requires stronger evidence: the entire task must ask exactly for the
// two extrema of that single function over precisely this closed interval.
export function intervalQuiz(text: string, english: boolean) {
  const task = text
    .replace(/\$([a-z]\(x\)|y)\s*=\s*([^=\n$]{1,80})\$/gu, "F")
    .replace(/\$\[\s*(-?\d{1,3})\s*[,，]\s*(-?\d{1,3})\s*\]\$/gu, "D")
    .replace(/\s+/gu, " ")
    .trim();
  const zh =
    /^(?:已知|给定|设)?(?:二次函数|函数)?\s*F\s*(?:定义在|在)\s*D\s*(?:上|内)?[，,。]?\s*(?:求出?|计算)(?:(?:该|此)?(?:闭)?区间(?:内|上)?的?)?(?:最大值(?:和|与|及|、)最小值|最小值(?:和|与|及|、)最大值)[。.？?]?$/u;
  const en =
    /^(?:find|determine) (?:the )?(?:maximum and minimum|minimum and maximum) of F on D[.?]?$/iu;
  if (zh.test(task) || en.test(task)) return intervalExample(text, english);
}
