import { scalarKey } from "./calculation";
import { splitStudyMath } from "../../lib/study-math";

type Pair = [number, number];
type Chart = {
  x: string;
  y: string;
  lines: { name: string; points: Pair[] }[];
};
const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(a), Math.abs(b));
const same = (a: Pair, b: Pair) => close(a[0], b[0]) && close(a[1], b[1]);
function plain(text: string) {
  return text
    .toLowerCase()
    .replace(/\\(?:left|right|boxed)\b|\\[,;! ]|\$|\\[()[\]]/gu, "")
    .replace(/\\(?:times|cdot)(?![a-z])|[×·]/gu, "*")
    .replace(/[−－]/gu, "-")
    .replace(/[（]/gu, "(")
    .replace(/[）]/gu, ")")
    .replace(/，/gu, ",")
    .replace(/\\[dt]?frac\s*(\d)(\d)(?!\d)/gu, "($1/$2)")
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, "(($1)/($2))")
    .replace(/\{/gu, "(")
    .replace(/\}/gu, ")");
}

function scalar(s: string) {
  const key = scalarKey(s);
  if (!key) return;
  const [a, b] = key.split("/").map(Number);
  const n = a / b;
  if (Number.isFinite(n) && Math.abs(n) <= 1e8) return n;
}

// Parse only affine combinations of one variable. Multiplication is legal
// only by constants, and a denominator must be a nonzero constant.
function affine(source: string, variable: string): Pair | undefined {
  const s = source.replace(/\s+/gu, "");
  if (!s || s.length > 140) return;
  const invalid = (): never => {
    throw Error("not affine");
  };
  let i = 0;
  function factor(): Pair {
    if (s[i] === "(") {
      i++;
      const value = sum();
      if (s[i++] !== ")") return invalid();
      return value;
    }
    if (s[i] === variable) {
      i++;
      return [1, 0];
    }
    const number = /^(?:\d+(?:\.\d+)?|\.\d+)/u.exec(s.slice(i));
    if (!number) return invalid();
    i += number[0].length;
    return [0, Number(number[0])];
  }
  function product(): Pair {
    let [a, b] = factor();
    while (s[i] === "*" || s[i] === "/" || s[i] === "(" || s[i] === variable) {
      const divide = s[i] === "/";
      if (divide || s[i] === "*") i++;
      const [m, c] = factor();
      if (divide) {
        if (m || !c) return invalid();
        a /= c;
        b /= c;
      } else {
        if (a && m) return invalid();
        a = a * c + b * m;
        b *= c;
      }
    }
    return [a, b];
  }
  function sum(): Pair {
    let a = 0,
      b = 0;
    do {
      const minus = s[i] === "-";
      if (minus || s[i] === "+") i++;
      const [m, c] = product();
      a += minus ? -m : m;
      b += minus ? -c : c;
    } while (s[i] === "+" || s[i] === "-");
    return [a, b];
  }
  try {
    const result = sum();
    if (
      i === s.length &&
      result.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e8)
    )
      return result;
  } catch {
    return;
  }
}

function model(text: string) {
  const s = plain(text)
    .replace(/\s+/gu, "")
    .replace(/[.。]$/u, "");
  const eq = /^([a-z])(?:\(([a-z])\))?([+-]\d+(?:\.\d+)?)?=(.+)$/u.exec(s);
  const rhs = eq?.[4] ?? s;
  const x = eq?.[2] ?? rhs.match(/[a-z]/u)?.[0] ?? "";
  if (x && x === eq?.[1]) return;
  const pair = affine(rhs, x);
  if (pair)
    return {
      x,
      y: eq?.[1],
      line: [pair[0], pair[1] - Number(eq?.[3] ?? 0)] as Pair,
    };
}

function points(text: string, output?: string) {
  const coords: Pair[] = [];
  const add = (x: string, y: string) => {
    const a = scalar(x),
      b = scalar(y);
    if (
      a !== undefined &&
      b !== undefined &&
      !coords.some((p) => same(p, [a, b]))
    )
      coords.push([a, b]);
  };
  for (const m of text.matchAll(
    /\(\s*([+-]?[\d.]+(?:\/\d+)?)\s*,\s*([+-]?[\d.]+(?:\/\d+)?)\s*\)/gu,
  ))
    add(m[1], m[2]);
  if (!coords.length) {
    for (const m of text.matchAll(
      /\b[a-z]\(\s*([+-]?\d+(?:\.\d+)?)\s*\)\s*=\s*([+-]?\d+(?:\.\d+)?)/gu,
    ))
      add(m[1], m[2]);
  }
  if (!coords.length && output) {
    const values = [
      ...text.matchAll(/\b([a-z])\s*=\s*([+-]?\d+(?:\.\d+)?)(?![\d+*/-])/gu),
    ];
    if (
      values.length === 4 &&
      values[0][1] === values[2][1] &&
      values[1][1] === values[3][1] &&
      values[0][1] !== values[1][1] &&
      values.some((v) => v[1] === output)
    ) {
      const j = values[0][1] === output ? 0 : 1;
      for (const i of [0, 2]) add(values[i + 1 - j][2], values[i + j][2]);
    }
  }
  if (coords.length !== 2 || close(coords[0][0], coords[1][0])) return;
  const [[x, y], [u, v]] = coords;
  const m = (v - y) / (u - x);
  return [m, y - m * x] as Pair;
}

export function checkLinearChoice(
  stem: string,
  ask: string,
  options: string[],
  correct: number,
  steps: { text: string }[],
): boolean {
  const text = plain(stem + " " + ask);
  if (
    /non[ -]?linear|perpendicular|parallel|tangent|normal line|intersect|shift|approximat|\bround(?:ed)?\b|\bnot\b|垂直|平行|切线|平移|非线性|近似|不正确/iu.test(
      text,
    )
  )
    return true;
  const choices = options.map((o) => model(o));
  const slope =
    !choices.some((c) => c?.x) &&
    /\b(?:slope|gradient|rate of change)\b|斜率|变化率/iu.test(ask);
  if (
    !slope &&
    !/\b(?:line|linear|formula|function|equation|model|relationship)\b|直线|线性|方程|解析式|函数|关系式/iu.test(
      text,
    )
  )
    return true;
  const chosen = choices[correct - 1];
  if (!slope && !choices.some((c) => c?.x)) return true;
  const expected = points(text, chosen?.y);
  if (!expected) return true;
  const matches = options.map((o, i) => {
    if (slope) {
      const n = scalar(
        plain(o).replace(/^\s*(?:m|slope|gradient|斜率)\s*=\s*/u, ""),
      );
      return n === undefined ? undefined : close(n, expected[0]);
    }
    const option = choices[i];
    if (
      !option ||
      (option.y && chosen?.y && option.y !== chosen.y) ||
      (option.x && chosen?.x && option.x !== chosen.x)
    )
      return;
    return same(option.line, expected);
  });
  if (matches[correct - 1] === false || matches.filter(Boolean).length > 1)
    return false;
  for (const step of steps) {
    for (const part of splitStudyMath(step.text)) {
      const expr = plain(part.expression ?? part.raw)
        .trim()
        .replace(/[.。]$/u, "");
      const m = /^(?:slope|gradient|斜率|m)\s*=\s*(.+)$/u.exec(expr);
      if (m) {
        const n = scalar(m[1].split("=").pop()!);
        if (n !== undefined && !close(n, expected[0])) return false;
      }
      const derived = model(expr);
      if (
        derived?.x &&
        derived.y &&
        derived.y === chosen?.y &&
        derived.x === chosen.x &&
        !same(derived.line, expected)
      )
        return false;
    }
  }
  return true;
}

function axis(label: string) {
  const s = plain(label);
  const price = /\b(?:price|p)\b|价格|单价/u.test(s);
  const quantity = /\b(?:quantity|q)\b|数量|产量/u.test(s);
  return price === quantity ? undefined : price ? "p" : "q";
}
function kind(label: string) {
  const s = plain(label);
  const demand = /\b(?:demand|d|qd)\b|需求/u.test(s);
  const supply = /\b(?:supply|s|qs)\b|供给|供应/u.test(s);
  return demand === supply ? undefined : demand ? "d" : "s";
}

// Identify explicitly labelled demand/supply equations only. Nearby examples
// and changes of regime can give several valid curves for the same series.
export function checkLinearChart(nearbyText: string, chart: Chart): boolean {
  const x = axis(chart.x),
    y = axis(chart.y);
  if (
    !x ||
    !y ||
    x === y ||
    /shift|before|after|new curve|平移|移动|变动|变化后/iu.test(nearbyText)
  )
    return true;
  const labelled = splitStudyMath(nearbyText)
    .map((p) =>
      p.expression
        ? p.expression + (p.expression.includes("=") ? ";" : "")
        : p.raw,
    )
    .join("");
  const text = plain(
    labelled
      .replace(/\\(?:mathrm|text)\{([ds])\}/giu, "$1")
      .replace(/([PQ])\s*[_^]\s*(?:\{([ds])\}|([ds])\b)/giu, "$1$2$3"),
  )
    .replace(/\.(?=\s|$)/gu, ";")
    .replace(/\b(and|with|where|supply|demand|price|quantity)\b/gu, ";$1");
  const equations = new Map<string, Pair[]>();
  for (const m of text.matchAll(
    /(?:^|[^a-z0-9])([qp])([ds])?(?:\([pq]\))?\s*=\s*([-+*/()\d.\sqpds]+)(?=$|[,;:。；，：\n]|[\p{Script=Han}])/gu,
  )) {
    const dep = m[1],
      input = dep === "q" ? "p" : "q";
    const rhs = m[3].trim().replace(/\.$/u, "");
    const prefix = text.slice(Math.max(0, m.index - 45), m.index + 1);
    const label =
      /(?:\b(?:demand|supply|d|s)|供给|需求|供应)(?:\s+(?:curve|function|schedule|equation)|曲线|函数)?(?:\s+(?:is|is given by)|为|是)?[\s:：]*$/u.exec(
        prefix,
      );
    const name =
      m[2] ?? /[qp]([ds])/u.exec(rhs)?.[1] ?? (label && kind(label[0]));
    if (!name) continue;
    const pair = affine(rhs.replace(/([qp])[ds]/gu, "$1"), input);
    if (!pair || !pair[0]) continue;
    // Convert to chart coordinates once.
    const line: Pair = dep === y ? pair : [1 / pair[0], -pair[1] / pair[0]];
    const seen = equations.get(name) ?? [];
    if (!seen.some((p) => same(p, line))) seen.push(line);
    equations.set(name, seen);
  }
  for (const series of chart.lines) {
    const name = kind(series.name.replace(/q_?\{?([ds])\}?/giu, "q$1"));
    const lines = name && equations.get(name);
    if (
      !lines ||
      lines.length !== 1 ||
      chart.lines.filter((l) => kind(l.name) === name).length !== 1
    )
      continue;
    const [[m, b]] = lines;
    if (series.points.some(([x, y]) => !close(m * x + b, y))) return false;
  }
  return true;
}
