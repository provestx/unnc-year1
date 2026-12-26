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
    !choices.some((c) => c?.x && c.y) &&
    !/\b(?:line|linear(?:ly)?|formula|function|equation|model|relationship)\b|直线|线性|方程|解析式|函数|关系式/iu.test(
      text,
    )
  )
    return true;
  const chosen = choices[correct - 1];
  if (!slope && !choices.some((c) => c?.x)) return true;
  const given = points(text, chosen?.y, chosen?.x);
  // Some stems describe the measurements only in prose. Even without
  // extracting the givens we can test the selected equation against a
  // single explicit model derived in the marking steps. Do not infer a
  // model from a distractor discussion or multiple competing equations.
  const derived: Pair[] = [];
  for (const step of steps) {
    if (
      /\b(?:wrong|incorrect|reject|eliminate|not|distractor)\b|排除|错误|不符|不成立|不正确/iu.test(
        step.text,
      )
    )
      continue;
    for (const part of splitStudyMath(step.text)) {
      const expr = plain(part.expression ?? part.raw)
        .trim()
        .replace(/[.。]$/u, "");
      const m = /^(?:slope|gradient|斜率|m)\s*=\s*(.+)$/u.exec(expr);
      if (given && m) {
        const n = scalar(m[1].split("=").pop()!);
        if (n !== undefined && !close(n, given[0])) return false;
      }
      const line =
        model(expr) ??
        model(
          expr.match(
            /(?:^|[^a-z])([a-z](?:\([a-z]\))?\s*=\s*[-+\d.*/()a-z ]+?)(?=[.,;，。；]|$)/u,
          )?.[1] ?? "",
        );
      if (line?.x && line.y && line.y === chosen?.y && line.x === chosen.x) {
        if (given && !same(line.line, given)) return false;
        if (!derived.some((d) => same(d, line.line))) derived.push(line.line);
      }
    }
  }
  const expected = given ?? (derived.length === 1 ? derived[0] : undefined);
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
  return (
    matches[correct - 1] !== false &&
    !matches.some((match, i) => match && i !== correct - 1)
  );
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

function market(nearbyText: string, y: "p" | "q") {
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
// market questions. Only the original problem determines the expected value.
function meeting(a: Pair, b: Pair): Pair | undefined {
  if (close(a[0], b[0])) return;
  const x = (b[1] - a[1]) / (a[0] - b[0]);
  const y = a[0] * x + a[1];
  if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
}
function cap(text: string) {
  const m =
    /(?:\b(?:price )?(?:ceiling|cap|maximum price)\b|价格上限|限价)\s*(?:(?:is|of|at|set|equal to|为|是|定为)\s*)*(?:p(?:_?\(?c\)?)?\s*)?[:=]?\s*(\d+(?:\.\d+)?(?:\/\d+)?)(?!\d)/u.exec(
      plain(text),
    );
  return m ? scalar(m[1]) : undefined;
}
function coords(text: string) {
  const input = plain(
    text.replace(/\\[td]?frac\{(-?\d+)\}\{(\d+)\}/gu, "$1/$2"),
  );
  const all: Pair[] = [];
  for (const m of input.matchAll(
    /\(\s*([+-]?[\d.]+(?:\/\d+)?)\s*,\s*([+-]?[\d.]+(?:\/\d+)?)\s*\)/gu,
  )) {
    const x = scalar(m[1]),
      y = scalar(m[2]);
    if (x !== undefined && y !== undefined) all.push([x, y]);
  }
  return all;
}
function intersection(text: string) {
  const lines: Pair[] = [];
  for (const fragment of splitStudyMath(text)) {
    for (const s of plain(fragment.expression ?? fragment.raw).split(
      /\s+and\s+|[,;:，。；：\n]|\.(?=\s|$)/gu,
    )) {
      const parts = s.trim().split("=");
      if (parts.length !== 2) continue;
      for (const side of parts) {
        if (!/\d/u.test(side)) continue;
        const line = model(side.trim());
        if (line?.x && !lines.some((p) => same(line.line, p)))
          lines.push(line.line);
      }
    }
  }
  return lines.length === 2 ? meeting(lines[0], lines[1]) : undefined;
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
export function checkRelations(stem: string, p: AnswerPart, options: string[]) {
  if (
    /\b(?:except|false|not|shift|tax|revision|revised|changed)\b|不是|调整后|修订后|变化后/iu.test(
      p.ask,
    )
  )
    return true;
  const input = stem + "\n" + p.ask;
  const worked = p.steps.map((s) => s.text).join("\n");
  const focus = plain(p.ask);
  const equilibrium = /equilibrium|market.clear|clearing|均衡|出清/u.test(
    focus,
  );
  const crosses =
    /intersection|intersect|break.even|cost the same|交点|相交/u.test(focus);
  const shortage = /shortage|excess demand|短缺|供不应求/u.test(focus);
  if (!equilibrium && !crosses && !shortage) return true;
  const lines = market(input, "p");
  const d = lines.get("d"),
    s = lines.get("s");
  const known = d?.length === 1 && s?.length === 1;
  const expected = known
    ? meeting(d[0], s[0])
    : crosses
      ? intersection(input)
      : undefined;
  const pairs = coords(p.answer),
    derived = coords(worked);
  if (equilibrium || crosses) {
    const pq =
      equilibrium && /\(\s*p\s*,\s*q\s*\)/u.test(plain(p.ask + " " + p.answer));
    const accepts = (pair: Pair) =>
      !expected || same(pq ? [pair[1], pair[0]] : pair, expected);
    if (pairs.length === 1 && !accepts(pairs[0])) return false;
    if (
      derived.length === 1 &&
      pairs.length === 1 &&
      !same(derived[0], pairs[0]) &&
      !shortage &&
      !/trial|reject|wrong|instead|错误|尝试/iu.test(worked)
    )
      return false;
    if (options.length && expected && pairs.length === 1) {
      if (options.filter((o) => coords(o).some(accepts)).length !== 1)
        return false;
    }
    if (expected && known) {
      for (const match of plain(p.answer).matchAll(
        /\b([qp])(?:\^\(?\*\)?|\*)?\s*=\s*([+-]?[\d.]+(?:\/\d+)?)(?![\d+*/-])/gu,
      )) {
        const value = scalar(match[2].replace(/\.$/u, ""));
        if (
          value !== undefined &&
          !close(value, expected[match[1] === "q" ? 0 : 1]) &&
          !shortage
        )
          return false;
      }
    }
  }
  let value: number | undefined;
  if (shortage) {
    const limit = cap(input);
    if (known && limit !== undefined && expected) {
      const wanted = (limit - d[0][1]) / d[0][0],
        offered = (limit - s[0][1]) / s[0][0];
      if (wanted >= 0 && offered >= 0) value = Math.max(0, wanted - offered);
    } else {
      const fixed = plain(input).replace(/q_?\(?([ds])\)?/gu, "q$1");
      const a = /\bqd\s*=\s*(\d+)(?![\d.]*\d|\s*[+\-*/p])/u.exec(fixed);
      const b = /\bqs\s*=\s*(\d+)(?![\d.]*\d|\s*[+\-*/p])/u.exec(fixed);
      if (a && b) value = Math.max(0, Number(a[1]) - Number(b[1]));
    }
    if (
      value !== undefined &&
      equilibrium &&
      !/shortage|excess demand|短缺|供不应求/iu.test(p.answer + " " + worked)
    )
      return false;
  } else if (expected && equilibrium) {
    const quantity = /quantity|volume|数量|均衡量/u.test(focus);
    const price = /price|价格|均衡价/u.test(focus);
    if (price !== quantity) value = expected[price ? 1 : 0];
  }
  if (value === undefined) return true;
  const number = answerNumber(p.answer);
  if (number !== undefined && !close(number, value)) return false;
  if (
    options.length &&
    number !== undefined &&
    options.filter((o) => {
      const v = answerNumber(o);
      return v !== undefined && close(v, value!);
    }).length !== 1
  )
    return false;
  if (shortage) {
    for (const m of plain(p.answer + "\n" + worked).matchAll(
      /(?:shortage|excess demand|短缺)(?:\s+(?:is|of)|为|是)?\s*[:=]?\s*(\d+(?:\.\d+)?(?:\/\d+)?)(?![\d+*/-])/gu,
    )) {
      const stated = scalar(m[1]);
      if (stated !== undefined && !close(value, stated)) return false;
    }
  }
  return true;
}
