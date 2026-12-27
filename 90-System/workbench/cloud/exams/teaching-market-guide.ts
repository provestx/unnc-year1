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
  return { a, b, c, d, p: inverse ? y : x, q: inverse ? x : y };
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
  const quiz = c.quiz && checkedQuiz(c.quiz);
  if (quiz) patch.quiz = quiz;
  return patch;
}
