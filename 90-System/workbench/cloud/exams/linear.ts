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

// Ax + By + C. A product needs a constant factor, a divisor a nonzero
// constant. Keep the same bounded grammar for single-variable models.
type Coefficients = [number, number, number];
function coefficients(
  source: string,
  x: string,
  y?: string,
): Coefficients | undefined {
  const s = source.replace(/\s+/gu, "");
  if (!s || s.length > 140) return;
  const invalid = (): never => {
    throw Error("not affine");
  };
  let i = 0;
  function factor(): Coefficients {
    if (s[i] === "(") {
      i++;
      const value = sum();
      if (s[i++] !== ")") return invalid();
      return value;
    }
    if (s[i] === x || (y && s[i] === y)) {
      i++;
      return s[i - 1] === x ? [1, 0, 0] : [0, 1, 0];
    }
    const number = /^(?:\d+(?:\.\d+)?|\.\d+)/u.exec(s.slice(i));
    if (!number) return invalid();
    i += number[0].length;
    return [0, 0, Number(number[0])];
  }
  function product(): Coefficients {
    let [a, b, c] = factor();
    while (
      s[i] === "*" ||
      s[i] === "/" ||
      s[i] === "(" ||
      s[i] === x ||
      (y && s[i] === y)
    ) {
      const divide = s[i] === "/";
      if (divide || s[i] === "*") i++;
      const [u, v, w] = factor();
      if (divide) {
        if (u || v || !w) return invalid();
        a /= w;
        b /= w;
        c /= w;
      } else {
        if ((a || b) && (u || v)) return invalid();
        a = a * w + c * u;
        b = b * w + c * v;
        c *= w;
      }
    }
    return [a, b, c];
  }
  function sum(): Coefficients {
    let a = 0,
      b = 0,
      c = 0;
    do {
      const minus = s[i] === "-";
      if (minus || s[i] === "+") i++;
      const [u, v, w] = product();
      a += minus ? -u : u;
      b += minus ? -v : v;
      c += minus ? -w : w;
    } while (s[i] === "+" || s[i] === "-");
    return [a, b, c];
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

function affine(source: string, variable: string): Pair | undefined {
  const terms = coefficients(source, variable);
  if (terms) return [terms[0], terms[2]];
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

// Compare complete equations independent of scale and side order. Normalise
// by the normal vector so vertical lines need no special slope sentinel.
function normal(a: number, b: number, c: number): Coefficients | undefined {
  const scale = Math.hypot(a, b);
  if (!scale || !Number.isFinite(c / scale)) return;
  return [a / scale, b / scale, c / scale];
}
function sameLine(a: Coefficients, b: Coefficients) {
  const sign = a[0] * b[0] + a[1] * b[1] < 0 ? -1 : 1;
  return a.every((v, i) => close(v, sign * b[i]));
}
function componentOf(line: Coefficients, index: 0 | 1) {
  return line[1] ? -line[index === 0 ? 0 : 2] / line[1] : undefined;
}
type Axes = [string, string];
type Equation = { x: string; y?: string; line: Coefficients };
function equation(
  raw: string,
  [x, y]: Axes,
  allowAxis = false,
): Equation | undefined {
  const text = plain(raw)
    .trim()
    .replace(/[.。]$/u, "");
  const [lhs, rhs, extra] = text.split("=");
  if (rhs && extra === undefined && !/[a-z]\s*\([a-z]\)/u.test(lhs)) {
    const left = coefficients(lhs, x, y),
      right = coefficients(rhs, x, y);
    if (left && right) {
      const line = normal(
        left[0] - right[0],
        left[1] - right[1],
        left[2] - right[2],
      );
      if (line && (allowAxis || (line[0] && line[1]))) return { x, y, line };
    }
  }
  const explicit = model(text);
  if (!explicit) return;
  const [m, c] = explicit.line;
  const line = normal(m, -1, c);
  if (line) return { x: explicit.x, y: explicit.y, line };
}

function points(text: string, output?: string, input?: string) {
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
  if (coords.length && output && input && output !== input) {
    const order = /\(\s*([a-z])\s*,\s*([a-z])\s*\)/u.exec(text);
    if (order?.[1] === output && order[2] === input)
      for (const p of coords) [p[0], p[1]] = [p[1], p[0]];
  }
  if (!coords.length) {
    for (const m of text.matchAll(
      /\b([a-z])\(\s*([+-]?\d+(?:\.\d+)?)\s*\)\s*=\s*([+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)(?!\d|\s*[+*/-])/gu,
    ))
      if (!output || m[1] === output) add(m[2], m[3]);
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
  if (coords.length !== 2) return;
  const [[x, y], [u, v]] = coords;
  return normal(v - y, x - u, y * u - x * v);
}

// Prefer complete TeX spans. A sentence can describe a substitution as
// well as the final model, so a scalar assignment is not itself a line.
function statedLines(text: string, axes: Axes) {
  const result: Equation[] = [];
  for (const part of splitStudyMath(text)) {
    const s = plain(part.expression ?? part.raw).trim();
    for (const fragment of s.split(/[,;；。]|\.(?!\d)|\n/u)) {
      // Read the whole relation first. Matching just "y=..." inside
      // "2x-y=..." would silently discard a coefficient.
      if (!fragment.includes("=")) continue;
      const relation = fragment.split(/[a-z]{2,}|[^a-z0-9+*/().=\s-]/u).pop()!;
      const full = equation(relation, axes);
      if (full?.x && full.y && full.line[0] && full.line[1]) {
        result.push(full);
        continue;
      }
      const source = fragment.match(
        /(?:^|[^a-z])([a-z](?:\([a-z]\))?(?:\s*[+-]\s*\d+(?:\.\d+)?)?\s*=\s*.+)$/u,
      )?.[1];
      if (!source) continue;
      const [lhs, ...terms] = source.split("=");
      for (const term of terms) {
        const m = equation(lhs + "=" + term, axes);
        if (m?.x && m.y && m.line[0] && m.line[1]) result.push(m);
      }
    }
  }
  return result;
}

function labelled(text: string, intercept: boolean) {
  const pattern = intercept
    ? /(?:\b(?:[bc]|y[ -]?intercept)|纵截距|(?<!横)截距)\s*(?:=|is\b|为|是|:|：)\s*([-+*/\d.()= \t]+)/gu
    : /(?:\b(?:slope|gradient|m)|斜率)\s*(?:=|is\b|为|是|:|：)\s*([-+*/\d.()= \t]+)/gu;
  const nums: number[] = [];
  // In a + bt, b can be a rate. An explicit local definition takes
  // precedence over the conventional name of the intercept in mx + b.
  // Compare that value to the slope, retaining the original printed text.
  const labels = plain(text).replace(
    /(?:\b(?:slope|gradient|hourly (?:tariff|rate)|rate of change)|斜率|变化率|每小时费率)\s*(?:is\b|为|是|:|：)?\s*b(?=\s*=)/gu,
    " m",
  );
  for (const entry of labels.matchAll(pattern)) {
    if (/^[a-z^]/u.test(entry.input.slice(entry.index + entry[0].length)))
      continue;
    const n = scalar(entry[1].trim().replace(/\.$/u, "").split("=").pop()!);
    if (n !== undefined) nums.push(n);
  }
  return nums;
}
export function checkLinearAnswer(
  stem: string,
  p: AnswerPart,
  onVerified?: () => void,
): boolean {
  return checkLinearChoice(stem, p.ask, [p.answer], 1, p.steps, onVerified);
}
export function checkLinearChoice(
  stem: string,
  ask: string,
  options: string[],
  correct: number,
  steps: { text: string }[],
  onVerified?: () => void,
): boolean {
  const text = plain(stem + " " + ask);
  if (
    /non[ -]?linear|perpendicular|parallel|tangent|normal line|intersect|shift|approximat|\bround(?:ed)?\b|\b(?:not|except|incorrect|false|roots?|quadratic|derivative|inverse)\b|垂直|平行|切线|平移|非线性|近似|不正确|二次|导数|反函数|求根/iu.test(
      text,
    )
  )
    return true;
  if (correct < 1 || correct > options.length) return false;
  const named = options.map(model).find((m) => m?.x && m.y);
  const axes: Axes =
    named?.y && ![named.x, named.y].every((v) => v === "x" || v === "y")
      ? [named.x, named.y]
      : ["x", "y"];
  // Only treat x=k or y=k as a whole line in a line question, not when
  // choosing a scalar solution of an unrelated equation.
  const allowAxis = /\b(?:lines?|linear)\b|直线|线性/iu.test(text);
  const choices = options.map((o) => {
    const lines = statedLines(o, axes);
    return (
      equation(o, axes, allowAxis) ??
      (lines.length &&
      lines.every(
        (l) =>
          l.y === lines[0].y &&
          l.x === lines[0].x &&
          sameLine(l.line, lines[0].line),
      )
        ? lines[0]
        : undefined)
    );
  });
  const chosen = choices[correct - 1];
  const slope =
    !choices.some((c) => c?.x) &&
    /\b(?:slope|gradient|rate of change)\b|斜率|变化率/iu.test(ask);
  const intercept =
    !choices.some((c) => c?.x) && /y[ -]?intercept|纵截距/iu.test(ask);
  if (slope && intercept) return true;
  const component = slope ? 0 : intercept ? 1 : undefined;
  if (
    component === undefined &&
    (!choices.some((c) => c?.x) ||
      (!choices.some((c) => c?.x && c.y) &&
        !/\b(?:line|linear(?:ly)?|formula|function|equation|model|relationship)\b|直线|线性|方程|解析式|函数|关系式/iu.test(
          text,
        )))
  )
    return true;
  const givenLines = statedLines(stem + " " + ask, axes);
  if (givenLines.length > 1) return true;
  const comparable = (c: typeof chosen) =>
    c &&
    (!c.y || !chosen?.y || c.y === chosen.y) &&
    (!c.x || !chosen?.x || c.x === chosen.x);
  const direct = givenLines[0];
  const equivalent =
    /equivalent|same (?:line|model|function)|rewrite|等价|同一条直线|改写/iu.test(
      ask,
    );
  const given =
    points(text, chosen?.y, chosen?.x) ??
    (component !== undefined || (equivalent && comparable(direct))
      ? direct?.line
      : undefined);
  const derived: Coefficients[] = [];
  const slopes: number[] = [],
    intercepts: number[] = [];
  for (const { text: step } of steps) {
    if (
      /\b(?:wrong|incorrect|reject|eliminate|not|distractor|try|suppose|if)\b|排除|错误|不符|不成立|不正确|假设|若/iu.test(
        step,
      )
    )
      continue;
    for (const line of statedLines(step, axes)) {
      if (!comparable(line)) continue;
      if (!derived.some((d) => sameLine(d, line.line))) derived.push(line.line);
    }
    slopes.push(...labelled(step, false));
    intercepts.push(...labelled(step, true));
  }
  const expected = given ?? (derived.length === 1 ? derived[0] : undefined);
  if (given && derived.some((line) => !sameLine(given, line))) return false;
  const matches = options.map((o, i) => {
    if (component !== undefined) {
      const value =
        scalar(
          plain(o)
            .trim()
            .replace(/[.。]$/u, ""),
        ) ?? labelled(o, intercept)[0];
      const values = intercept ? intercepts : slopes;
      const target =
        (expected && componentOf(expected, component)) ??
        (values.every((n) => close(n, values[0])) ? values[0] : undefined);
      if (value === undefined || target === undefined) return;
      return close(value, target);
    }
    const c = choices[i];
    if (!c || !comparable(c)) return;
    if (!expected) {
      if (chosen?.x && i !== correct - 1 && sameLine(chosen.line, c.line))
        return true;
      return;
    }
    return sameLine(c.line, expected);
  });
  if (
    matches[correct - 1] === false ||
    matches.some((match, i) => match && i !== correct - 1)
  )
    return false;
  const reference = expected ?? (chosen?.x ? chosen.line : undefined);
  if (reference && reference[1]) {
    const [a, b, c] = reference;
    if (
      slopes.some((n) => !close(n, -a / b)) ||
      intercepts.some((n) => !close(n, -c / b))
    )
      return false;
  }
  if (given && matches.every((m) => m !== undefined)) onVerified?.();
  return true;
}

function axis(label: string) {
  const s = plain(label);
  const price = /\b(?:price|p)\b|价格|单价/u.test(s);
  const quantity = /\b(?:quantity|q)\b|数量|产量/u.test(s);
  return price === quantity ? undefined : price ? "p" : "q";
}
function kind(label: string) {
  const s = plain(label.replace(/q_?\{?([ds])\}?/giu, "q$1"));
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
    /shift|new curve|平移|曲线移动|曲线变动/iu.test(nearbyText)
  )
    return true;
  const equations = market(nearbyText, y);
  for (const series of chart.lines) {
    const name = kind(series.name);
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

export function market(nearbyText: string, y: "p" | "q") {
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
      .replace(/([PQ])\s*[_^]\s*(?:\{([ds])\}|([ds])\b)/giu, "$1$2$3")
      .replace(
        /\b([ds])\s*\(\s*([pq])\s*\)\s*=/giu,
        (_, label, x) => (x.toLowerCase() === "p" ? "q" : "p") + label + "=",
      ),
  )
    .replace(
      /\b(demand|supply|d|s)\s*(?:is|:|=)\s*(?=[+\d.-][\d.+*/ -]*([pq])\b)/gu,
      (_, name, x) => (x === "p" ? "q" : "p") + name[0] + "=",
    )
    .replace(/\.(?=\s|$)/gu, ";")
    .replace(
      /\b(and|with|where|supply|demand|price|quantity|at|when)\b/gu,
      ";$1",
    );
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

    const pair = affine(rhs.replace(/([qp])[ds]/gu, "$1"), input);
    if (!pair || !pair[0]) continue;
    const id =
      name ||
      (/\b(?:market|supply|demand|equilibrium|ceiling)\b|市场|需求|供给|均衡|限价/u.test(
        text,
      )
        ? pair[0] < 0
          ? "d"
          : "s"
        : undefined);
    if (!id) continue;
    // Convert to chart coordinates once.
    const line: Pair = dep === y ? pair : [1 / pair[0], -pair[1] / pair[0]];
    const seen = equations.get(id) ?? [];
    if (!seen.some((p) => same(p, line))) seen.push(line);
    equations.set(id, seen);
  }
  return equations;
}

// Canonical axes for the two equations are (input, output), or (Q, P) in
// market questions. The original problem takes priority over worked statements.
function meeting(a: Pair, b: Pair): Pair | undefined {
  if (close(a[0], b[0])) return;
  const x = (b[1] - a[1]) / (a[0] - b[0]);
  const y = a[0] * x + a[1];
  if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
}
const priceControl =
  /(?:\b(?:price )?(?:ceiling|cap|maximum price|floor|minimum price)\b|价格上限|价格下限|限价|最高价|最低价)\s*(?:(?:is|of|at|set|equal to|为|是|定为)\s*)*(?:p(?:_?\(?c\)?)?\s*)?[:=]?\s*[£€¥]?\s*(\d+(?:\.\d+)?(?:\/\d+)?)(?!\d)/u;
function controlledPrice(text: string) {
  const m = priceControl.exec(plain(text));
  return m ? scalar(m[1]) : undefined;
}
function report(text: string) {
  return plain(
    text
      .replace(/\\(?:ast|star)\b|∗/gu, "*")
      .replace(/\\[td]?frac\s*\{(-?\d+)\}\s*\{(\d+)\}/gu, "$1/$2"),
  )
    .replace(/\\(?:approx|simeq)(?![a-z])/gu, "≈")
    .replace(/\s*\/\s*/gu, "/")
    .replace(/\.(?=\s|$)/gu, " ");
}

type Reading = [string, string];
function coords(input: string) {
  const all: Reading[] = [];
  for (const m of input.matchAll(
    /\(\s*([+-]?[\d.]+(?:\/\d+)?)\s*,\s*([+-]?[\d.]+(?:\/\d+)?)\s*\)/gu,
  )) {
    if (scalar(m[1]) !== undefined && scalar(m[2]) !== undefined)
      all.push([m[1], m[2]]);
  }
  return all;
}

// Accept two complete affine expressions with the same independent variable.
// A surrounding sentence need not use y=, e.g. "Compare 6x+14 and 8x+4".
function intersection(text: string, equationOnly = false) {
  const lines: Pair[] = [];
  const variables = new Set<string>();
  for (const fragment of splitStudyMath(text)) {
    for (const s of plain(fragment.expression ?? fragment.raw).split(
      /\b(?:and|versus|vs|with)\b|[与和及、,;:，。；：\n]|\.(?=\s|$)/gu,
    )) {
      const parts = s.trim().split("=");
      if (
        parts.length > 2 ||
        (equationOnly &&
          (parts.length !== 2 || !parts.every((t) => model(t)?.x)))
      )
        continue;
      for (const side of parts) {
        const expr = side
          .trim()
          .replace(/^(?:[a-z]{2,}\s+|[\p{Script=Han}]\s*)+/u, "")
          .replace(/(?:\s+[a-z]{2,}|\s*[\p{Script=Han}])+$/u, "");
        if (!/\d/u.test(expr)) continue;
        const line = model(expr);
        if (!line?.x) continue;
        variables.add(line.x);
        if (!lines.some((p) => same(line.line, p))) lines.push(line.line);
      }
    }
  }
  return lines.length === 2 && variables.size === 1
    ? meeting(lines[0], lines[1])
    : undefined;
}
function answerNumber(text: string) {
  const value = text
    .trim()
    .replace(
      /\s+(?:credits?(?:\s+per\s+unit)?|units?|元|个单位)(?:[.]|。)?$/iu,
      "",
    );
  return scalar(
    value.replace(/^\s*(?:[pq]|price|quantity|shortage)\s*[:=]\s*/iu, ""),
  );
}
export function sameNumericOption(a: string, b: string) {
  const x = answerNumber(a),
    y = answerNumber(b);
  return (
    x !== undefined &&
    y !== undefined &&
    close(x, y) &&
    (scalar(a) !== undefined || scalar(b) !== undefined)
  );
}
type AnswerPart = { ask: string; answer: string; steps: { text: string }[] };

// A rounded display has a tolerance of half a unit in the last printed
// place, only when the question or response calls it approximate.
export function agrees(raw: string, expected: number, context: string) {
  const n = scalar(raw);
  if (n === undefined) return;
  if (close(n, expected)) return true;
  if (
    !/≈|approx|rounded|round to|nearest|decimal places?|d\.?p\.?\b|about|约|近似|四舍五入|小数/u.test(
      context,
    ) ||
    !/^[+-]?\d+(?:\.\d+)?$/u.test(raw)
  )
    return false;
  const precision =
    /(\d|one|two|three|一|两|二|三)\s*(?:decimal places?|d\.?p\.?\b|位小数)/u.exec(
      context,
    )?.[1];
  const places: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
  };
  const digits = Math.max(
    raw.split(".")[1]?.length ?? 0,
    precision ? (places[precision] ?? Number(precision)) : 0,
  );
  return Math.abs(n - expected) <= 0.5 * 10 ** -digits + 1e-10;
}

// Read only complete numeric claims. In particular, y=8x+4 does not state y=8.
function claims(text: string) {
  // Read the first complete value in an equality chain. The arithmetic
  // validator independently checks every subsequent '=' or approximation.
  text = text.replace(
    /(\b[xyqp](?:\^\(?\*\)?|\*)?\s*=\s*[+-]?\d+(?:\.\d+)?(?:\/\d+)?)\s*(?=[=≈])/gu,
    "$1;",
  );
  const result = new Map<string, string>();
  for (const m of text.matchAll(
    /(?:\b([xyqp])(?:\^\(?\*\)?|\*)?\s*(?:[=:≈]|is\b)|\b(price|quantity|common cost|shortage|surplus|excess supply|excess demand)\b|(共同费用|共同成本|价格|数量|短缺量?|过剩量?))\s*(?:(?:is|of|equals?|为|是|[:=≈])\s*)?(?:(?:approximately|about|约为?|≈)\s*)?[£€¥]?\s*([+-]?\d+(?:\.\d+)?(?:\/\d+)?)(?![\da-z.]|\s*[+*/=-])/gu,
  )) {
    const key =
      m[1] ??
      (/price|价格/u.test(m[2] ?? m[3])
        ? "p"
        : /quantity|数量/u.test(m[2] ?? m[3])
          ? "q"
          : /cost|共同/u.test(m[2] ?? m[3])
            ? "y"
            : "gap");
    if (!result.has(key)) result.set(key, m[4]);
  }
  return result;
}

// Distinguish how much buyers want, how much sellers offer, and actual
// transactions. Keep the labels on intermediate results as well as answers.
function quantityText(raw: string) {
  return report(raw)
    .replace(
      /q\s*_\s*(?:\((?:\\(?:text|mathrm)\()?([dst]|traded)\)?\)?|([dst])\b)/gu,
      "q$1$2",
    )
    .replace(
      /\b(?:quantity (?:that (?:is|will be) )?(?:actually )?(?:traded|sold|exchanged|transacted)|(?:actual |traded )?(?:sales volume|trade volume)|traded quantity|volume of trade|actual sales|qtraded)\b|(?:实际)?(?:成交量|交易量|销售量|成交数量|交易数量)/gu,
      " qt ",
    )
    .replace(/\b(?:quantity demanded|demanded quantity)\b|需求量/gu, " qd ")
    .replace(/\b(?:quantity supplied|supplied quantity)\b|供[给应]量/gu, " qs ")
    .replace(/\s+/gu, " ")
    .trim();
}
type Quantities = { qd: number; qs: number; qt: number };
function readings(text: string) {
  const values: [keyof Quantities, string][] = [];
  for (const m of text.matchAll(
    /(?<![+*/-]\s?)\b(q[dst])\b\s*(?:(?:is|of|equals?|will be|are|为|是|只有|[:=≈：])\s*)?(?:(?:approximately|about|约为?)\s*)?([+-]?\d+(?:\.\d+)?(?:\/\d+)?)(?![\da-z.]|\s*[+*/=-])/gu,
  ))
    values.push([m[1] as keyof Quantities, m[2]]);
  for (const m of text.matchAll(
    /\b(\d+(?:\.\d+)?(?:\/\d+)?) units? (?:(?:are|can be|will be|are actually) )?(?:traded|sold|exchanged)\b/gu,
  ))
    values.push(["qt", m[1]]);
  return values;
}
function quantities(
  input: string,
  d?: Pair,
  s?: Pair,
  point?: Pair,
): Quantities | undefined {
  const text = quantityText(input);
  if (
    /\b(?:tax|subsidy|quota|shift|government purchases|black market|unless|different prices)\b|税|补贴|配额|黑市|政府收购/u.test(
      text,
    )
  )
    return;
  const limit = controlledPrice(input);
  // Strip the whole control first. Neither "at a price ceiling of 20"
  // nor "a ceiling at P=20" independently sets the transaction price.
  const prices = [
    ...text
      .replace(priceControl, "")
      .matchAll(
        /(?:\bat (?:(?:a|the) )?(?:market )?price (?:of |= *)?|\b(?:at |when )?p\s*=|价格为)\s*[£€¥]?\s*(\d+(?:\.\d+)?(?:\/\d+)?)(?![\da-z]|\s*[+*/-])/gu,
      ),
  ].map((m) => scalar(m[1]));
  if (new Set([...prices, limit].filter((n) => n !== undefined)).size > 1)
    return;
  let price = limit ?? prices[0];
  let qd: number | undefined, qs: number | undefined;
  if (d && s && point && price !== undefined && d[0] < 0 && s[0] > 0) {
    // A non-binding price control leaves the clearing price in effect.
    // A control stated as "a ceiling of P=8" is still a ceiling. An
    // explicit request to evaluate at that price is a separate case.
    if (limit !== undefined && !prices.length) {
      if (
        /ceiling|maximum price|price cap|价格上限|最高限价|最高价/u.test(text)
      )
        price = Math.min(price, point[1]);
      if (/floor|minimum price|价格下限|最低限价|最低价/u.test(text))
        price = Math.max(price, point[1]);
    }
    qd = (price - d[1]) / d[0];
    qs = (price - s[1]) / s[0];
  } else {
    const given = readings(text);
    const fixed = (key: keyof Quantities) => {
      const values = new Set(
        given.filter(([k]) => k === key).map(([, v]) => scalar(v)),
      );
      if (values.size === 1) return [...values][0];
    };
    qd = fixed("qd");
    qs = fixed("qs");
  }
  if (qd !== undefined && qs !== undefined && qd >= 0 && qs >= 0)
    return { qd, qs, qt: Math.min(qd, qs) };
}
// Independent of the solution and key. Only compare labelled functions of
// one unchanged market, never a shift, a second regime or a trial value.
export function marketAtPrice(input: string) {
  const curves = market(input, "p");
  const demand = curves.get("d"),
    supply = curves.get("s");
  if (demand?.length !== 1 || supply?.length !== 1) return;
  const d = demand[0],
    s = supply[0];
  const point = meeting(d, s);
  const values = quantities(input, d, s, point);
  if (!values) return;
  const control = controlledPrice(input);
  return {
    ...values,
    clearingPrice: point?.[1],
    changed(work: string) {
      const other = market(work, "p");
      const limit = controlledPrice(work);
      return (
        other.get("d")?.some((v) => !same(d, v)) ||
        other.get("s")?.some((v) => !same(s, v)) ||
        (limit !== undefined && control !== undefined && !close(limit, control))
      );
    },
  };
}

// A shortage can be the context for a clearing price or a share, rather
// than the quantity requested. Use the same units in both answer checks.
type MarketMeasure = { kind: "price" | "percent" | "ratio"; value: number };
// Only an explicit request identifies a distinct operation for duplicate
// detection. A worked answer or a list of options cannot establish intent.
export function gapTarget(ask: string) {
  const text = quantityText(ask);
  if (/\b(?:percent(?:age)?|per cent)\b|%|百分/u.test(text)) return "percent";
  if (/\b(?:ratio|fraction|proportion|share)\b|比例|比率|占比/u.test(text))
    return "ratio";
  if (
    /\b(?:what|which|find|determine|calculate) (?:is )?(?:the )?(?:(?:equilibrium|(?:market[ -])?clearing) price\b|price (?:would |will |that |must |(?:is (?:needed|required) )?to )?(?:clear|remove|eliminate|resolve)s?\b)|(?:求|计算)(?:均衡|出清)价|(?:什么|哪个|何种)价格(?:可以|能)?消除/u.test(
      text,
    )
  )
    return "price";
  if (
    /\b(?:traded|sold|qt|(?:what|which|find|calculate|determine) (?:is )?(?:the )?price|price (?:increase|decrease|change)|how much (?:must|should) (?:the )?price)\b|成交|价格变动|价格变化/u.test(
      text,
    )
  )
    return "unknown";
  if (
    /(?:\b(?:what is|how (?:large|big) is|calculate|find|determine) (?:the )?(?:(?:size|magnitude|amount) of (?:the )?)?(?:shortage|excess demand)\b|(?:求|计算)(?:短缺量|超额需求)|(?:短缺量|超额需求)(?:是|为)?多少)[?？.。]?\s*$/u.test(
      text,
    )
  )
    return "gap";
}
export function gapMeasure(
  ask: string,
  shortage: boolean,
  surplus: boolean,
  amounts?: Quantities,
  clearingPrice?: number,
): MarketMeasure | "gap" | "unknown" {
  const target = gapTarget(ask);
  if (target === "unknown") return "unknown";
  if (target === "price")
    return clearingPrice === undefined
      ? "unknown"
      : { kind: "price", value: clearingPrice };
  if (target === "percent" || target === "ratio") {
    const text = quantityText(ask);
    // A percentage without its base is ambiguous. Never silently use the
    // number of units, or assume that demand is always the denominator.
    const bases = [
      ...text.matchAll(
        /(?:(?:\b(?:percent(?:age)?|per cent|fraction|proportion|share)|%) of |\b(?:shortage|surplus|excess demand|excess supply) to |占\s*)(?:the )?(\b(?:demand|supply|qd|qs)\b|需求|供给|供应)/gu,
      ),
    ];
    if (!amounts || bases.length !== 1 || shortage === surplus)
      return "unknown";
    const base = /^(?:demand|qd|需求)$/u.test(bases[0][1])
      ? amounts.qd
      : amounts.qs;
    if (!base) return "unknown";
    const gap = shortage ? amounts.qd - amounts.qs : amounts.qs - amounts.qd;
    return {
      kind: target,
      value: Math.max(0, gap) / base,
    };
  }
  // Directional options may still be checked against the computed gap
  // when the prompt alone doesn't identify a distinct operation.
  return "gap";
}
export function matchesMeasure(
  measure: MarketMeasure,
  raw: string,
  context: string,
) {
  const text = report(raw).trim().replace(/。$/u, "");
  if (measure.kind === "price") {
    const amount =
      claims(text).get("p") ??
      text
        .replace(/^[£€¥]\s*/u, "")
        .replace(/\s*(?:credits?(?: per unit)?|dollars?|元)$/u, "");
    return agrees(amount, measure.value, context);
  }
  const amount = text.replace(/\s*(?:\\?%|per ?cent)$/u, "");
  const scale = amount !== text || measure.kind === "percent" ? 100 : 1;
  return agrees(amount, measure.value * scale, context);
}
export function checkRelations(
  stem: string,
  p: AnswerPart,
  options: string[],
  onVerified?: () => void,
) {
  if (
    /\b(?:except|false|not|shift|tax|revision|revised|changed)\b|不是|调整后|修订后|变化后/iu.test(
      p.ask,
    )
  )
    return true;
  const input = stem + "\n" + p.ask;
  const worked = p.steps.map((s) => s.text).join("\n");
  const question = plain(p.ask);
  const focus =
    /^(?:which (?:option|answer|pair|point|statement)|choose|select|选择|哪一)/u.test(
      question,
    ) &&
    !/equilibrium|intersect|shortage|surplus|均衡|交点|过剩|短缺/u.test(
      question,
    )
      ? plain(input)
      : question;
  const equilibrium = /equilibrium|market.clear|clearing|均衡|出清/u.test(
    focus,
  );
  const crosses =
    /intersect|crossing|break.even|cost the same|equal cost|meet|交点|相交|费用相等|成本相同/u.test(
      focus,
    );
  const shortage = /shortage|excess demand|短缺|供不应求/u.test(focus);
  const surplus =
    !/consumer|producer|total|消费者|生产者/u.test(focus) &&
    /surplus|excess supply|过剩|供过于求/u.test(focus);
  const asked = quantityText(p.ask).replace(
    /\bq[ds]\s*(?:=|is|为|是)\s*(?=[\d+-])/gu,
    " ",
  );
  const keys = new Set(asked.match(/\bq[dst]\b/gu) ?? []);
  if (
    /how many units (?:will be|are|can be) (?:actually )?(?:traded|sold)|how many units (?:will )?(?:trade|change hands)|成交多少/u.test(
      asked,
    )
  )
    keys.add("qt");
  const quantityTarget =
    keys.size === 1 ? ([...keys][0] as keyof Quantities) : undefined;
  if (!equilibrium && !crosses && !shortage && !surplus && !keys.size)
    return true;
  const lines = market(input, "p");
  const d = lines.get("d"),
    s = lines.get("s");
  const known = d?.length === 1 && s?.length === 1;
  // In a narrative problem the worked equality can be the only explicit
  // statement of both models. Never infer them from a collection of trials.
  const original = known
    ? meeting(d[0], s[0])
    : crosses
      ? intersection(input)
      : undefined;
  const expected =
    original ?? (crosses ? intersection(worked, true) : undefined);
  const measures =
    keys.size || shortage || surplus
      ? quantities(
          input,
          known ? d[0] : undefined,
          known ? s[0] : undefined,
          original,
        )
      : undefined;
  // Under a nonbinding ceiling or floor students may first evaluate both
  // curves at the posted limit before finding the actual clearing quantity.
  const hypothetical =
    controlledPrice(input) !== undefined &&
    original &&
    measures &&
    close(measures.qd, measures.qs);
  const measure =
    shortage || surplus
      ? gapMeasure(
          question,
          shortage,
          surplus,
          measures,
          known ? original?.[1] : undefined,
        )
      : undefined;
  const gap = measure === "gap";
  let value: number | undefined, target: string | undefined;
  let difference: number | undefined;
  if (gap) {
    if (measures) difference = measures.qd - measures.qs;
    if (difference !== undefined) {
      target = "gap";
      value =
        shortage && surplus
          ? Math.abs(difference)
          : Math.max(0, shortage ? difference : -difference);
      if (
        equilibrium &&
        !/shortage|excess demand|surplus|excess supply|短缺|过剩|供不应求/iu.test(
          p.answer + " " + worked,
        )
      )
        return false;
    }
  } else if (
    !measure &&
    measures &&
    quantityTarget &&
    !equilibrium &&
    (!hypothetical || quantityTarget === "qt")
  ) {
    target = quantityTarget;
    value = measures[quantityTarget];
  } else if (!measure && expected && (equilibrium || crosses)) {
    const first = known
      ? quantityTarget === "qt" ||
        /quantity|volume|数量|均衡量|\bq\b/u.test(focus)
      : /\bx\b|横坐标/u.test(focus);
    const second = known
      ? /price|价格|均衡价|\bp\b/u.test(focus)
      : /\by\b|纵坐标/u.test(focus);
    if (first !== second) {
      target = known ? (first ? "q" : "p") : first ? "x" : "y";
      value = expected[first ? 0 : 1];
    }
  }

  const swapped = known ? /\(\s*p\s*,\s*q\s*\)/u : /\(\s*y\s*,\s*x\s*\)/u;
  function match(raw: string) {
    const text = report(raw),
      context = focus + " " + text;
    for (const m of text.matchAll(
      /(?:^|[=:\s])([+-]?\d+\/\d+)\s*≈\s*([+-]?\d+(?:\.\d+)?)(?![\d.+*/-])/gu,
    )) {
      const exact = scalar(m[1]);
      if (exact !== undefined && agrees(m[2], exact, context) === false)
        return false;
    }
    if (typeof measure === "object")
      return matchesMeasure(measure, raw, context);
    if (measure === "unknown") return;
    if (measures) {
      const labelled = readings(quantityText(raw)).filter(
        ([key]) => !hypothetical || key === "qt",
      );
      if (
        labelled.some(([key, v]) => agrees(v, measures[key], context) === false)
      )
        return false;
      if (
        quantityTarget &&
        target === quantityTarget &&
        labelled.some(([key]) => key === quantityTarget)
      )
        return true;
    }
    const named = claims(text);
    if (expected && (equilibrium || crosses)) {
      const pairs = coords(text);
      if (pairs.length === 1) {
        const [x, y] = pairs[0];
        const reverse = swapped.test(context);
        return (
          agrees(x, expected[reverse ? 1 : 0], context) &&
          agrees(y, expected[reverse ? 0 : 1], context)
        );
      }
      if (!gap) {
        const a = named.get(known ? "q" : "x"),
          b = named.get(known ? "p" : "y");
        if (
          (a && agrees(a, expected[0], context) === false) ||
          (b && agrees(b, expected[1], context) === false)
        )
          return false;
        if (a && b) return true;
      }
    }
    if (value === undefined || !target) return;
    if (
      target === "gap" &&
      difference !== undefined &&
      !/\b(?:not|no|instead)\b|并非|不是|没有/u.test(text)
    ) {
      const less = /shortage|excess demand|短缺|供不应求/u.test(text);
      const more = /surplus|excess supply|过剩|供过于求/u.test(text);
      if (less !== more) {
        const claimed =
          named.get("gap") ??
          /([+-]?\d+(?:\.\d+)?(?:\/\d+)?)\s*[- ]?\s*(?:units?|个单位)?\s*(?:shortage|surplus|短缺|过剩)/u.exec(
            text,
          )?.[1];
        const size = Math.max(0, less ? difference : -difference);
        if (claimed) return agrees(claimed, size, context);
        if (
          /^(?:a |there is a )?(?:shortage|surplus|短缺|过剩)[ 。，]*$/u.test(
            text,
          )
        )
          return size > 0;
      }
    }
    const name =
      named.get(target) ?? (target === "qt" ? named.get("q") : undefined);
    if (name) return agrees(name, value, context);
    const scalarText = text
      .trim()
      .replace(/^([+-]?\d+\/\d+)\s*≈\s*[+-]?\d+(?:\.\d+)?$/u, "$1")
      .replace(
        /^(?:(?:the )?(?:answer|result) is |approximately |about |约为?|≈|答案为)\s*/u,
        "",
      )
      .replace(
        /\s*(?:credits?(?: per unit)?|units?|dollars?|元|个单位)\s*$/u,
        "",
      )
      .trim();
    return agrees(scalarText, value, context);
  }
  const verified = match(p.answer);
  if (verified === false) return false;
  let confirmed =
    verified === true &&
    Boolean(original || measures) &&
    !(gap && (equilibrium || keys.size > 0));
  if (options.length) {
    const results = options.map(match);
    const count = results.filter(Boolean).length;
    confirmed &&= count === 1 && results.every((v) => v !== undefined);
    if (count > 1 || (!count && results.every((v) => v === false)))
      return false;
    if (verified === true && count !== 1) return false;
  }
  const derived = coords(report(worked)),
    answer = coords(report(p.answer));
  if (
    !gap &&
    derived.length === 1 &&
    answer.length === 1 &&
    !/trial|reject|wrong|instead|错误|尝试/iu.test(worked)
  ) {
    if (
      answer[0].some(
        (n, i) =>
          !agrees(n, scalar(derived[0][i])!, focus + " " + report(p.answer)) &&
          !agrees(derived[0][i], scalar(n)!, focus + " " + report(worked)),
      )
    )
      return false;
  }
  if (gap && value !== undefined) {
    for (const step of p.steps) {
      const text = report(step.text);
      const stated = claims(text).get("gap");
      if (stated && agrees(stated, value, text + " " + focus) === false)
        return false;
    }
  }
  if (measures || typeof measure === "object") {
    for (const step of p.steps) {
      const text = quantityText(step.text);
      if (
        /\b(?:trial|reject|wrong|instead|incorrect|not|initially|before|alternative|if)\b|原先|错误|假如|不是|尝试/u.test(
          text,
        )
      )
        continue;
      if (typeof measure === "object" && measure.kind === "price") {
        // Worked steps can contain the posted price and quantities at both
        // prices. Only a labelled clearing price makes an equilibrium claim.
        for (const m of text.matchAll(
          /\b(?:(?:equilibrium|(?:market[ -])?clearing) price\b|p(?:\^\(?\*\)?|\*))|(?:出清|均衡)价格/gu,
        )) {
          const stated = claims(text.slice(m.index)).get("p");
          if (
            stated &&
            agrees(stated, measure.value, text + " " + focus) === false
          )
            return false;
        }
        continue;
      }
      if (!measures) continue;
      if (typeof measure === "object") {
        for (const m of text.matchAll(
          /\b(shortage|surplus|excess demand|excess supply) (?:is |of |equals |[=:] *)?(\d+(?:\.\d+)?)\s*\\?% of (?:the )?(?:demand|supply|qd|qs)\b/gu,
        )) {
          const less = m[1] === "shortage" || m[1] === "excess demand";
          const stated = gapMeasure(m[0], less, !less, measures);
          if (
            typeof stated === "object" &&
            matchesMeasure(stated, m[2], text + " " + focus) === false
          )
            return false;
        }
      }
      for (const [key, v] of readings(text)) {
        if (hypothetical && key !== "qt") continue;
        if (agrees(v, measures[key], text + " " + focus) === false)
          return false;
      }
    }
  }
  if (known && original && equilibrium && !gap && !controlledPrice(input)) {
    // Each named result must satisfy both curves. Keep the two languages
    // separate so a later contradictory price cannot hide behind the first.
    for (const text of [p.answer, ...p.steps.map((s) => s.text)]) {
      if (
        /\b(?:trial|reject|wrong|instead|incorrect|initially|before|alternative|if)\b|原先|错误|假如|不是|尝试/iu.test(
          text,
        )
      )
        continue;
      for (const line of report(text).split(/[\n;；]/u)) {
        const values = claims(line);
        for (const [key, want] of [
          ["q", original[0]],
          ["p", original[1]],
        ] as const) {
          const stated = values.get(key);
          if (stated && agrees(stated, want, line + " " + focus) === false)
            return false;
        }
      }
    }
  }
  if (confirmed) onVerified?.();
  return true;
}
