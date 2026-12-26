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

// Require one complete statement. Never fish a number out of a sentence
// about an intermediate quantity, a list of roots, or an option label.
function conclusion(text: string) {
  const sentence = arithmetic(unwrap(text))
    .replace(/[.。]$/u, "")
    .trim();
  const prefix =
    /^(?:(?:the\s+)?(?:final\s+)?(?:answer|result|solution)(?:\s+is\b|\s*[:=：])|(?:答案|结果)(?:是|为|[:：])|(?:therefore|thus|hence|finally|so)\b[,\s]*|(?:所以|因此|故)[，,]?)\s*/iu;
  const plain = sentence.replace(prefix, "");
  const approx = /^(?:≈|approximately\b|about\b|约为?)\s*/iu;
  const chain = plain.replace(approx, "").split(/([=≈])/u);
  const name = /^[a-zA-Z]$/u.test(chain[0].trim()) ? chain[0].trim() : "";
  const values = chain
    .slice(name ? 2 : 0)
    .filter((_, i) => i % 2 === 0)
    .map(numeric);
  const value = values[0];
  if (!value || values.some((v) => !v)) return;
  return {
    name,
    value,
    approximate: approx.test(plain) || chain.includes("≈"),
    explicit: plain !== sentence,
    chain: values.length > 1,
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

export function checkWorkedAnswer(
  answer: string,
  steps: { text: string }[],
  ask?: string,
): boolean {
  const final: Assignment[] = [],
    working: Assignment[] = [];
  if (!inspect(answer, final) || !steps.every((s) => inspect(s.text, working)))
    return false;
  const target =
    conclusion(answer) ?? (final.length === 1 ? final[0] : undefined);
  if (!target || !steps.length) return true;
  const terminal = steps[steps.length - 1].text;
  const end = splitStudyMath(
    terminal
      .trim()
      .replace(/[。.]$/u, "")
      .trim(),
  ).at(-1);
  const last =
    conclusion(terminal) ??
    (end?.expression ? conclusion(end.expression) : undefined);
  const task = unwrap(ask ?? "");
  const variable =
    /(?:\b(?:find|compute|determine|solve for|calculate|what is|value of)\s+(?:the value of\s+)?|(?:求出?|计算)\s*)([a-z])\s*(?:的值)?(?=\s*(?:[.。?？!！,，]|$|\b(?:when|given|if|for)\b))/iu.exec(
      task,
    )?.[1];
  if (!target.name && variable && last?.name && variable !== last.name)
    return true;
  if (
    !target.name &&
    !variable &&
    /(?:roots?\b|solutions\b|possible values|多解|各根|所有解|可能的值)/iu.test(
      task,
    )
  )
    return true;

  // Match an explicitly named answer to its own variable. A bare number
  // requires a single terminal calculation, never an earlier assignment.
  if (!target.name && !variable && !last) return true;
  const name = target.name || last?.name || (!last ? variable : undefined);
  if (name) {
    const values = working.filter((w) => w.name === name);
    if (last?.name === name) values.push(last);
    if (!values.length) return true;
    // Distinct values for the same name could be multiple roots or cases.
    const first = last?.name === name ? last : values[0];
    if (values.some((v) => !matches(first, v) && !matches(v, first)))
      return true;
    if (
      !target.name &&
      !variable &&
      !last?.explicit &&
      !last?.chain &&
      working.some((w) => w.name !== name)
    )
      return true;
    return matches(first, target);
  }
  if (!last || (!last.explicit && !last.chain)) return true;
  return matches(last, target);
}
