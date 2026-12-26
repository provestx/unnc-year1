import { splitStudyMath } from "../../lib/study-math";

// A deliberately small numeric grammar, never JavaScript. Unknown symbols,
// units and out-of-budget expressions leave the operand unverified.
type Ratio = { n: bigint; d: bigint };
type Value = Ratio & { places?: number; percent: boolean };
const zero = BigInt(0),
  one = BigInt(1),
  ten = BigInt(10);
const limit = ten ** BigInt(100);
const unknown = (): never => {
  throw new Error("Unsupported calculation");
};
function ratio(n: bigint, d = one): Ratio {
  if (!d || n > limit || n < -limit || d > limit || d < -limit)
    return unknown();
  return d < zero ? { n: -n, d: -d } : { n, d };
}

function numeric(input: string): Value | undefined {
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
    if (t === "(" || t === "{") {
      const value = sum();
      if (!take(t === "(" ? ")" : "}")) return unknown();
      return value;
    }
    if (t === "\\frac") {
      const a = atom(),
        b = atom();
      return ratio(a.n * b.d, a.d * b.n);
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
      if (e.d !== one || e.n < -ten || e.n > ten || (!v.n && !e.n))
        return unknown();
      v =
        e.n < zero
          ? ratio(v.d ** -e.n, v.n ** -e.n)
          : ratio(v.n ** e.n, v.d ** e.n);
    }
    if (take("%")) v = ratio(v.n, v.d * BigInt(100));
    return negative ? { n: -v.n, d: v.d } : v;
  }
  function product(): Ratio {
    let v = factor();
    let divided = false;
    while (
      tokens[cursor] === "*" ||
      tokens[cursor] === "/" ||
      tokens[cursor] === "("
    ) {
      if (divided && tokens[cursor] === "(") return unknown();
      const divide = take("/");
      divided ||= divide;
      if (!divide) take("*");
      const b = factor();
      v = divide ? ratio(v.n * b.d, v.d * b.n) : ratio(v.n * b.n, v.d * b.d);
    }
    return v;
  }
  function sum(): Ratio {
    let a = product();
    while (tokens[cursor] === "+" || tokens[cursor] === "-") {
      const minus = take("-");
      if (!minus) take("+");
      const b = product();
      a = ratio(a.n * b.d + (minus ? -b.n : b.n) * a.d, a.d * b.d);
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

type Assignment = { name: string; value: Value; approximate: boolean };
function inspect(text: string, assignments?: Assignment[]): boolean {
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
    const plain = fragment
      .replace(/\\(?:left|right|boxed)\b|\\[,;! ]|&/gu, " ")
      .replace(/\\(?:dfrac|tfrac)(?![a-zA-Z])/gu, "\\frac")
      .replace(/\\frac\s*(\d)(\d)(?!\d)/gu, "\\frac{$1}{$2}")
      .replace(/\\(?:times|cdot)(?![a-zA-Z])|[×·]/gu, "*")
      .replace(/\\div(?![a-zA-Z])|÷/gu, "/")
      .replace(/[−－]/gu, "-")
      .replace(/\\(?:approx|simeq)(?![a-zA-Z])/gu, "≈")
      .replace(/\\%/gu, "%")
      .replace(/(\d),(?=\d)/gu, "$1_");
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
      let left = numeric(chain[0]);
      let assigned = false;
      for (let i = 2; i < chain.length; i += 2) {
        const right = numeric(chain[i]);
        if (left && right && !consistent(left, right, chain[i - 1] === "≈"))
          return false;
        if (
          assignments &&
          !assigned &&
          right &&
          /^[a-zA-Z]$/u.test(chain[0].trim())
        ) {
          assigned = true;
          assignments.push({
            name: chain[0].trim(),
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

export function checkWorkedAnswer(
  answer: string,
  steps: { text: string }[],
): boolean {
  const final: Assignment[] = [],
    working: Assignment[] = [];
  if (!inspect(answer, final) || !steps.every((s) => inspect(s.text, working)))
    return false;
  if (final.length !== 1) return true;
  const target = final[0];
  const values = working.filter((w) => w.name === target.name);
  // No inference from unrelated numbers, intermediate variables or multiple roots.
  if (values.length !== 1 || values[0].value.places !== undefined) return true;
  return consistent(
    values[0].value,
    target.value,
    target.approximate || values[0].approximate,
  );
}
