import { splitStudyMath } from "../../lib/study-math";

// A deliberately small numeric grammar, never JavaScript. Unknown symbols,
// units and out-of-budget expressions leave the operand unverified.
// (n + im*i) / d. The imaginary unit is enabled only in complex problems.
type Ratio = { n: bigint; d: bigint; im: bigint };
type Binding = { symbol: string; value: Ratio; derivative?: boolean };
type Value = Ratio & { places?: number; percent: boolean };
const zero = BigInt(0),
  one = BigInt(1),
  ten = BigInt(10);
const limit = ten ** BigInt(100);
const unknown = (): never => {
  throw new Error("Unsupported calculation");
};
function ratio(n: bigint, d = one, im = zero): Ratio {
  if (
    !d ||
    n > limit ||
    n < -limit ||
    im > limit ||
    im < -limit ||
    d > limit ||
    d < -limit
  )
    return unknown();
  return d < zero ? { n: -n, d: -d, im: -im } : { n, d, im };
}

function multiply(a: Ratio, b: Ratio): Ratio {
  return ratio(a.n * b.n - a.im * b.im, a.d * b.d, a.im * b.n + a.n * b.im);
}
function divide(a: Ratio, b: Ratio): Ratio {
  if (!b.im) return ratio(a.n * b.d, a.d * b.n, a.im * b.d);
  return multiply(a, ratio(b.n * b.d, b.n * b.n + b.im * b.im, -b.im * b.d));
}
function numeric(
  input: string,
  binding?: Binding,
  complex = false,
): Value | undefined {
  if (!input || input.length > 512) return;
  const source = input.trim();
  const tokens = source.match(/\d+(?:\.\d+)?|\.\d+|\\[a-zA-Z]+|[^\s]/gu) ?? [];
  if (!tokens.length || tokens.length > 128) return;
  let cursor = 0,
    uses = 0;
  // In real derivative mode the second numerator carries the tangent
  // (dual numbers, ε² = 0). Never mix this with complex arithmetic.
  const derivative = binding?.derivative;
  if (derivative && complex) return;
  const times = (a: Ratio, b: Ratio) =>
    derivative
      ? ratio(a.n * b.n, a.d * b.d, a.im * b.n + a.n * b.im)
      : multiply(a, b);
  function constant(read: () => Ratio) {
    const before = uses;
    const value = read();
    if (derivative && uses !== before) return unknown();
    return value;
  }
  function take(t: string) {
    if (tokens[cursor] !== t) return false;
    cursor++;
    return true;
  }
  function atom(): Ratio {
    const t = tokens[cursor++];
    if (binding && t === binding.symbol) {
      uses++;
      const v = binding.value;
      return derivative ? ratio(v.n, v.d, v.d) : v;
    }
    if (t === "i" && complex) return ratio(zero, one, one);
    if (t === "(" || t === "{") {
      const value = sum();
      if (!take(t === "(" ? ")" : "}")) return unknown();
      return value;
    }
    if (t === "\\frac") {
      const a = atom(),
        b = constant(atom);
      return divide(a, b);
    }
    if (!t || !/^[\d.]/u.test(t) || t === "." || t.length > 40)
      return unknown();
    const [whole, decimals = ""] = t.split(".");
    return ratio(BigInt(whole + decimals), ten ** BigInt(decimals.length));
  }
  function factor(): Ratio {
    const negative = take("-");
    if (!negative) take("+");
    let v = atom();
    if (take("^")) {
      const e = constant(atom);
      if (
        e.im ||
        e.d !== one ||
        e.n < (derivative ? zero : -ten) ||
        e.n > ten ||
        (!v.n && (derivative || !v.im) && !e.n)
      )
        return unknown();
      const base = e.n < zero ? divide(ratio(one), v) : v;
      v = ratio(one);
      for (let k = 0; k < Math.abs(Number(e.n)); k++) v = times(v, base);
    }
    if (take("%")) v = ratio(v.n, v.d * BigInt(100), v.im);
    return negative ? ratio(-v.n, v.d, -v.im) : v;
  }
  function product(): Ratio {
    let v = factor();
    let divided = false;
    while (
      tokens[cursor] === "*" ||
      tokens[cursor] === "/" ||
      tokens[cursor] === "(" ||
      (binding && tokens[cursor] === binding.symbol) ||
      (complex && tokens[cursor] === "i")
    ) {
      if (divided && !["*", "/"].includes(tokens[cursor])) return unknown();
      const division = take("/");
      divided ||= division;
      if (!division) take("*");
      const b = division ? constant(factor) : factor();
      v = division ? divide(v, b) : times(v, b);
    }
    return v;
  }
  function sum(): Ratio {
    let a = product();
    while (tokens[cursor] === "+" || tokens[cursor] === "-") {
      const minus = take("-");
      if (!minus) take("+");
      const b = product();
      a = ratio(
        a.n * b.d + (minus ? -b.n : b.n) * a.d,
        a.d * b.d,
        a.im * b.d + (minus ? -b.im : b.im) * a.d,
      );
    }
    return a;
  }
  try {
    const result = sum();
    if (cursor !== tokens.length) return;
    if (derivative) return { ...ratio(result.im, result.d), percent: false };
    const literal = /^[+-]?(?:\d+|\d*\.(\d+))\s*(%?)$/u.exec(
      source.replace(/^\{(.*)\}$/u, "$1").trim(),
    );
    return {
      ...result,
      places: literal ? (literal[1]?.length ?? 0) : undefined,
      percent: literal?.[2] === "%",
    };
  } catch {
    return;
  }
}

function consistent(a: Value, b: Value, approximate: boolean) {
  if (a.im * b.d !== b.im * a.d) return false;
  const diff = a.n * b.d - b.n * a.d;
  if (!diff) return true;
  // A decimal result may be rounded even if the author used "=". An
  // integer needs an explicit approximation sign to allow such rounding.
  const shown = b.places !== undefined ? b : a;
  if (approximate && shown.places === undefined) return true;
  if (
    shown.places === undefined ||
    (!approximate &&
      (!shown.places || (a.places !== undefined && b.places !== undefined)))
  )
    return false;
  const scale = ten ** BigInt(shown.places + (shown.percent ? 2 : 0));
  return (diff < zero ? -diff : diff) * BigInt(2) * scale <= a.d * b.d;
}

function arithmetic(fragment: string) {
  return fragment
    .replace(/(?:[′’]|\^\{\\prime\}|\^?\\prime\b)/gu, "'")
    .replace(/²/gu, "^2")
    .replace(/\\(?:left|right|boxed)\b|\\[,;! ]|&/gu, " ")
    .replace(/\\(?:dfrac|tfrac)(?![a-zA-Z])/gu, "\\frac")
    .replace(/\\frac\s*(\d)(\d)(?!\d)/gu, "\\frac{$1}{$2}")
    .replace(/\\(?:times|cdot)(?![a-zA-Z])|[×·]/gu, "*")
    .replace(/\\div(?![a-zA-Z])|÷/gu, "/")
    .replace(/[−－]/gu, "-")
    .replace(/\\(?:approx|simeq)(?![a-zA-Z])/gu, "≈")
    .replace(/\\%/gu, "%")
    .replace(/(\d),(?=\d)/gu, "$1_");
}

function unwrap(text: string) {
  return splitStudyMath(text)
    .map((p) => p.expression ?? p.raw)
    .join(" ")
    .trim();
}

// Exact value key for closed arithmetic options only. Keep units and
// symbolic options on the caller's existing comparison path.
export function scalarKey(text: string): string | undefined {
  if (text.length > 600 || text.includes("&")) return;
  const value = numeric(arithmetic(unwrap(text)));
  if (!value) return;
  let a = value.n < zero ? -value.n : value.n,
    b = value.d;
  while (b) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return String(value.n / a) + "/" + String(value.d / a);
}

type Assignment = {
  name: string;
  value: Value;
  approximate: boolean;
  unit?: string;
};

// Only peel an unambiguous terminal unit. Never compare quantities in
// different units as though their displayed magnitudes were interchangeable.
function quantity(raw: string) {
  const label = raw
    .trim()
    .replace(/\s*[(（]([^()（）]{1,50})[)）]$/u, (raw, note: string) =>
      placesIn(note) === undefined ? raw : "",
    )
    .replace(/\\(?:mathrm|text)\{\s*([^{}]+?)\s*\}$/u, " $1");
  const suffix =
    /(?:\s+|(?<=\d)(?=kg|km|cm|mm|units?|元|米|千克))((?:km|kg|cm|mm|m|g|L|s|h|min|metres?|meters?|kilograms?|litres?|seconds?|minutes?|hours?|units?|credits?|dollars?|元|米|千克)(?:(?:\/|\s+per\s+)(?:h|s|min|day|week|unit))?)$/u.exec(
      label,
    );
  return {
    text: suffix ? label.slice(0, suffix.index).trim() : label,
    unit: suffix?.[1],
  };
}
function sameQuantity(a: Assignment, b: Assignment) {
  if (!a.unit || !b.unit || a.unit === b.unit)
    return exactSame(a.value, b.value);
  // Convert only compatible dimensions, using integer factors throughout.
  for (const units of [
    { kg: 1000, g: 1 },
    { km: 1000000, m: 1000, cm: 10, mm: 1 },
    { h: 3600, min: 60, s: 1 },
  ] as Record<string, number>[]) {
    const x = units[a.unit],
      y = units[b.unit];
    if (x && y)
      return exactSame(
        { ...a.value, d: a.value.d * BigInt(y) },
        { ...b.value, d: b.value.d * BigInt(x) },
      );
  }
  return false;
}
function placesIn(task: string) {
  const found =
    /\b(\d{1,2}|zero|one|two|three|four|five|six)\s*(?:decimal\s+places?|d\.?\s*p\.?)\b|(?:保留|精确到小数点后)\s*([0-9零一二两三四五六])\s*位(?:小数)?/iu.exec(
      task,
    );
  if (!found) return;
  const amount = (found[1] ?? found[2]).toLowerCase();
  if (/^\d+$/u.test(amount)) return Number(amount);
  return found[2]
    ? "零一二三四五六".indexOf(amount.replace("两", "二"))
    : ["zero", "one", "two", "three", "four", "five", "six"].indexOf(amount);
}
// Identify what an equality asserts. A substituted identity such as
// 2(5)=10 has no named subject and cannot be evidence that x is 10.
function subject(label: string) {
  const s = label
    .replace(/\s/gu, "")
    .replace(/\\(?:operatorname|mathrm)\{(Re|Im)\}|\\(Re|Im)/gu, "$1$2")
    .replace(/\^\{2\}$/u, "^2");
  if (
    /^(?:[a-z](?:[+\-][a-z])?|\|[a-z]\|(?:\^2)?|(?:Re|Im)\([a-z]\))$/iu.test(s)
  )
    return s;
  const call = /^([a-z]'?)\((.{1,80})\)$/iu.exec(s);
  if (call) {
    const key = scalarKey(call[2]);
    if (key) return call[1] + "(" + key + ")";
  }
  return "";
}

function inspect(
  text: string,
  assignments?: Assignment[],
  complex = false,
): boolean {
  if (!/[=≈]|\\(?:approx|simeq)/u.test(text)) return true;
  const fragments: string[] = [];
  let prose = "";
  for (const p of splitStudyMath(text)) {
    if (p.expression && /[=≈]|\\(?:approx|simeq)/u.test(p.expression)) {
      fragments.push(p.expression);
      prose += ";";
    } else prose += p.expression ?? p.raw;
  }
  fragments.push(prose);
  for (const fragment of fragments) {
    const plain = arithmetic(fragment);
    for (const clause of plain.split(
      /[;；，。,:：\n]|\\\\|\\(?:quad|qquad|implies|Rightarrow)\b|\.(?=\s|$)/gu,
    )) {
      const chain = clause.split(/([=≈])/u);
      if (chain.length < 3) continue;
      chain[0] = chain[0].replace(
        /^.*(?:\b(?:is|was|gives|equals|therefore|thus|hence|so)\s+|(?:斜率|结果|均值|总计|答案|差值)(?:为|是))\s*/iu,
        "",
      );
      const last = chain.length - 1;
      const tail = quantity(chain[last]);
      chain[last] = tail.text;
      const name = subject(chain[0]);
      let left = numeric(chain[0], undefined, complex);
      let assigned = false;
      for (let i = 2; i < chain.length; i += 2) {
        const right = numeric(chain[i], undefined, complex);
        if (left && right && !consistent(left, right, chain[i - 1] === "≈"))
          return false;
        if (assignments && !assigned && right && name) {
          assigned = true;
          assignments.push({
            name,
            value: right,
            approximate: chain[1] === "≈",
            unit: tail.unit,
          });
        }
        left = right;
      }
    }
  }
  return true;
}

// Call on positive assertions only, never distractors, rejected examples or
// quoted references. True means no contradiction was proved.
export function checkCalculations(text: string): boolean {
  return inspect(text);
}

// Require one complete statement. Never fish a number out of a sentence
// about an intermediate quantity, a list of roots, or an option label.
function conclusion(text: string, complex: boolean) {
  const sentence = arithmetic(unwrap(text))
    .replace(/[.。]$/u, "")
    .trim();
  const prefix =
    /^(?:(?:the\s+)?(?:final\s+)?(?:answer|result|solution)(?:\s+is\b|\s*[:=：])|(?:答案|结果)(?:是|为|[:：])|(?:therefore|thus|hence|finally|so)\b[,\s]*|(?:所以|因此|故)[，,]?)\s*/iu;
  const { text: plain, unit } = quantity(
    sentence
      .replace(prefix, "")
      .replace(/^(?:(?:the )?value of\s+)?([a-z])\s+(?:is|equals)\s+/iu, "$1="),
  );
  const approx = /^(?:≈|approximately\b|about\b|约为?)\s*/iu;
  const chain = plain.replace(approx, "").split(/([=≈])/u);
  const name = chain.length > 1 ? subject(chain[0]) : "";
  const values = chain
    .slice(name ? 2 : 0)
    .filter((_, i) => i % 2 === 0)
    .map((part) => numeric(part, undefined, complex));
  const value = values[0];
  if (!value || values.some((v) => !v)) return;
  return {
    name,
    value,
    unit,
    approximate: approx.test(plain) || chain.includes("≈"),
  };
}

function matches(source: Assignment, answer: Assignment) {
  const a = source.value.places,
    b = answer.value.places;
  // A scalar answer printed with fewer decimal places may be rounded.
  const rounded = a !== undefined && b !== undefined && b > 0 && b < a;
  return (
    consistent(source.value, answer.value, answer.approximate || rounded) ||
    (source.approximate && consistent(answer.value, source.value, true))
  );
}

type Equation = { left: string; right: string; unit?: string };

// Use only complete stated equations. Ignore unsupported surrounding prose,
// mixed units, multiple regimes and questions without a unique referent.
function equations(text: string): Equation[] {
  const found: Equation[] = [];
  const collect = (part: string) => {
    for (const piece of arithmetic(part).split(
      /[;；，。,:：?!？\n]|\\(?:quad|qquad)\b|\.(?=\s|$)/gu,
    )) {
      const sides = piece
        .trim()
        .replace(
          /^(?:find|give|determine|which is|what is)\s+(?:the )?(?:larger|greater|smaller|lesser|positive|negative)\s+(?:real )?(?:root|solution) of\s+/iu,
          "",
        )
        .replace(
          /^(?:solve|find)\s+(?:for\s+)?[a-z]\s+(?:in|from|if|given|when)\s+(?:the equation\s+)?/iu,
          "",
        )
        .replace(
          /^(?:(?:solve|given|consider|let|if|equation|the equation|solve the equation)\s+|已知|解方程|求解)\s*/iu,
          "",
        )
        .replace(
          /\s+(?:(?:rounded\s+)?to\s+(?:\d+|one|two|three|four|five|six)\s*(?:decimal\s+places?|d\.?p\.?))$/iu,
          "",
        )
        .replace(/\s+for\s+[a-z]$/iu, "")
        .split("=");
      if (
        sides.length === 2 &&
        !/[<>]/u.test(sides[0]) &&
        sides.every((s) => s.trim() && s.length <= 512)
      ) {
        const { text: right, unit } = quantity(sides[1]);
        found.push({ left: sides[0].trim(), right, unit });
      }
    }
  };
  let rest = "";
  for (const part of splitStudyMath(text)) {
    if (part.expression?.includes("=")) {
      collect(part.expression);
      rest += ";";
    } else rest += part.expression ?? part.raw;
  }
  collect(rest);
  return found;
}

function requested(task: string, given: Equation[]) {
  const derivative =
    /(?:^|\b(?:find|evaluate|compute|calculate|determine|what is|value of)\s+|求出?|计算)\s*([a-z]\s*'\s*\([^()]{1,80}\))\s*(?:[.?。？]|$|保留|\b(?:to|given|if|for)\b)/iu.exec(
      task,
    );
  if (derivative) return subject(derivative[1]);
  const component =
    /\b(real|imaginary)\s+(?:part|component)(?:\s+of\s+([a-z])\b)?/iu.exec(
      task,
    );
  if (component) {
    const z =
      component[2] ?? (given.length === 1 ? subject(given[0].left) : "");
    if (z)
      return (
        (component[1].toLowerCase() === "real" ? "Re" : "Im") + "(" + z + ")"
      );
  }
  const solveFor = /\bfor\s+([a-z])\s*[.?？]?\s*$/iu.exec(task);
  if (solveFor && /\bsolve\b/iu.test(task)) return solveFor[1];
  const label =
    /(?:\b(?:find|compute|determine|solve for|calculate|evaluate|what is|value of|equals|give|obtain)\s+(?:(?:the )?(?:exact )?value of\s+)?|(?:求出?|计算|请将)\s*)(\|\s*[a-z]\s*\|(?:\s*\^(?:2|\{2\}))?|(?:\\(?:operatorname\{(?:Re|Im)\}|Re|Im)|[a-z])\s*\([^()]{1,80}\)|[a-z](?:\s*[+-]\s*[a-z])?)(?=\s*(?:[.。?？!！,，=]|$|的|保留|\b(?:when|given|if|for|exactly|to|is|using|in)\b))/iu.exec(
      task,
    );
  return label ? subject(label[1]) : "";
}
function variableOf({ left, right }: Equation, complex: boolean) {
  const variables = new Set(
    (left + right).replace(/\\frac/gu, "").match(/[a-z]/giu) ?? [],
  );
  if (complex) variables.delete("i");
  if (variables.size === 1) return [...variables][0];
}

// Bare single-variable equations support a substitution check. A function
// definition, multi-output relation or a named quantity is not such a task.
function targetOnly(eq: Equation, complex: boolean) {
  const s = variableOf(eq, complex);
  return (
    s &&
    eq.left !== s &&
    eq.right !== s &&
    (numeric(eq.left) !== undefined || numeric(eq.right) !== undefined)
  );
}

function exactSame(a: Ratio, b: Ratio) {
  return a.n * b.d === b.n * a.d && a.im * b.d === b.im * a.d;
}

// Verify the displayed answer itself, independently of any worked value.
// A rounded scalar denotes a half-unit interval in the reported precision.
// Bracket a root by evaluating both ends using the same bounded grammar.
function solution(
  eq: Equation,
  symbol: string,
  result: Assignment,
  complex: boolean,
  exact: boolean,
  places?: number,
) {
  if (eq.unit && result.unit && eq.unit !== result.unit) return;
  const residual = (value: Ratio) => {
    const binding = { symbol, value };
    const a = numeric(eq.left, binding, complex),
      b = numeric(eq.right, binding, complex);
    if (!a || !b) return;
    if (a.im * b.d !== b.im * a.d) return false;
    return a.n * b.d - b.n * a.d;
  };
  const v = result.value;
  const r = residual(v);
  if (r === undefined || r === false) return r;
  if (!r) return true;
  if (
    exact ||
    v.im ||
    v.places === undefined ||
    (!v.places && !result.approximate && places !== 0)
  )
    return false;
  const scale =
    BigInt(2) *
    ten ** BigInt(Math.max(v.places, places ?? 0) + (v.percent ? 2 : 0));
  const edge = (sign: bigint) =>
    residual({ n: v.n * scale + sign * v.d, d: v.d * scale, im: zero });
  const l = edge(-one),
    h = edge(one);
  if (typeof l !== "bigint" || typeof h !== "bigint") return;
  const crosses = (v: bigint) => !v || v < zero !== r < zero;
  return crosses(l) || crosses(h);
}

// The symmetry axis separates the two roots without having to solve the
// equation. Restrict this shortcut to a complete quadratic and constant RHS.
function rootAxis(eq: Equation, symbol: string) {
  const expr = numeric(eq.right) ? eq.left : numeric(eq.left) ? eq.right : "";
  const s = expr
    .replace(/\s+/gu, "")
    .split(symbol)
    .join("@")
    .replace(/\^\{2\}/gu, "^2");
  const form =
    /^([+-]?(?:\d+(?:\.\d+)?)?)\*?@\^2(?:([+-](?:\d+(?:\.\d+)?)?)\*?@)?(?:[+-]\d+(?:\.\d+)?)?$/u.exec(
      s,
    );
  if (form) {
    const coeff = (t: string) => (/^[+-]?$/u.test(t) ? t + "1" : t);
    const a = coeff(form[1]),
      b = coeff(form[2] ?? "0");
    return numeric("(-(" + b + "))/(2*(" + a + "))");
  }
  const factors = /^\(@([+-]\d+(?:\.\d+)?)\)\*?\(@([+-]\d+(?:\.\d+)?)\)$/u.exec(
    s,
  );
  if (factors) return numeric("(-(" + factors[1] + ")-(" + factors[2] + "))/2");
}

function rootBounds(text: string, symbol: string) {
  const limits: { op: string; bound: Ratio }[] = [];
  const add = (op: string, t: string) => {
    const bound = numeric(t);
    if (bound) limits.push({ op, bound });
  };
  const input = text
    .replace(/\\(?:left|right|,)/gu, "")
    .replace(/\\infty\b/gu, "∞")
    .replace(/\\in\b/gu, "∈")
    .replace(/\b([a-z])\s*∈/giu, (_, name) => (name === symbol ? "∈" : ""))
    .replace(/\\leq?(?![a-z])|<=/gu, "≤")
    .replace(/\\geq?(?![a-z])|>=/gu, "≥")
    .replace(/[−－]/gu, "-")
    .replace(/，/gu, ",");
  const interval =
    /(?:\b(?:in|on|interval)\b|∈|区间|在)\s*([[(])\s*(-∞|[+-]?\d+(?:\.\d+)?(?:\/\d+)?)\s*,\s*(\+?∞|[+-]?\d+(?:\.\d+)?(?:\/\d+)?)\s*([\])])/iu.exec(
      input,
    );
  if (interval) {
    add(interval[1] === "[" ? "≥" : ">", interval[2]);
    add(interval[4] === "]" ? "≤" : "<", interval[3]);
  }
  for (const m of input.matchAll(
    /\b([a-z])\s*([<>≤≥])\s*([+-]?\d+(?:\.\d+)?(?:\/\d+)?)(?![\da-z]|\.\d|\s*[+*/^-])/giu,
  ))
    if (m[1] === symbol) add(m[2], m[3]);
  const reverse: Record<string, string> = {
    "<": ">",
    ">": "<",
    "≤": "≥",
    "≥": "≤",
  };
  for (const m of input.matchAll(
    /(?:^|[\s,;，。])([+-]?\d+(?:\.\d+)?(?:\/\d+)?)\s*([<>≤≥])\s*([a-z])\b(?!\s*[+*/^-])/giu,
  ))
    if (m[3] === symbol) add(reverse[m[2]], m[1]);
  return (value: Ratio) =>
    limits.every(({ op, bound }) => {
      const delta = value.n * bound.d - bound.n * value.d;
      return op === ">"
        ? delta > zero
        : op === "<"
          ? delta < zero
          : op === "≥"
            ? delta >= zero
            : delta <= zero;
    });
}
// Evaluate a complete requested expression only. A lone number somewhere
// in a prompt is not a target. Arithmetic and function evaluation use the
// same bounded grammar and precision rules as substitution.
function evaluateRequest(task: string, given: Equation[], complex: boolean) {
  const expression = task
    .trim()
    .replace(/[.?!。？]$/u, "")
    .replace(
      /^(?:evaluate|compute|calculate|find|determine|what is|求|计算)\s*(?:the (?:value|result) of\s+)?/iu,
      "",
    )
    .replace(/\s+(?:to|rounded to)\s+\w+\s+(?:decimal places?|d\.?p\.?)$/iu, "")
    .trim();
  if (!expression || !/[-+*/^\\()]|[a-z]/iu.test(expression)) return;
  const result = numeric(expression, undefined, complex);
  if (result) return result;
  if (given.length !== 1) return;
  const { left, right } = given[0];
  const constant = numeric(right, undefined, complex);
  if (!constant || !/^[a-z]$/iu.test(left) || !expression.includes(left))
    return;
  return numeric(expression, { symbol: left, value: constant }, complex);
}

// Only the answer key receives the review indicator. An unparsed numeric
// claim must not be mistaken for an independently established result.
export function quantitativeAnswer(answer: string, options: string[]) {
  const quantitative = (text: string) => {
    if (conclusion(text, false)) return true;
    const plain = unwrap(text);
    return (
      /(?:^|\s)[+−-]?\d+(?:[.,/]\d+)*\s*%?(?:\s|[.。]|$)/u.test(plain) ||
      /(?:[=<≥≤≈>]|\\(?:frac|sqrt))[^。;]{0,60}\d|\d\s*[,，]\s*[+−-]?\d/u.test(
        plain,
      )
    );
  };
  return options.length
    ? options.filter(quantitative).length >= 2
    : quantitative(answer);
}

export function checkWorkedAnswer(
  answer: string,
  steps: { text: string }[],
  ask = "",
  stem = "",
  options: string[] = [],
  onVerified?: () => void,
): boolean {
  // A final answer must not start with a withdrawn quantitative answer
  // and then give a different result in the same unit. Leave discussion
  // of candidate values in the working and review untouched.
  const correction =
    /^\s*([+-]?\d+(?:\.\d+)?)\s+(?:whole\s+)?([a-z]+)\b[^?]*\?\s*no\s*[:,][^?]*\banswer is\s+([+-]?\d+(?:\.\d+)?)\s+(?:whole\s+)?\2\b/iu.exec(
      answer,
    );
  if (correction && Number(correction[1]) !== Number(correction[3]))
    return false;
  const prompt = arithmetic(unwrap(ask));
  // Some models place the actual request in the stem and leave only a
  // selection instruction in the part. Resolve this before finding a goal.
  const generic =
    options.length &&
    /^(?:(?:choose|pick|select)\s+(?:(?:the|one|a|an|correct|best|single)\s+)*(?:answer|option|value)?|which (?:of (?:the )?(?:following|these) )?is correct|请选择(?:正确)?(?:选项|答案))[.?!。？]?$/iu.test(
      prompt,
    );
  const task = generic ? arithmetic(unwrap(stem)) : prompt;
  const scope = unwrap(ask) + "\n" + unwrap(stem);
  const bigger =
    /\b(?:larger|greater|largest|greatest|higher|bigger)\s+(?:of (?:the )?(?:two )?)?(?:real )?(?:roots?|solutions?)\b|(?:较大|最大)的?(?:实根|根|解)/iu.test(
      scope,
    );
  const smaller =
    /\b(?:smaller|lesser|smallest|least|lower)\s+(?:of (?:the )?(?:two )?)?(?:real )?(?:roots?|solutions?)\b|(?:较小|最小)的?(?:实根|根|解)/iu.test(
      scope,
    );
  const ordered = bigger !== smaller;
  const complex =
    /\b(?:complex|imaginary|conjugate)\b|复数|虚部|虚数|(?:\d|\))\s*i\b/u.test(
      [task, stem, answer].join(" "),
    );
  const final: Assignment[] = [],
    working: Assignment[] = [];
  if (
    !inspect(answer, final, complex) ||
    !steps.every((s) => inspect(s.text, working, complex))
  )
    return false;
  // Arithmetic checks always apply, including to the substitution itself.
  // Inverse questions and requests for any one root have different semantics.
  if (
    (!ordered && /\b(?:roots|solutions)\b/iu.test(task)) ||
    /\b(?:not|except|incorrect|false|possible values|convert)\b|不是|不正确|错误的|所有解|可能的值|任一解|换算/iu.test(
      task,
    )
  )
    return true;
  if (
    !options.length &&
    /\b(?:one root|one solution|possible solution)\b/iu.test(task)
  )
    return true;

  const given = [...equations(ask), ...equations(stem)].filter(
    (eq, i, all) =>
      all.findIndex(
        (other) =>
          other.left === eq.left &&
          other.right === eq.right &&
          other.unit === eq.unit,
      ) === i,
  );
  let goal = requested(task, given);
  if (
    !goal &&
    /\b(?:find|solve|determine|value|calculate)\b|求解|求出/iu.test(task)
  ) {
    const labels = splitStudyMath(ask)
      .flatMap((p) => (p.expression ? [subject(arithmetic(p.expression))] : []))
      .filter(Boolean);
    // A marked-up derivative can be just one term of a larger request.
    if (
      labels.length === 1 &&
      !labels[0].includes("'") &&
      working.some((w) => w.name === labels[0])
    )
      goal = labels[0];
  }
  if (
    !goal &&
    given.length === 1 &&
    !/(?:\b(?:of|find|evaluate|calculate|what is)\s+|求\s*)[a-z]\s*(?:[+*/^−-]|[²³])/iu.test(
      task.replace(/\b(?:root|solution)\s+of\s+/giu, ""),
    ) &&
    (ordered ||
      (generic && targetOnly(given[0], complex)) ||
      /\b(?:solv\w*|solution|satisf\w*|root|unknown|value of|which value)\b|方程|求解|解为|的根|求根|正根|负根/iu.test(
        task + " " + stem,
      ) ||
      /^(?:\s*|(?:choose|select|pick|which is)\s+(?:the\s+)?(?:correct\s+)?(?:option|answer|value)[.?]?|[a-z]\s*=\s*\?)$/iu.test(
        task,
      ))
  )
    goal = variableOf(given[0], complex) ?? "";

  const candidate = conclusion(answer, complex);
  // An explicitly labelled result in a longer bilingual response can appear
  // twice. Do not confuse a different variable with the requested quantity.
  const relevant = final.filter((a) => goal && a.name === goal);
  const target =
    candidate ?? relevant[0] ?? (final.length === 1 ? final[0] : undefined);
  if (!target) return true;
  if (goal && candidate?.name && goal !== candidate.name) return false;
  const name = goal || target.name;
  const exact = /\bexact(?:ly)?\b|精确值|准确值|分数形式/iu.test(task);
  const places = placesIn(task) ?? placesIn(stem) ?? placesIn(answer);
  const agrees = (a: Assignment, b: Assignment) =>
    (a.unit && b.unit && a.unit !== b.unit) ||
    (exact ? exactSame(a.value, b.value) : matches(a, b));
  if (relevant.some((a) => !agrees(a, target))) return false;
  // A numerical answer can also be a labelled option, e.g. 5 and x=10/2.
  if (
    options.some((s) => {
      if (s === answer) return false;
      const alt = conclusion(s, complex);
      return (
        alt &&
        (!alt.name || !name || alt.name === name) &&
        sameQuantity(alt, target)
      );
    })
  )
    return false;

  const facts = working.filter((w) => name && w.name === name);
  const first = facts[0];
  // Several distinct values can indicate cases, trial points or roots.
  const definite =
    first && facts.every((w) => agrees(first, w) || agrees(w, first));
  if (definite && !agrees(first, target)) return false;
  // Explicitly signposted final results count even when no variable
  // appears. Ordinary numeric equalities never provide the answer.
  for (const { text } of steps) {
    const explicit =
      /^(?:(?:the\s+)?(?:final\s+)?(?:answer|solution)(?:\s+is\b|\s*[:=：])|(?:最终)?答案(?:是|为|[:：]))/iu;
    if (!explicit.test(text.trim())) continue;
    const value = conclusion(text, complex);
    if (value && (!value.name || value.name === name) && !agrees(value, target))
      return false;
  }
  // Test each answer against the same fact. Unrecognised alternatives
  // cannot certify uniqueness. A known contradiction is a hard failure.
  function verify(test: (a: Assignment) => boolean | undefined) {
    const selected = test(target!);
    if (selected === false) return false;
    let viable = 0,
      known = selected === true;
    for (const option of options) {
      const alt = option === answer ? target : conclusion(option, complex);
      const valid = alt && test(alt);
      if (valid === undefined) known = false;
      if (alt && valid && (++viable > 1 || !sameQuantity(alt, target!)))
        return false;
    }
    if (known && options.length && viable !== 1) return false;
    if (known) onVerified?.();
    return true;
  }
  const against = (v: Value) =>
    verify((a) => {
      if (
        (name && a.name && a.name !== name) ||
        (a.unit && target!.unit && a.unit !== target!.unit)
      )
        return;
      if (exact) return exactSame(v, a.value);
      if (
        places !== undefined &&
        !exactSame(v, a.value) &&
        (a.value.places === undefined || a.value.places < places)
      )
        return false;
      return consistent(v, a.value, a.approximate || places !== undefined);
    });
  const computed = evaluateRequest(task, given, complex);
  if (computed) return against(computed);
  if (!goal) return true;

  // A matching answer/step pair can still be wrong. Substitute into the
  // original equation or evaluate the requested function at its actual
  // argument, using only the bounded grammar above.
  const fn = /^([a-z])('?)\(([-\d]+\/\d+)\)$/iu.exec(goal);
  if (fn) {
    const defs = given.filter(
      (e) =>
        e.left.replace(/\s/gu, "").match(/^([a-z])\([a-z]\)$/iu)?.[1] === fn[1],
    );
    const argument = numeric(fn[3]);
    if (defs.length === 1 && argument && !(fn[2] && defs[0].unit)) {
      const symbol = defs[0].left.replace(/\s/gu, "")[2];
      const value = numeric(
        defs[0].right,
        { symbol, value: argument, derivative: !!fn[2] },
        complex,
      );
      if (value) return against(value);
    }
  }
  if (!/^[a-z]$/iu.test(goal)) return true;
  const constraints = given.filter((e) => variableOf(e, complex) === goal);
  if (constraints.length === 1) {
    const domain = task + " " + arithmetic(unwrap(stem));
    const bounded = rootBounds(scope, goal);
    const axis = ordered ? rootAxis(constraints[0], goal) : undefined;
    const positive =
      /\bpositive\s+(?:real\s+)?(?:solution|root|value)\b|正根|正数/iu.test(
        domain,
      );
    const negative =
      /\bnegative\s+(?:real\s+)?(?:solution|root|value)\b|负根|负数/iu.test(
        domain,
      );
    const test = (a: Assignment) => {
      if (a.name && a.name !== goal) return;
      if (target.unit && a.unit && target.unit !== a.unit) return;
      if (!a.value.im) {
        if (!bounded(a.value)) return false;
        if (axis) {
          const side = a.value.n * axis.d - axis.n * a.value.d;
          if (bigger ? side < zero : side > zero) return false;
        }
        if (positive && !negative && a.value.n <= zero) return false;
        if (negative && !positive && a.value.n >= zero) return false;
      }
      const fits = solution(constraints[0], goal, a, complex, exact, places);
      if (fits && ordered && !axis) return;
      return fits;
    };
    return verify(test);
  }
  return true;
}
