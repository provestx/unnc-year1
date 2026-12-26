import { splitStudyMath } from "../../lib/study-math";

// A deliberately small numeric grammar, never JavaScript. Unknown symbols,
// units and out-of-budget expressions leave the operand unverified.
// (n + im*i) / d. The imaginary unit is enabled only in complex problems.
type Ratio = { n: bigint; d: bigint; im: bigint };
type Binding = { symbol: string; value: Ratio };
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
  let cursor = 0;
  function take(t: string) {
    if (tokens[cursor] !== t) return false;
    cursor++;
    return true;
  }
  function atom(): Ratio {
    const t = tokens[cursor++];
    if (binding && t === binding.symbol) return binding.value;
    if (t === "i" && complex) return ratio(zero, one, one);
    if (t === "(" || t === "{") {
      const value = sum();
      if (!take(t === "(" ? ")" : "}")) return unknown();
      return value;
    }
    if (t === "\\frac") {
      const a = atom(),
        b = atom();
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
      const e = atom();
      if (
        e.im ||
        e.d !== one ||
        e.n < -ten ||
        e.n > ten ||
        (!v.n && !v.im && !e.n)
      )
        return unknown();
      const base = e.n < zero ? divide(ratio(one), v) : v;
      v = ratio(one);
      for (let k = 0; k < Math.abs(Number(e.n)); k++) v = multiply(v, base);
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
      const b = factor();
      v = division ? divide(v, b) : multiply(v, b);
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

type Assignment = { name: string; value: Value; approximate: boolean };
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
  const call = /^([a-z])\((.{1,80})\)$/iu.exec(s);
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
      chain[last] = chain[last].replace(
        /\s+(?:km|kg|cm|mm|m|g|L|s|litres?|seconds?|minutes?|hours?|units?)(?:\/(?:h|s|min|day))?\s*$/u,
        "",
      );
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
  const plain = sentence.replace(prefix, "");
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

type Equation = { left: string; right: string };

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
          /^(?:(?:solve|given|consider|let|if|equation|the equation|solve the equation)\s+|已知|解方程|求解)\s*/iu,
          "",
        )
        .replace(/\s+for\s+[a-z]$/iu, "")
        .split("=");
      if (sides.length === 2 && sides.every((s) => s.trim() && s.length <= 512))
        found.push({ left: sides[0].trim(), right: sides[1].trim() });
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

function exactSame(a: Ratio, b: Ratio) {
  return a.n * b.d === b.n * a.d && a.im * b.d === b.im * a.d;
}

export function checkWorkedAnswer(
  answer: string,
  steps: { text: string }[],
  ask = "",
  stem = "",
  options: string[] = [],
): boolean {
  const task = arithmetic(unwrap(ask));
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
    /\b(?:not|except|incorrect|false|one root|one solution|possible solution|roots|solutions|possible values|convert)\b|不是|不正确|错误的|所有解|可能的值|任一解|换算/iu.test(
      task,
    )
  )
    return true;

  const given = [...equations(ask), ...equations(stem)];
  let goal = requested(task, given);
  if (
    !goal &&
    /\b(?:find|solve|determine|value|calculate)\b|求解|求出/iu.test(task)
  ) {
    const labels = splitStudyMath(ask)
      .flatMap((p) => (p.expression ? [subject(arithmetic(p.expression))] : []))
      .filter(Boolean);
    if (labels.length === 1 && working.some((w) => w.name === labels[0]))
      goal = labels[0];
  }
  if (
    !goal &&
    given.length === 1 &&
    /\b(?:solv\w*|solution|satisf\w*|root|unknown|value of|which value)\b|方程|求解|解为/iu.test(
      task + " " + stem,
    )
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
  const agrees = (a: Assignment, b: Assignment) =>
    exact ? exactSame(a.value, b.value) : matches(a, b);
  if (relevant.some((a) => !agrees(a, target))) return false;
  // A numerical answer can also be a labelled option, e.g. 5 and x=10/2.
  if (
    name &&
    options.some((s) => {
      if (s === answer) return false;
      const alt = conclusion(s, complex);
      return (
        alt &&
        (!alt.name || alt.name === name) &&
        exactSame(alt.value, target.value)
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
  if (!goal) return true;

  // A matching answer/step pair can still be wrong. Substitute into the
  // original equation or evaluate the requested function at its actual
  // argument, using only the bounded grammar above.
  const fn = /^([a-z])\(([-\d]+\/\d+)\)$/iu.exec(goal);
  if (fn) {
    const defs = given.filter(
      (e) =>
        e.left.replace(/\s/gu, "").match(/^([a-z])\([a-z]\)$/iu)?.[1] === fn[1],
    );
    const argument = numeric(fn[2]);
    if (defs.length === 1 && argument) {
      const symbol = defs[0].left.replace(/\s/gu, "")[2];
      const value = numeric(
        defs[0].right,
        { symbol, value: argument },
        complex,
      );
      if (value && !agrees({ value, name, approximate: false }, target))
        return false;
    }
  }
  if (!/^[a-z]$/iu.test(goal)) return true;
  const constraints = given.filter((e) => variableOf(e, complex) === goal);
  if (constraints.length === 1) {
    const { left, right } = constraints[0];
    const value = definite && !first.approximate ? first : target;
    // A rounded display need not satisfy exact substitution.
    if (!exact && (value.approximate || value.value.places)) return true;
    const binding = { symbol: goal, value: value.value };
    const a = numeric(left, binding, complex),
      b = numeric(right, binding, complex);
    if (a && b && !exactSame(a, b)) return false;
  }
  return true;
}
