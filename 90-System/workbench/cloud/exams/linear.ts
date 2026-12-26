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
// market questions. The original problem takes priority over worked statements.
function meeting(a: Pair, b: Pair): Pair | undefined {
  if (close(a[0], b[0])) return;
  const x = (b[1] - a[1]) / (a[0] - b[0]);
  const y = a[0] * x + a[1];
  if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
}
function controlledPrice(text: string) {
  const m =
    /(?:\b(?:price )?(?:ceiling|cap|maximum price|floor|minimum price)\b|价格上限|价格下限|限价)\s*(?:(?:is|of|at|set|equal to|为|是|定为)\s*)*(?:p(?:_?\(?c\)?)?\s*)?[:=]?\s*[£€¥]?\s*(\d+(?:\.\d+)?(?:\/\d+)?)(?!\d)/u.exec(
      plain(text),
    );
  return m ? scalar(m[1]) : undefined;
}
function report(text: string) {
  return plain(text.replace(/\\[td]?frac\s*\{(-?\d+)\}\s*\{(\d+)\}/gu, "$1/$2"))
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
function agrees(raw: string, expected: number, context: string) {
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

export function checkRelations(stem: string, p: AnswerPart, options: string[]) {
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
  if (!equilibrium && !crosses && !shortage && !surplus) return true;
  const lines = market(input, "p");
  const d = lines.get("d"),
    s = lines.get("s");
  const known = d?.length === 1 && s?.length === 1;
  // In a narrative problem the worked equality can be the only explicit
  // statement of both models. Never infer them from a collection of trials.
  const expected = known
    ? meeting(d[0], s[0])
    : crosses
      ? (intersection(input) ?? intersection(worked, true))
      : undefined;
  const gap = shortage || surplus;
  let value: number | undefined, target: string | undefined;
  let difference: number | undefined;
  if (gap) {
    const limit =
      controlledPrice(input) ??
      scalar(
        /(?:\bat (?:a )?(?:market )?price (?:of |= *)?|\bat p\s*=|价格为)\s*[£€¥]?\s*(\d+(?:\.\d+)?)/u.exec(
          plain(input),
        )?.[1] ?? "",
      );
    if (known && limit !== undefined && expected) {
      const wanted = (limit - d[0][1]) / d[0][0],
        offered = (limit - s[0][1]) / s[0][0];
      if (wanted >= 0 && offered >= 0) difference = wanted - offered;
    } else {
      const fixed = plain(input)
        .replace(/q_?\(?([ds])\)?/gu, "q$1")
        .replace(/quantity demanded (?:is|=)|需求量(?:为|是)/gu, "qd=")
        .replace(/quantity supplied (?:is|=)|供[给应]量(?:为|是)/gu, "qs=");
      const a = /\bqd\s*=\s*(\d+(?:\.\d+)?)(?![\d.]*\d|\s*[+\-*/p])/u.exec(
        fixed,
      );
      const b = /\bqs\s*=\s*(\d+(?:\.\d+)?)(?![\d.]*\d|\s*[+\-*/p])/u.exec(
        fixed,
      );
      if (a && b) difference = Number(a[1]) - Number(b[1]);
    }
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
  } else if (expected) {
    const first = known
      ? /quantity|volume|数量|均衡量|\bq\b/u.test(focus)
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
    const name = named.get(target);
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
  if (options.length) {
    const results = options.map(match);
    const count = results.filter(Boolean).length;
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
  return true;
}
