import type { Question, QuestionIssue } from "../../lib/exams/contract";
import { agrees, marketAtPrice } from "./linear";
type Choice = Omit<Question, "refs">;

type Verdict =
  | { state: "verified" | "unverified" }
  | { state: "conflict"; reason: QuestionIssue["reason"] };
const conflict = (reason: QuestionIssue["reason"]): Verdict => ({
  state: "conflict",
  reason,
});
const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(a), Math.abs(b));
function plain(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\\(?:text|mathrm)\{([^{}]+)\}/gu, "$1")
    .replace(/\\(?:approx|simeq)\b/gu, "≈")
    .replace(/\\%/gu, "%")
    .replace(/\\[,;! ]|\$/gu, "")
    .replace(/[−‐‑–]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

// Do not use the selected answer, intermediate work or any worked example
// as a given. An unfamiliar alternative prevents certification, but is not
// proof that no answer exists.
function unique(
  q: Choice,
  matches: (text: string) => boolean | undefined,
): Verdict {
  const results = q.options.map(matches);
  const count = results.filter(Boolean).length;
  if (count > 1) return conflict("multiple_matches");
  if (results.every((r) => r === false)) return conflict("no_match");
  if (
    !q.correct ||
    results[q.correct - 1] === false ||
    (count && !results[q.correct - 1])
  )
    return conflict("wrong_answer");
  return {
    state:
      count === 1 && !results.includes(undefined) ? "verified" : "unverified",
  };
}

// Distinguish claims from instructions to avoid a known mistake. Preserve
// the sentence boundary so a rejected distractor cannot hide a later claim.
function assertions(q: Choice) {
  const p = q.parts[0];
  return [
    ...(p.steps ?? []).flatMap((s) => [s.text, s.textZh]),
    p.review,
    p.reviewZh,
    p.answerZh,
    q.strategy,
    q.eliminations?.[(q.correct ?? 0) - 1],
  ]
    .flatMap((s) => s?.split(/(?<=[.!?])\s+|[。！？\n]/u) ?? [])
    .filter(
      (s) =>
        !/\b(?:if|unless|mistake|incorrect|wrong|reject|avoid|do not|not to|rather than|distractor)\b|若|假如|不要|错误|切勿|误将|误用|而非|不是|干扰项/iu.test(
          s,
        ),
    );
}

function gapOption(text: string) {
  const s = plain(text)
    .replace(/\bexcess demand\b|短缺量?|供不应求|超额需求/gu, "shortage")
    .replace(/\bexcess supply\b|过剩量?|供过于求|超额供给/gu, "surplus")
    .replace(
      /^(?:there (?:is|will be)|the market (?:has|faces|experiences)|a|an|the)\s+/u,
      "",
    )
    .replace(/^(?:therefore|thus|hence|so|因此|所以)[,，\s]*(?:the |a )?/u, "")
    .replace(/^(?:a |an |市场(?:出现|存在|将出现)?|产生|出现)/u, "")
    .replace(/[.。]$/u, "")
    .trim();
  if (
    /^(?:no (?:shortage or surplus|surplus or shortage)|equilibrium|市场出清|供需平衡)$/u.test(
      s,
    )
  )
    return 0;
  const after =
    /^(shortage|surplus)\s*(?:(?:of|is|equals?|为|是|[:=])\s*)?(\d+(?:\.\d+)?)(?:\s*(?:units?|个?单位))?$/u.exec(
      s,
    );
  const before =
    /^(\d+(?:\.\d+)?)\s*-?\s*(?:units?|个?单位)?\s*(shortage|surplus)$/u.exec(
      s,
    );
  if (!after && !before) return;
  const size = Number(after?.[2] ?? before![1]);
  // Zero shortage alone can also be true in a market with a surplus.
  if (size) return (after?.[1] ?? before![2]) === "shortage" ? size : -size;
}

function gapQuestion(q: Choice, input: string) {
  if (
    /\b(?:tax|subsidy|shift|changes? in|revised|initially|consumer surplus|producer surplus|total surplus|new demand|new supply)\b|税|补贴|曲线移动|消费者剩余|生产者剩余|总剩余/iu.test(
      input,
    )
  )
    return;
  const ask = plain(q.parts[0].ask);
  const shortage = /\b(?:shortage|excess demand)\b|短缺|超额需求/u.test(ask);
  const surplus = /\b(?:surplus|excess supply)\b|过剩|超额供给/u.test(ask);
  if (
    !shortage &&
    !surplus &&
    !q.options.some((s) => gapOption(s) !== undefined)
  )
    return;
  const market = marketAtPrice(input);
  if (!market) return;
  const gap = market.qd - market.qs;
  return { market, gap, shortage, surplus, ask };
}
export function draftCalculation(q: Choice) {
  const data = gapQuestion(q, q.stem + "\n" + q.parts[0].ask);
  if (!data) return;
  const { qd, qs } = data.market;
  return { qd, qs, excessDemand: data.gap };
}
function marketChoice(q: Choice, input: string): Verdict | undefined {
  const data = gapQuestion(q, input);
  if (!data) return;
  const { market, gap, shortage, surplus, ask } = data;
  // Only discount a numerical price given as context. A second price
  // mention may be the requested answer and must still veto gap proof.
  const target = ask.replace(
    /\bat (?:a |the )?(?:market )?price(?: ceiling| floor| cap)? (?:of |= *)?[£€¥]?\d+(?:\.\d+)?(?=[\s,;:?.!]|$)/u,
    "",
  );
  const matches = (value: number, s: string) => {
    if (close(value, gap)) return true;
    if (Math.sign(value) !== Math.sign(gap)) return false;
    const raw = /\d+(?:\.\d+)?/u.exec(plain(s))?.[0];
    if (raw) return agrees(raw, Math.abs(gap), plain(input + " " + s));
  };
  const verdict = unique(q, (s) => {
    const value = gapOption(s);
    if (value !== undefined) return matches(value, s);
    // A numeric magnitude has a direction only when the ask supplies one.
    if (
      shortage === surplus ||
      /\b(?:price|traded|sold|ratio|percent(?:age)?)\b|成交|价格|比例/u.test(
        target,
      )
    )
      return;
    const amount = /^(\d+(?:\.\d+)?)\s*(?:units?|个?单位)?$/u.exec(plain(s));
    if (amount)
      return agrees(
        amount[1],
        Math.max(0, shortage ? gap : -gap),
        plain(input + " " + s),
      );
  });
  if (verdict.state === "conflict") return verdict;
  for (const text of assertions(q)) {
    if (market.changed(text)) return conflict("changed_conditions");
    const value = gapOption(text);
    if (value !== undefined && matches(value, text) === false)
      return conflict("wrong_answer");
  }
  return verdict;
}

const revenue = /\b(?:total revenue|revenue|tr)\b|总?收入|总收益/u;
const up =
  /\b(?:increase[sd]?|ris(?:e[sn]?|ing)|rose|grow[sn]?|gain[sd]?|raise[sd]?)\b|上升|上调|增加|增长|上涨|提高/u;
const down =
  /\b(?:decrease[sd]?|falls?|fell|drop(?:s|ped)?|cut[st]?|reduc(?:e[sd]?|tion)|lower[sed]*|declin(?:e[sd]?|ing))\b|下降|下调|减少|降低|下跌|降价/u;
function percentChange(s: string) {
  const percentages = [...s.matchAll(/([+-]?\s*\d+(?:\.\d+)?)\s*%/gu)];
  if (percentages.length !== 1 || /percentage points?|百分点/u.test(s)) return;
  const raw = percentages[0][1].replace(/\s/gu, "");
  const rises = up.test(s),
    falls = down.test(s);
  if (rises && falls) return;
  if (rises && raw.startsWith("-")) return;
  return falls ? -Math.abs(Number(raw)) : Number(raw);
}

function revenueOption(raw: string) {
  const s = plain(raw);
  if (
    /^(?:no change|unchanged|(?:total )?revenue (?:remains |is )?unchanged|(?:总?收入)?不变)[.。]?$/u.test(
      s,
    )
  )
    return 0;
  if (
    /\b(?:not|more|less|over|under|between|profit|cost|quantity|price)\b|不超过|至少|至多|价格|需求量/u.test(
      s,
    )
  )
    return;
  if (
    !revenue.test(s) &&
    !up.test(s) &&
    !down.test(s) &&
    !/^(?:≈|approximately |about |约)?\s*[+-]?\s*\d+(?:\.\d+)?\s*%[.。]?$/u.test(
      s,
    )
  )
    return;
  return percentChange(s);
}

// Local price elasticity gives an estimated change in quantity. For the
// resulting finite revenue change multiply BOTH factors, including the
// cross-term. Arc, constant-elasticity and differential methods differ.
function revenueChoice(q: Choice, input: string): Verdict | undefined {
  const text = plain(input);
  if (
    !revenue.test(text) ||
    /\b(?:cross|income|supply|arc|midpoint|constant elasticity|first.order|differential|infinitesimal)\b|交叉|收入弹性|供给弹性|弧弹性|中点|一阶|微分/u.test(
      text,
    )
  )
    return;
  const elasticities = [
    ...text.matchAll(
      /(?:\b(?:(?:price )?elasticity of demand|demand(?:'s)? (?:price )?elasticity|ped)\b|需求(?:价格|的价格)?弹性|价格需求弹性)\s*(?:\([^)]{1,30}\)\s*)?(?:for [a-z ]{1,42}?\s+)?(?:(?:is|of|to be|equal to|equals|为|是|[=:])\s*)*[-+]?\s*(\d+(?:\.\d+)?)(?!\d|\.\d|\s*[%*/])/gu,
    ),
  ];
  if (elasticities.length !== 1) return;
  const elasticity = elasticities[0];
  // "Price elasticity" does not establish that a subsequent percentage is
  // a price change. Do not substitute a quantity or revenue target here.
  const change = text
    .replace(elasticity[0], "")
    .split(/[。?!,，;；]|\.\s/u)
    .filter((s) => s.includes("%"));
  if (
    change.length !== 1 ||
    !/\bprice\b|价格|降价|涨价/u.test(change[0]) ||
    /\b(?:quantity|units?|volume|cost|profit)\b|数量|需求量|销售量|成本|利润/u.test(
      change[0],
    )
  )
    return;
  const price = percentChange(change[0]);
  if (
    !price ||
    Math.abs(price) >= 100 ||
    (!up.test(change[0]) &&
      !down.test(change[0]) &&
      !/[+-]\s*\d+(?:\.\d+)?\s*%/u.test(change[0]))
  )
    return;
  const quantity = -Number(elasticity[1]) * price;
  if (quantity <= -100) return;
  const expected = ((1 + price / 100) * (1 + quantity / 100) - 1) * 100;
  const matches = (s: string) => {
    const v = revenueOption(s);
    if (v === undefined) return;
    if (close(v, expected)) return true;
    const rounded = /(?:approx|round|nearest|about|≈|约|近似|保留)/iu.test(
      input + " " + s,
    );
    const places = /(\d+)(?:\.(\d+))?\s*%/u.exec(plain(s))?.[2]?.length ?? 0;
    return rounded && Math.abs(v - expected) <= 0.5 * 10 ** -places + 1e-10;
  };
  const verdict = unique(q, matches);
  if (verdict.state === "conflict") return verdict;
  for (const sentence of assertions(q)) {
    const s = plain(sentence);
    if (revenue.test(s) && matches(s) === false)
      return conflict("wrong_answer");
  }
  return verdict;
}

export function choiceProof(q: Choice): Verdict | undefined {
  if (!q.options.length || q.parts.length !== 1) return;
  const input = q.stem + "\n" + q.parts[0].ask;
  if (
    /\b(?:except|false|not|incorrect)\b|不是|不正确|错误的/iu.test(
      q.parts[0].ask,
    )
  )
    return;
  const result = marketChoice(q, input) ?? revenueChoice(q, input);
  if (result?.state === "conflict") return result;
  for (const sentence of assertions(q)) {
    const s = plain(sentence);
    // Check explicit conclusions only. Describing an eliminated option
    // or quoting an error in a review is not a claim about the key.
    const letter =
      /^(?:(?:therefore|thus|hence|so|因此|所以)[,\s]*)?(?:(?:the )?(?:correct )?(?:answer|option|choice) (?:is|=)|(?:正确)?(?:答案|选项)(?:为|是|[:=]))\s*\(?([a-f])\)?[.。!！]?\s*$/u.exec(
        s,
      );
    if (letter && letter[1].charCodeAt(0) - 96 !== q.correct)
      return conflict("wrong_answer");
    if (
      result?.state === "verified" &&
      /^(?:no (?:provided |listed |given )?option (?:matches|is correct)|none of the (?:given )?options (?:match|is correct|are correct)|没有(?:一个)?(?:正确|匹配的?)选项|选项中没有(?:正确|匹配的?)答案)[.。!！]?$/u.test(
        s,
      )
    )
      return conflict("wrong_answer");
  }
  return result;
}
