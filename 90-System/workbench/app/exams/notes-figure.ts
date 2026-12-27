import type { Chart } from "../../lib/exams/contract";
type Series = Chart["lines"][number];
type Mark = { name: "E" | "Qs" | "Qd" | "V"; x: number; y: number };
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
export function coordinate(n: number) {
  if (String(n).length < 9) return String(n);
  for (let d = 1; d <= 100; d++) {
    const p = Math.round(n * d);
    if (
      p !== 0 &&
      Number.isSafeInteger(p) &&
      Math.abs(p / d - n) <= 1e-12 * Math.abs(n)
    )
      return d === 1 ? String(p) : p + "/" + d;
  }
  return "≈" + Number(n.toPrecision(5));
}

function straight(l: Series) {
  const [x, y] = l.points[0],
    [end, last] = l.points.at(-1)!;
  if (end <= x) return;
  const m = (last - y) / (end - x),
    c = y - m * x;
  if (!l.points.every(([x, y]) => close(m * x + c, y))) return;
  return { m, c, includes: (v: number) => v >= x - 1e-9 && v <= end + 1e-9 };
}
// Only the generated closed-interval figure uses samples to trace a curve.
// Its endpoints are included even if the vertex is outside the domain.
export function intervalEndpoints(chart: Chart) {
  if (
    chart.lines.length !== 1 ||
    !/^(?:Closed interval|闭区间上的图像)(?:\s|$)/u.test(chart.title)
  )
    return;
  const pts = chart.lines[0].points;
  return [pts[0], pts.at(-1)!];
}

// Derive labels only for a unique visible intersection of two named lines.
// Never infer demand / supply from a slope alone, or plot outside the axes.
export function guideMarks(chart: Chart): Mark[] {
  if (intervalEndpoints(chart)) {
    const pts = chart.lines[0].points;
    const i = pts.findIndex(
      ([, y], i) =>
        i > 0 &&
        i + 1 < pts.length &&
        (pts[i - 1][1] - y) * (pts[i + 1][1] - y) > 0,
    );
    if (i > 0) return [{ name: "V", x: pts[i][0], y: pts[i][1] }];
  }
  if (
    !/数量|quantity|\bQ\b/iu.test(chart.x) ||
    !/价格|price|\bP\b/iu.test(chart.y)
  )
    return [];
  const find = (name: RegExp) => {
    const matches = chart.lines.filter((l) => name.test(l.name));
    return matches.length === 1 ? straight(matches[0]) : undefined;
  };
  const demand = find(/需求|demand/iu),
    supply = find(/供给|supply/iu);
  if (!demand || !supply || demand.m >= 0 || supply.m <= 0) return [];
  const x = (demand.c - supply.c) / (supply.m - demand.m),
    y = supply.m * x + supply.c;
  if (!demand.includes(x) || !supply.includes(x)) return [];
  const marks: Mark[] = [{ name: "E", x, y }];
  const caps = chart.lines
    .filter((l) => /限价|上限|ceiling|price cap/iu.test(l.name))
    .map(straight)
    .filter((l) => l && l.m === 0 && l.c < y);
  if (caps.length === 1 && caps[0]) {
    const cap = caps[0],
      s = (cap.c - supply.c) / supply.m,
      d = (cap.c - demand.c) / demand.m;
    if (
      supply.includes(s) &&
      demand.includes(d) &&
      cap.includes(s) &&
      cap.includes(d) &&
      s < d
    )
      marks.push(
        { name: "Qs", x: s, y: cap.c },
        { name: "Qd", x: d, y: cap.c },
      );
  }
  return marks;
}
export function legend(l: Series, marks: Mark[], endpoints?: Series["points"]) {
  const vertex = marks[0];
  const pts =
    endpoints && vertex?.name === "V"
      ? [endpoints[0], [vertex.x, vertex.y], endpoints[1]]
      : (endpoints ?? l.points);
  return pts
    .map(([x, y]) => "(" + coordinate(x) + ", " + coordinate(y) + ")")
    .join("   ");
}
