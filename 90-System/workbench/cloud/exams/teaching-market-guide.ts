import type { Chapter } from "../../lib/exams/contract";
import { checkCalculations } from "./calculation";
import { market } from "./linear";
import { fraction } from "./numerical";

type Concept = Omit<Chapter["concepts"][number], "refs">;
// Match a pair of complete schedules in one worked example or one quiz.
// No inference from topic, quotations, graph samples or the other exercise.
function schedules(text: string, inverse: boolean) {
  const other =
    /tax|subsid|shift|quota|floor|rationing|two markets|税|补贴|平移|配额|价格下限|配给|不同市场/iu;
  if (other.test(text)) return;
  const labels = text.toLowerCase().replace(/per week|weekly/gu, "每周");
  for (const units of [
    /公斤|千克|斤|吨|箱|件|\b(?:kg|tonnes?|boxes?|pounds?)\b/giu,
    /每[日天周月年期]|每小时|\b(?:daily|hourly|weekly|monthly|per (?:day|hour|week|month|year))\b/giu,
    /元|英镑|美元|\b(?:credits?|dollars?|pounds?)\b/giu,
  ])
    if (new Set(labels.match(units)).size > 1) return;
  const compact = text.replace(/[−－]/gu, "-").replace(/[ \t]+/gu, "");
  const pair = inverse
    ? /\$P(?:_?d)?=\d+-\d*Q\$[,，、](?:反供给|逆供给|(?:inverse)?supply)?(?:为|is)?\$P(?:_?s)?=\d+\+\d*Q\$/iu
    : /\$Q_?d=\d+-\d*P\$[,，、](?:供给|supply)?(?:为|is)?\$Q_?s=(?:\d*P(?:[+-]\d+)?|\d+\+\d*P)\$/iu;
  if (!pair.test(compact)) return;
  const lines = market(text, inverse ? "p" : "q"),
    demand = lines.get("d"),
    supply = lines.get("s");
  if (demand?.length !== 1 || supply?.length !== 1) return;
  const [[m, a]] = demand,
    [[d, c]] = supply,
    b = -m;
  const small = (v: number) => Number.isInteger(v) && Math.abs(v) <= 1000;
  if (![a, b, c, d].every(small)) return;
  if (b <= 0 || d <= 0 || a <= c || a * d + b * c <= 0) return;
  const x = fraction(a - c, b + d),
    y = fraction(a * d + b * c, b + d);
  return { a, b, c, d, inverse, p: inverse ? y : x, q: inverse ? x : y };
}

// A change of givens is admissible only for a visibly abandoned numerical
// trial followed by a fully solved, independently checked final case.
function finalExample(c: Concept) {
  const original = c.example;
  const parts = original.split(/改设|重新设定|改用|instead (?:let|use)\s+/iu);
  if (
    parts.length !== 2 ||
    c.chart ||
    !/(?:非整数|整数数据|not an integer|integer values)/iu.test(parts[0])
  )
    return original;
  const [trial, last] = parts;
  const start = trial.search(/\$Q_?d\s*=/iu);
  const scenario =
    /限价|比较|情景|每|斤|元|件|吨|箱|\b(?:per|price cap|compare|kg|credits?)\b|P_c/iu;
  if (start < 0 || scenario.test(trial.slice(start))) return original;
  const s = schedules(last, false);
  if (!s || !checkCalculations(last)) return original;
  const values = (key: string) =>
    [...last.matchAll(/\$(P|Q|P_c)\s*=\s*(\d+(?:\/\d+)?)\$/gu)]
      .filter((m) => m[1] === key)
      .map((m) => m[2]);
  const cap = Number(values("P_c").join());
  if (values("P").join() !== s.p || values("Q").join() !== s.q) return original;
  if (!Number.isInteger(cap) || cap <= 0 || cap > 1000) return original;
  const want = s.a - s.b * cap,
    offer = s.c + s.d * cap;
  if (want <= offer || offer < 0) return original;
  const readings = [
    ...last.matchAll(/\$Q_?([ds])\((\d+)\)=[\d+*()-]+=(\d+)\$/giu),
  ];
  const found = (key: string, n: number) =>
    readings.some((m) => m[1] === key && +m[2] === cap && +m[3] === n);
  if (readings.length !== 2 || !found("d", want) || !found("s", offer))
    return original;
  return trial.slice(0, start).trimEnd() + " " + last.trimStart();
}

// Correct only the offending equality. Leave valid scaled equations, units,
// the author's explanation and any existing diagram exactly as received.
function atPrice(text: string, s: NonNullable<ReturnType<typeof schedules>>) {
  const prices = [
    ...new Set([...text.matchAll(/\$P\s*=\s*(\d{1,4})\$/gu)].map((m) => +m[1])),
  ];
  if (prices.length !== 1 || /限价|上限|ceiling|price cap|P_c/iu.test(text))
    return text;
  const [p] = prices;
  if (p < s.c || p > s.a) return text;
  return text.replace(
    /\$(\d{1,4})\s*([-+])\s*(\d{0,4})Q\s*=\s*(\d{1,4})\$(?=[^$。.!?\n]{0,18}\$Q_?([ds])\s*=\s*(\d{1,4}(?:\/\d{1,4})?)\$)/giu,
    (whole, intercept, sign, coefficient, rhs, key, q) => {
      const demand = key === "d";
      const a = demand ? s.a : s.c,
        b = demand ? -s.b : s.d;
      if (+rhs !== p || sign !== (demand ? "-" : "+")) return whole;
      if (fraction(p - a, b) !== q) return whole;
      const slope = Math.sign(b) * Number(coefficient || 1);
      if ((+intercept - p) * b + slope * (p - a) === 0) return whole;
      return `$${a}${sign}${Math.abs(b) === 1 ? "" : Math.abs(b)}Q=${p}$`;
    },
  );
}

function checkedQuiz(quiz: NonNullable<Concept["quiz"]>) {
  const s = schedules(quiz.prompt, false);
  if (!s) return;
  // A repeated, wrong equilibrium fraction can be repaired only if its
  // substitution uses the original demand curve and the exact clearing price.
  const m = /\$Q=(\d+)-(\d+)\\times\s*(\d+\/\d+)=(\d+\/\d+)\$/u.exec(
    quiz.reason,
  );
  if (!m || +m[1] !== s.a || +m[2] !== s.b || m[3] !== s.p || m[4] === s.q)
    return;
  if (
    !quiz.answer.includes(`$Q=${m[4]}$`) ||
    !quiz.answer.includes(`$P=${s.p}$`)
  )
    return;
  const answer = quiz.answer.replace(`$Q=${m[4]}$`, `$Q=${s.q}$`);
  const reason = quiz.reason.replace(
    m[0],
    m[0].replace("=" + m[4] + "$", "=" + s.q + "$"),
  );
  if (checkCalculations(answer) && checkCalculations(reason))
    return { ...quiz, answer, reason };
}

type Schedules = NonNullable<ReturnType<typeof schedules>>;
type Quiz = NonNullable<Concept["quiz"]>;

// Read prices only from complete assignments in this problem. For a binding
// ceiling, check both quantities are feasible before supplying any graph hints.
function bindingPrices(text: string, s: Schedules) {
  const prices = new Set(
    [...text.matchAll(/\$P_?c\s*=\s*(\d{1,4})\$/giu)].map((m) => +m[1]),
  );
  return [...prices].flatMap((p) => {
    const demand = s.inverse ? (s.a - p) / s.b : s.a - s.b * p;
    const supply = s.inverse ? (p - s.c) / s.d : s.c + s.d * p;
    return demand > supply && supply >= 0 ? [{ p, demand, supply }] : [];
  });
}

const matching = "假设买卖双方能充分交易。";
const friction =
  /配给|排队|摩擦|限购|黑市|库存|滞销|部分售出|未售|售不完|未能|无法|不能充分|不完全|只售|政府收购|rationing|friction|unsold/iu;

// Make an existing short-side solution explicit. A question asking for a
// bound, or an observed sale below supply, cannot imply perfect matching.
function assumeMatching(text: string, result: string, supply: number) {
  if (
    /充分(?:交易|成交)|全部(?:成交|售出)|均能售出|全部卖出|all supply sells/iu.test(
      text,
    ) ||
    /上界|至多|最多|上限是多少|能否确定|能否判断|不超过/u.test(text)
  )
    return text;
  const values = [
    ...result.matchAll(
      /(?:成交量|销量)\s*\$?\s*=?\s*(?:\\min\\\{[\d.,\\ ]+\\\}\s*=\s*)?(\d+(?:\.\d+)?)(?![\d/+*-]|[.,，]\d)/gu,
    ),
  ];
  return values.length === 1 && Number(values[0][1]) === supply
    ? matching + text
    : text;
}

function clarifyQuiz(quiz: Quiz): Quiz {
  let { prompt, reason } = quiz;
  if (!/\p{Script=Han}/u.test(prompt)) return quiz;
  const s = schedules(prompt, true) ?? schedules(prompt, false);
  if (!s) return quiz;
  // If both curves actually meet at the stated price, a two-way comparison
  // has no correct choice. Keep the numeric answer separate from the question.
  if (
    s.inverse &&
    prompt.includes("$P=" + s.p + "$") &&
    /相对均衡价格是高还是低/u.test(prompt)
  ) {
    prompt = prompt.replace(
      /相对均衡价格是高还是低/u,
      "是高于、等于还是低于均衡价格",
    );
    reason = reason.replace(
      /需求\s*\$(\d+)\\cdot\$数量形式[：:]/u,
      (whole, n) => (n === s.q ? "由需求方程 " : whole),
    );
  }
  const prices = bindingPrices(prompt, s);
  if (
    prices.length === 1 &&
    !friction.test([prompt, quiz.answer, reason].join(" "))
  ) {
    prompt = assumeMatching(prompt, quiz.answer, prices[0].supply);
    if (
      s.inverse &&
      /画出示意|作图|绘图|画图/u.test(prompt) &&
      !/横轴|纵轴/u.test(reason)
    ) {
      const { p, demand, supply } = prices[0];
      // Do not round a repeating coordinate, or add a second reading that
      // disagrees with the answer. Keep its quantities and units verbatim.
      if (
        [demand, supply].every((n) => Number.isSafeInteger(n * 100)) &&
        quiz.answer.includes("$Q_d=" + demand + "$") &&
        quiz.answer.includes("$Q_s=" + supply + "$")
      )
        reason +=
          "作图核对时，横轴取数量 $Q$，纵轴取价格 $P$。画出两条直线和水平线 $P=" +
          p +
          "$，从左到右的交点为供给点 $(" +
          supply +
          "," +
          p +
          ")$ 和需求点 $(" +
          demand +
          "," +
          p +
          ")$。两点的水平距离就是短缺量。";
    }
  }
  return prompt === quiz.prompt && reason === quiz.reason
    ? quiz
    : { ...quiz, prompt, reason };
}

function clarifyCeiling(
  c: Concept,
  patch: Partial<Concept>,
  example: string,
  supply: number,
) {
  const body = (patch.body ?? c.body)
    .replace(
      "关键在于实际成交量不是需求量，而是需求与供给中较小的那个量",
      "若买卖双方能充分交易，实际成交量等于需求量与供给量中的较小值",
    )
    .replace(/所以 (?=\$交易量=\\min\(Q_d,Q_s\))/u, "所以在充分交易时 ");
  if (body !== c.body) patch.body = body;
  const focus = c.focus?.replace(
    "，成交量由较小的那一方数量决定",
    "，充分交易时成交量由较小的那一方数量决定",
  );
  if (focus !== c.focus) patch.focus = focus;
  const formula = c.formula?.replace(
    /。实际成交量\s*(?=\$=\\min)/u,
    "。充分交易时，实际成交量 ",
  );
  if (formula !== c.formula) patch.formula = formula;
  const pitfall = c.pitfall
    ?.replace(
      /短缺中超出成交量的部分，是愿意买却买不到的需求/u,
      "充分交易时，全部短缺量都对应未满足的需求",
    )
    .replace("而成交量是较小的横坐标", "而充分交易时成交量是较小的横坐标");
  if (pitfall !== c.pitfall) patch.pitfall = pitfall;
  if (/成交量|实际成交|销量/u.test(example)) {
    const fixed = assumeMatching(example, example, supply);
    if (fixed !== example) patch.example = fixed;
  }
  const r = c.recall;
  if (!r) return;
  if (
    /^判断[：:]在生效的最高限价下，短缺量一定等于成交量。?$/u.test(r.prompt) &&
    /Q_d=2Q_s/u.test(r.reason)
  )
    patch.recall = {
      ...r,
      prompt: r.prompt.replace("限价下，", "限价下，若双方能充分交易，"),
    };
  if (
    /^判断[：:]图上限价水平线与需求曲线的交点横坐标就是实际成交量。?$/u.test(
      r.prompt,
    ) &&
    /Q_d/u.test(r.reason) &&
    /Q_s/u.test(r.reason)
  )
    patch.recall = {
      ...r,
      prompt: r.prompt.replace(
        "图上限价",
        "在最高限价生效且买卖双方能充分交易时，横轴为数量、纵轴为价格，图上限价",
      ),
    };
}

export function marketGuide(c: Concept, english: boolean): Partial<Concept> {
  const patch: Partial<Concept> = {};
  let example = finalExample(c);
  if (/Q_?d\s*=/iu.test(example) && schedules(example, false)) {
    // Separate two numerical arguments from thousands grouping and
    // separate consecutive price assignments from the preceding amount.
    example = example
      .replace(/(\\min\\\{\d+,)(\d+\\\})/gu, "$1\\,$2")
      .replace(/\$、\$(?=[PQ]=)/gu, "$$，$$");
    if (
      !english &&
      /数量(?:单位)?为(?:斤|公斤|件|箱|吨|千克)每/u.test(example)
    ) {
      const body = c.body.replace(
        /成交量是实际成交笔数/u,
        "成交量是实际成交的商品数量",
      );
      if (body !== c.body) patch.body = body;
    }
  }
  if (example !== c.example) patch.example = example;
  const s = schedules(example, true);
  if (s) {
    const fixed = atPrice(example, s);
    if (fixed !== example && checkCalculations(fixed)) patch.example = fixed;
    if (!english && s.c >= 0) {
      const condition = c.condition
        ?.replace(/需求随价格下降而减少/u, "价格下降时需求量增加")
        .replace(/需求斜率\s*(?=\$b>0\$)/u, "需求斜率的绝对值为 ");
      if (condition !== c.condition) patch.condition = condition;
      const body = c.body.replace(
        /均衡点左侧价格低于均衡价格[^。]{0,18}[；;]右侧价格高于均衡价格[^。]{0,18}。/u,
        "固定数量看纵向价差。交点左侧需求价格高于供给价格，右侧则相反。固定价格看横向数量差。低于均衡价时需求量大于供给量，高于均衡价时则相反。",
      );
      if (body !== c.body) patch.body = body;
      if (
        c.recall &&
        /交点.*第一象限.*a>c(?:>=|\\ge)\s*0/u.test(c.recall.prompt) &&
        /b>0.*d>0/u.test(condition ?? "") &&
        /可能为负/u.test(c.recall.reason)
      ) {
        patch.recall = {
          prompt:
            "判断并说明理由。反需求为 $P_d=a-bQ$，反供给为 $P_s=c+dQ$。若 $a>c\\ge 0$、$b>0$、$d>0$，两条直线的交点一定位于第一象限吗？",
          answer: "成立。均衡数量和均衡价格都严格为正。",
          reason:
            "$Q^*=(a-c)/(b+d)>0$。由反供给得 $P^*=c+dQ^*>0$，所以交点位于第一象限。",
        };
      }
    }
  }
  if (!english && /\p{Script=Han}/u.test(example)) {
    const curves = s ?? schedules(example, false);
    const prices = curves && bindingPrices(example, curves);
    if (prices?.length === 1 && !friction.test(example))
      clarifyCeiling(c, patch, patch.example ?? example, prices[0].supply);
    if (s && s.c >= 0) {
      const focus = c.focus?.replace(
        "价格管制等制度性约束会改变结果",
        "价格管制等措施在具有约束力时才会改变结果",
      );
      if (focus !== c.focus) patch.focus = focus;
      if (
        c.formula &&
        c.formula.includes("Q_d=\\frac{a-P_0}{b}") &&
        c.formula.includes("Q_s=\\frac{P_0-c}{d}") &&
        !c.formula.includes("c\\le P_0")
      )
        patch.formula =
          "两种数量均非负时（$c\\le P_0\\le a$）适用。" + c.formula;
    }
  }
  if (c.quiz) {
    let quiz = checkedQuiz(c.quiz) ?? c.quiz;
    if (!english) quiz = clarifyQuiz(quiz);
    if (quiz !== c.quiz) patch.quiz = quiz;
  }
  return patch;
}
