import type { Chapter, Chart } from "../../lib/exams/contract";
import { splitStudyMath } from "../../lib/study-math";
import { market } from "./linear";

type Concept = Chapter["concepts"][number];
type Point = [number, number];
type Practice = {
  quiz?: { prompt: string; answer: string; reason: string };
  chart?: Chart;
  formula?: string;
  condition?: string;
  pitfall?: string;
};
const close = (a: number, b: number) => Math.abs(a - b) < 1e-8;
const bounded = (x: number) => Number.isFinite(x) && Math.abs(x) <= 10000;
const signed = (n: number) => (n < 0 ? String(n) : "+" + n);

// A word boundary before y is not an equation boundary in 2x-y=... .
// Accept standalone assignments after prose or punctuation. Never let an
// unsupported relation fall back to a graph built from a few nearby points.
function completeAssignments(text: string) {
  for (const match of text.matchAll(
    /\b(?:y|[a-z]\s*\(\s*[xpq]\s*\)|[qp](?:\s*[_^]?\s*\{?[dsc]\}?)?(?:\s*\([pq]\))?|demand|supply|d|s)\s*=/giu,
  )) {
    const before = text.slice(0, match.index).trimEnd();
    if (
      before &&
      !/(?:[,，。;；:：.]|\p{Script=Han}|(?:^|[\s,;:])\p{L}{2,})$/u.test(before)
    )
      return false;
  }
  // Never treat a grouped number as a terminated integer in an equation.
  return !/=[^=,，;；()\n]{0,80}\d[,，]\d/u.test(text);
}

function endsNumber(match: RegExpMatchArray) {
  const tail = match.input!.slice(match.index! + match[0].length);
  return /^(?:$|[,，](?!\d)|[。;；:：]|\.(?!\d)|\s*\p{Script=Han}|\s+(?:and|or|at|in|is|was|are|will|with|so|but|where|when|gives|yields|implies|applies|units?|dollars?|credits?)\b)/iu.test(
    tail,
  );
}

// Repeated bilingual givens identify one point, never two observations.
function points(text: string): Point[] {
  const pairs = new Map<string, Point>();
  for (const m of text.matchAll(
    /\(\s*(-?\d{1,5}(?:\.\d{1,3})?)\s*[,，]\s*(-?\d{1,5}(?:\.\d{1,3})?)\s*\)/gu,
  ))
    pairs.set(+m[1] + "," + +m[2], [+m[1], +m[2]]);
  return [...pairs.values()].sort(([a], [b]) => a - b);
}
function line(pts: Point[]): Point | undefined {
  if (
    pts.length < 2 ||
    pts.length > 16 ||
    pts.some(
      ([x, y], i) => !bounded(x) || !bounded(y) || (i && x <= pts[i - 1][0]),
    )
  )
    return;
  const [[x, y], [u, v]] = pts;
  const m = (v - y) / (u - x),
    b = y - m * x;
  if (bounded(m) && bounded(b) && pts.every(([x, y]) => close(m * x + b, y)))
    return [m, b];
}

function linearPractice(c: Concept, text: string, en: boolean): Practice {
  text = text.replace(/\s+/gu, " ");
  const topic = c.heading + " " + text;
  if (
    !/\b(?:slope|gradient|straight line|linear|line through)\b|斜率|直线|一次函数/iu.test(
      topic,
    ) ||
    /quadratic|parabol|parallel|perpendicular|intersection|piecewise|tangent|non[- ]?linear|二次|抛物线|平行|垂直|交点|分段|非线性|\^\{?\d|²/iu.test(
      topic,
    )
  )
    return {};
  const pts = points(text);
  let fit = line(pts);
  if (pts.length && !fit) return {};
  // Only a complete y=mx+b (or its term reversal) can supply missing points.
  for (const match of text.matchAll(/\by\s*=\s*/giu)) {
    const rhs = text
      .slice(match.index + match[0].length)
      .split(
        /[,，。;；]|\.(?!\d)|\s+(?:and|so|for|is|with|where|when)\b/iu,
        1,
      )[0];
    // Numeric substitutions such as y=2(4)+1 are not another line.
    if (!/x/iu.test(rhs)) continue;
    if (/\d\s+\d/u.test(rhs)) return {};
    const eq = rhs.replace(/\s+/gu, "");
    const pieces =
      /^([+-]?\d+(?:\.\d+)?(?=[+-]))?([+-]?(?:\d+(?:\.\d+)?)?)x([+-]\d+(?:\.\d+)?)?$/iu.exec(
        eq,
      );
    if (!pieces || (pieces[1] && pieces[3])) return {};
    const m = Number(/^[+-]?$/u.test(pieces[2]) ? pieces[2] + "1" : pieces[2]);
    const b = Number(pieces[1] ?? pieces[3] ?? 0);
    if (
      !bounded(m) ||
      !bounded(b) ||
      (fit && (!close(fit[0], m) || !close(fit[1], b)))
    )
      return {};
    fit = [m, b];
  }
  if (!fit) return {};
  const [slope, intercept] = fit;
  for (const match of text.matchAll(
    /(?:\bm\s*=|slope is |斜率为)\s*(-?\d+(?:\.\d+)?)(?=$|[,，。;；]|\.(?!\d))/giu,
  ))
    if (!close(slope, +match[1])) return {};
  // Keep the stated domain in the graph. If its bounds cannot be
  // determined, don't supply an arbitrary line segment as the feasible set.
  if (!pts.length) {
    const bounds = [
      ...c.example.matchAll(
        /\$\s*(-?\d{1,4})\s*(?:\\leq?|≤)\s*x\s*(?:\\leq?|≤)\s*(-?\d{1,4})\s*\$/gu,
      ),
    ];
    const restricted =
      /[<>≤≥]|\\(?:leq?|geq?|lt|gt)\b|\b(?:domain|interval)\b|可行域|定义域|区间/u.test(
        text,
      );
    if (
      bounds.length &&
      bounds.every((r) => r[1] === bounds[0][1] && r[2] === bounds[0][2]) &&
      !/[<>]|\\(?:lt|gt)\b|整数|分段|例外|不含|except|excluding|integer/iu.test(
        text,
      )
    ) {
      const lo = +bounds[0][1],
        hi = +bounds[0][2];
      const xs = new Set([lo, hi]);
      for (const m of c.example.matchAll(
        /\$x=(-?\d{1,4})\$\s*(?:得|时|gives)\s*\$y=(-?\d{1,5})\$/gu,
      )) {
        const x = +m[1];
        if (
          x > lo &&
          x < hi &&
          close(slope * x + intercept, +m[2]) &&
          xs.size < 16
        )
          xs.add(x);
      }
      if (
        lo < hi &&
        bounded(slope * lo + intercept) &&
        bounded(slope * hi + intercept)
      )
        for (const x of [...xs].sort((a, b) => a - b))
          pts.push([x, slope * x + intercept]);
    } else if (!restricted)
      pts.push([0, intercept], [2, 2 * slope + intercept]);
  }
  const equation =
    /equation|intercept|方程|截距|解析式/iu.test(c.heading) ||
    !/slope|gradient|斜率/iu.test(c.heading);
  const x = 1 + (Math.floor(Math.abs(intercept)) % 4),
    u = x + 2 + (Math.floor(Math.abs(slope)) % 3);
  const m = (slope >= 0 ? -1 : 1) * (2 + (Math.floor(Math.abs(intercept)) % 4));
  const b = 7 + x + u,
    y = m * x + b,
    v = m * u + b;
  const given = `$(${x},${y})$, $(${u},${v})$`;
  const slopeStep = `$m=(${v}-(${y}))/(${u}-${x})=${m}$`;
  const eqStep = `$b=${y}-(${m})(${x})=${b}$`;
  const check = `$(${m})(${u})+${b}=${v}$`;
  return {
    formula: "$m=(y_2-y_1)/(x_2-x_1)$" + (equation ? ", $b=y_1-mx_1$" : ""),
    condition: en
      ? "For a straight line with distinct horizontal coordinates."
      : "两点在同一直线上，且横坐标不同。",
    pitfall: en
      ? "Subtract in the same order on both axes. A fall in y as x increases gives a negative slope."
      : "横纵坐标的相减顺序须一致。横坐标增大时若纵坐标下降，斜率应为负。",
    ...(!c.chart &&
      pts.length >= 2 && {
        chart: {
          title: en ? "Line in the example" : "例题中的直线",
          x: "x",
          y: "y",
          lines: [{ name: en ? "Line" : "直线", points: pts }],
        },
      }),
    quiz: {
      prompt: en
        ? `A line passes through ${given}. Find ${equation ? "its slope and equation" : "the signed change in y per unit increase in x"}.`
        : `一直线经过 ${given}。${equation ? "求斜率和直线方程。" : "横坐标每增加一个单位，纵坐标的带符号变化量是多少？"}`,
      answer: `$m=${m}$` + (equation ? `, $y=${m}x${signed(b)}$` : ""),
      reason: equation
        ? en
          ? `${slopeStep}. Substitute the first point, ${eqStep}. Check the second, ${check}.`
          : `${slopeStep}。代入第一点得 ${eqStep}。用第二点核对，${check}。`
        : en
          ? `${slopeStep}. Over ${u - x} horizontal units the vertical change is $(${m})(${u - x})=${v - y}$.`
          : `${slopeStep}。横向走 ${u - x} 个单位，纵向变化为 $(${m})(${u - x})=${v - y}$。`,
    },
  };
}

// Read a complete integer quadratic, never fit one to a few graph points.
// New practice problems have their own domain, not the example's domain.
function quadraticPractice(
  text: string,
  heading: string,
  en: boolean,
): Practice {
  const clean = text
    .replace(/²|\^\{2\}/gu, "^2")
    .replace(/\\(?:left|right)\b/gu, "");
  const coefficient = (s: string) => Number(/^[+-]?$/u.test(s) ? s + "1" : s);
  const forms = new Set<string>();
  for (const m of clean.matchAll(
    /\b(?:y|[a-z]\s*\(\s*x\s*\))\s*=\s*([\d ()x^+\t-]{1,80})(?=$|[,，。;；\n]|\.(?!\d)|\s+(?:and|so|for|is|on|with|has|where|when)\b)/giu,
  )) {
    const expr = m[1]
      .replace(/\s+/gu, "")
      .replace(
        /^([+-]?\d+)([+-]\d*\(x[+-]\d+\)\^2)$/u,
        (_, k, s) => s + signed(+k),
      );
    const vertex = /^([+-]?\d*)\(x([+-]\d+)\)\^2([+-]\d+)?$/iu.exec(expr);
    const expanded = /^([+-]?\d*)x\^2(?:([+-]\d*)x)?([+-]\d+)?$/iu.exec(expr);
    const terms = vertex ?? expanded;
    if (!terms) continue;
    const a = coefficient(terms[1]),
      h = vertex ? -Number(terms[2]) : -coefficient(terms[2] ?? "0") / (2 * a);
    const k = Number(terms[3] ?? 0) - (vertex ? 0 : a * h * h);
    if (!a || ![a, h, k].every(bounded)) return {};
    forms.add([a, h, k].join(","));
  }
  if (forms.size !== 1) return {};
  const [a, h, k] = [...forms][0].split(",").map(Number);
  const sign = a < 0 ? "-" : "";
  const centre = 2 + (Math.floor(Math.abs(h)) % 3),
    value = 10 + (Math.floor(Math.abs(k)) % 5);
  const label = en
    ? a < 0
      ? "maximum"
      : "minimum"
    : a < 0
      ? "最大值"
      : "最小值";
  const shape = en
    ? a < 0
      ? "opens down"
      : "opens up"
    : a < 0
      ? "开口向下"
      : "开口向上";
  const restricted =
    /closed interval|restricted|domain|endpoints?|\[\s*-?\d+\s*[,，]|(?:≤|<=|\\leq?)\s*x|x from -?\d+ to |闭区间|定义域|端点|受限/iu.test(
      heading + " " + clean,
    );
  const l = centre + 1,
    r = centre + 3;
  const atLeft = value + (a < 0 ? -1 : 1),
    atRight = value + (a < 0 ? -9 : 9);
  const given = `$f(x)=${sign}(x-${centre})^2+${value}$`;
  const domain = restricted ? `$${l}\\le x\\le ${r}$` : `$x\\in\\mathbb{R}$`;
  const compare = `$f(${l})=${atLeft}$, $f(${r})=${atRight}$`;
  const square = `$(x-${centre})^2\\ge 0$`;
  return {
    formula: "$f(x)=a(x-h)^2+k$",
    condition: en
      ? "For nonzero $a$, the vertex is $(h,k)$. A closed interval also requires both endpoints."
      : "当 $a\\ne 0$ 时，顶点为 $(h,k)$。在闭区间求最值还要比较两个端点。",
    pitfall: en
      ? "Report the input and the value separately. Exclude a vertex outside the domain."
      : "分开写出最值和取得最值的横坐标。顶点在区间外时不能直接取顶点值。",
    quiz: {
      prompt: en
        ? `For ${given} on ${domain}, find the ${label} and the input where it occurs.`
        : `已知 ${given}，${domain}。求${label}及取得该值的横坐标。`,
      answer: `$x=${restricted ? l : centre}$, $f(x)=${restricted ? atLeft : value}$`,
      reason: restricted
        ? en
          ? `The vertex at $x=${centre}$ lies outside the interval. Compare both endpoints. ${compare}. The left endpoint gives the ${label}.`
          : `顶点横坐标 $${centre}$ 不在区间内。比较两端，${compare}。因此左端点取得${label}。`
        : en
          ? `The parabola ${shape}. Since ${square} with equality only at $x=${centre}$, the ${label} is $${value}$.`
          : `抛物线${shape}。${square}，仅在 $x=${centre}$ 时等号成立，因此${label}为 $${value}$。`,
    },
  };
}

// A graph-only example must label both straight lines and the axis order.
// Do not fit an arbitrary pair of observations or mix the two series.
function plottedMarket(c: Concept, text: string) {
  const context = c.body + " " + text;
  if (
    !/lines\b|直线|需求线/iu.test(context) ||
    !/\(Q,\s*P\)|quantity horizontal|数量为横轴/iu.test(context)
  )
    return;
  const curves = new Map<string, Point[]>();
  for (const clause of text.split(/[;；。\n]|\.(?!\d)/u)) {
    const prefix =
      /^\s*(demand|supply|需求曲线|供给曲线)\s*(?:passes through|经过)/iu.exec(
        clause,
      );
    if (!prefix) continue;
    const pts = points(clause);
    if (pts.length < 3 || !line(pts)) return;
    const id = /demand|需求/iu.test(prefix[1]) ? "d" : "s";
    if (
      curves.has(id) &&
      JSON.stringify(curves.get(id)) !== JSON.stringify(pts)
    )
      return;
    curves.set(id, pts);
  }
  const d = curves.get("d"),
    s = curves.get("s");
  if (d && s) return { d, s };
}

function shortageTip(want: number, offer: number, en: boolean, cap?: number) {
  const amount = [want, offer, want - offer].every((n) =>
    close(n * 100, Math.round(n * 100)),
  );
  const equation = amount
    ? `$${+want.toFixed(2)}-${+offer.toFixed(2)}=${+(want - offer).toFixed(2)}$`
    : "$Q_d-Q_s$";
  const sales = amount ? `$${+offer.toFixed(2)}$` : "$Q_s$";
  const at = cap === undefined ? "" : `$P_c=${cap}$`;
  return en
    ? `${at ? "At " + at + "," : "In the example"} the shortage is ${equation} and sales are ${sales}. The shortage can exceed sales. Together they equal demand.`
    : `${at ? "当 " + at + " 时，" : "例题中"}短缺为 ${equation}，成交量为 ${sales}。短缺量可以大于成交量，两者相加应等于需求量。`;
}

function salesQuiz(d: number, s: number, en: boolean) {
  const numbers = `$Q_d=${d}$, $Q_s=${s}$`;
  return {
    prompt: en
      ? `At a binding ceiling, ${numbers}. All units offered are sold. How many units are sold and how many remain unmet?`
      : `某市场限价生效，${numbers}，卖方提供的商品全部售出。实际成交多少单位？还有多少单位需求未得到满足？`,
    answer: en
      ? `Sales ${s} units, shortage ${d - s} units.`
      : `成交 ${s} 单位，短缺 ${d - s} 单位。`,
    reason: en
      ? `Supply limits sales to ${s}. Unmet demand is $${d}-${s}=${d - s}$. Check $${s}+${d - s}=${d}$.`
      : `可供出售的只有 ${s} 单位。未满足的需求为 $${d}-${s}=${d - s}$。回算 $${s}+${d - s}=${d}$。`,
  };
}

const shortSide = "$Q_t=\\min(Q_d,Q_s)$, $S=\\max(0,Q_d-Q_s)$";
function givenAmounts(text: string, context: string, en: boolean): Practice {
  // Quantities alone never establish a price cap or a clearing price.
  if (
    !/binding ceiling|binding price ceiling|shortage|短缺|限价生效/iu.test(
      context,
    ) ||
    /non[- ]?binding|无约束|没有约束/iu.test(text)
  )
    return {};
  // Without schedules, only a single joint reading is evidence of
  // comparable units, period and price. Never combine separate claims.
  const pair = text
    .replace(
      /^(?:at (?:a |the )?binding (?:price )?ceiling|在?(?:限价生效|价格上限有约束力)时)[,，:：]?\s*/iu,
      "",
    )
    .replace(/[。.]$/u, "")
    .split(/\s*(?:[,，;；]|and|和|与)\s*/iu);
  const amount =
    /^Q_?\{?([ds])\}?\s*=\s*(\d{1,4})(?:\s*(units?(?: per (?:hour|day|week|month))?|单位(?:\/[时天周月])?))?$/iu;
  if (pair.length !== 2) return {};
  const [a, b] = pair.map((part) => amount.exec(part.trim().toLowerCase()));
  if (!a || !b || a[1] === b[1] || a[3] !== b[3]) return {};
  const [want, offer] = a[1] === "d" ? [+a[2], +b[2]] : [+b[2], +a[2]];
  if (want <= offer) return {};
  return {
    formula: shortSide,
    condition: en
      ? "At a fixed price with all willing trades matched, $Q_t$ is sales and $S$ is the shortage."
      : "给定价格下，假设双方能充分成交，$Q_t$ 为成交量，$S$ 为短缺量。",
    pitfall: shortageTip(want, offer, en),
    quiz: salesQuiz(want + 5, offer + 2, en),
  };
}

function marketQuiz(
  seed: number,
  task: "equilibrium" | "read" | "binding" | "compare",
  en: boolean,
) {
  // Construct the new problem backwards from a feasible, integral
  // intersection. Two unit slopes make both price-line readings exact.
  const q = 5 + (seed % 6),
    c = 2 + (seed % 4),
    p = c + q,
    a = p + q;
  const given = `$P_d=${a}-Q$, $P_s=${c}+Q$`;
  const solve = `$${a}-Q=${c}+Q$, $2Q=${a - c}$, $Q^*=${q}$, $P^*=${c}+${q}=${p}$`;
  if (task === "equilibrium")
    return {
      prompt: en
        ? `A competitive market has ${given}. Find the clearing quantity and price. Verify both curves.`
        : `竞争市场的反需求和反供给为 ${given}。求均衡数量和价格，并代回两条曲线验证。`,
      answer: `$Q^*=${q}$, $P^*=${p}$`,
      reason: en
        ? `Equate prices. ${solve}. Demand gives $${a}-${q}=${p}$ too.`
        : `在同一数量下令两式价格相等。${solve}。反需求也给出 $${a}-${q}=${p}$。`,
    };
  const cap = task === "compare" ? p + 2 : task === "read" ? p + 1 : c + 2;
  const d = a - cap,
    s = cap - c;
  if (task === "compare")
    return {
      prompt: en
        ? `Given ${given}, does a legal maximum price of ${cap} change competitive sales? Find the price and units sold.`
        : `已知 ${given}。法定最高价为 ${cap}，会改变竞争市场的成交量吗？求实际价格和销量。`,
      answer: en
        ? `No. Price ${p}, sales ${q} units.`
        : `不会。成交价 ${p}，成交量 ${q} 单位。`,
      reason: en
        ? `First clear the market. ${solve}. Since $${p}<${cap}$, the clearing price is still legal. Both sides trade ${q} units.`
        : `先求均衡。${solve}。由于 $${p}<${cap}$，均衡价仍合法，供需双方按均衡数量成交。`,
    };
  const read = `$Q_d=${a}-${cap}=${d}$, $Q_s=${cap}-${c}=${s}$`;
  if (task === "read")
    return {
      prompt: en
        ? `For ${given}, draw the horizontal line $P=${cap}$. Which curve is farther right, and what is the horizontal gap?`
        : `已知 ${given}。画水平线 $P=${cap}$。哪个交点更靠右？两交点的水平距离是多少？`,
      answer: en
        ? `Supply is farther right. Excess supply is ${s - d} units.`
        : `供给曲线交点更靠右，过剩 ${s - d} 单位。`,
      reason: en
        ? `At this price, ${read}. Subtract the quantities, $${s}-${d}=${s - d}$.`
        : `把同一价格代入两式，${read}。横向相减得 $${s}-${d}=${s - d}$。`,
    };
  return {
    prompt: en
      ? `Given ${given}, draw the ceiling $P_c=${cap}$. Does it bind? Find sales and the shortage if all supply sells.`
      : `已知 ${given}。画出上限 $P_c=${cap}$，判断是否生效。若所供商品全部售出，求销量与短缺量。`,
    answer: en
      ? `Binding. Sales ${s} units, shortage ${d - s} units.`
      : `限价生效。成交 ${s} 单位，短缺 ${d - s} 单位。`,
    reason: en
      ? `${solve}. Since $${cap}<${p}$, read both curves at the limit. ${read}. Sales equal supply. The gap is $${d}-${s}=${d - s}$.`
      : `${solve}。上限 $${cap}<${p}$，代入两式得 ${read}。实际销量取供给量，短缺为 $${d}-${s}=${d - s}$。`,
  };
}

export function teachingPractice(concept: Concept, english: boolean): Practice {
  const en = english;
  // The difference in a worked solution is never a new supply schedule.
  const source = concept.example
    .replace(/\\(?:mathrm|text)\{([ds])\}/giu, "$1")
    .replace(/\\[,;! ]|\\(?:quad|qquad)\b/gu, " ")
    .replace(/[ \t]+/gu, " ")
    .replace(/\bQ_?\{?[ds]\}?\s*[-−－]\s*Q_?\{?[ds]\}?\s*=/giu, "difference=");
  const parts = splitStudyMath(source).filter((part) => part.raw.trim());
  if (
    parts.some(
      (part, i) =>
        part.expression?.includes("=") &&
        /^\s*(?:[+*/^=(−－-]|\\(?:times|cdot|div)\b)/u.test(
          parts[i + 1]?.expression ?? parts[i + 1]?.raw ?? "",
        ),
    )
  )
    return {};
  const text = source
    .replace(/\$|\\[()[\]]/gu, "")
    .replace(/[−－]/gu, "-")
    .trim();
  if (!completeAssignments(text)) return {};
  const context = concept.heading + " " + text;
  if (
    /quadratic|parabol|vertex|二次|抛物线|顶点|最值/iu.test(context) &&
    !/piecewise|非二次|分段/iu.test(context)
  )
    return quadraticPractice(text, concept.heading, en);
  if (
    !/\b(?:demand|supply|[qp]_?\{?[ds]\b|ceiling|shortage)\b|需求|供给|限价|短缺/iu.test(
      context,
    )
  )
    return linearPractice(concept, text, en);
  if (
    /\b(?:tax|subsidy|quota|floor|shift|shifts|rationing|welfare|elasticity|revenue|profit|nonlinear)\b|税|补贴|下限|配额|平移|配给|福利|弹性|收益|利润|非线性|\^\{?\d|²/iu.test(
      context,
    )
  )
    return {};
  const curves = market(source, "p");
  const plotted = !curves.size && plottedMarket(concept, text);
  if (!curves.size && !plotted) return givenAmounts(text, context, en);
  const demand = curves.get("d"),
    supply = curves.get("s");
  if (!plotted && (demand?.length !== 1 || supply?.length !== 1)) return {};
  const [m, a] = plotted ? line(plotted.d)! : demand![0];
  const [n, c] = plotted ? line(plotted.s)! : supply![0];
  const q = (a - c) / (n - m),
    p = c + n * q;
  if (
    ![m, n, a, c, q, p].every(bounded) ||
    m >= 0 ||
    n <= 0 ||
    p <= 0 ||
    q <= 0
  )
    return {};
  const caps = [
    ...new Set(
      [
        ...text.matchAll(
          /(?:\bP_?\{?c\}?\s*=|(?:\b(?:ceiling|price cap|maximum price|legal maximum)\b|价格上限|最高价|限价)\s*(?:(?:is|of|at|set|为|是|定为)\s*)*(?:P\s*=)?[:：=]?)\s*(\d{1,4}(?:\.\d{1,2})?)(?!\d|\.\d|\s*[/+*%^-])/giu,
        ),
      ]
        .filter(endsNumber)
        .map((m) => +m[1]),
    ),
  ].sort((a, b) => a - b);
  if (
    caps.length > 2 ||
    (caps.length === 0 &&
      /ceiling|price cap|上限|限价|最高价|\bP_?\{?c\}?\s*=/iu.test(context))
  )
    return {};
  if (caps.some((k) => k < c)) return {};
  const binding = caps.length > 0 && caps[0] < p - 1e-8;
  for (const claim of text.matchAll(
    /\b([PQ])(?:\^\{?(?:\*|\\ast)\}?|\*)\s*=\s*(\d+(?:\.\d+)?)(?=$|[,，。;；]|\.(?!\d))/giu,
  ))
    if (!close(+claim[2], claim[1].toLowerCase() === "p" ? p : q)) return {};
  const want = binding ? (caps[0] - a) / m : q,
    offer = binding ? (caps[0] - c) / n : q;
  const graph = /graph|plot|图/iu.test(concept.heading);
  if (!bounded(want) || !bounded(offer)) return {};
  let seed = Math.floor(a + Math.abs(c) + q + (caps[0] ?? 0) + (graph ? 1 : 0));
  // Choose an intersection different from the one being illustrated.
  if (close(5 + (seed % 6), q)) seed++;
  const quiz =
    caps.length &&
    binding &&
    !graph &&
    /sales|traded|销量|成交/iu.test(concept.heading)
      ? salesQuiz(Math.ceil(want) + 6, Math.ceil(offer) + 1, en)
      : marketQuiz(
          seed,
          caps.length
            ? !binding || caps.length === 2
              ? "compare"
              : "binding"
            : graph
              ? "read"
              : "equilibrium",
          en,
        );
  const result: Practice = {
    quiz,
    formula: caps.length
      ? `$P=\\min(P^*,P_c)$, ${shortSide}`
      : "$P_d(Q^*)=P_s(Q^*)=P^*$",
    condition: caps.length
      ? en
        ? "A competitive market with a legal maximum and all willing trades matched. At the actual price, $Q_t$ is sales and $S$ is the shortage."
        : "竞争市场实行最高限价，假设供需双方充分成交。按实际价格计算，$Q_t$ 是销量，$S$ 是短缺量。"
      : en
        ? "At a competitive equilibrium the same quantity must give the same price on both curves."
        : "竞争市场出清时，同一数量在两条曲线上对应同一价格。",
    pitfall: binding
      ? shortageTip(want, offer, en, caps[0])
      : caps.length
        ? en
          ? "A ceiling at or above equilibrium leaves the price unchanged. There is no shortage."
          : "上限等于或高于均衡价时，市场仍按均衡价格成交，没有短缺。"
        : en
          ? "Read quantity on the horizontal axis and price on the vertical axis. Check the intersection in both equations."
          : "横轴读数量，纵轴读价格。把交点代入两条曲线，核对两边的价格相等。",
  };
  if (concept.chart) return result;
  const shown =
    !caps.length && graph
      ? [
          ...new Set(
            [
              ...text.matchAll(
                /(?:at (?:a |the )?price of |价格为\s*)(\d+(?:\.\d+)?)(?!\d|\.\d|\s*[/+*%^-])/giu,
              ),
            ]
              .filter(endsNumber)
              .map((m) => +m[1]),
          ),
        ]
      : [];
  const levels = shown.length === 1 ? shown : caps;
  const end = Math.max(-a / m, ...levels.map((k) => (k - c) / n));
  const series = (slope: number, b: number, last: number): Point[] => {
    const xs = [
      slope < 0 ? 0 : Math.max(0, -b / slope),
      q,
      last,
      ...levels.map((k) => (k - b) / slope),
    ]
      .filter((x) => x >= 0 && x <= last)
      .sort((a, b) => a - b);
    return xs
      .filter((x, i) => !i || !close(xs[i - 1], x))
      .map((x) => [x, Math.max(0, slope * x + b)]);
  };
  const lines: Chart["lines"] = [
    {
      name: en ? "Demand" : "需求",
      points: plotted ? plotted.d : series(m, a, -a / m),
    },
    {
      name: en ? "Supply" : "供给",
      points: plotted ? plotted.s : series(n, c, end),
    },
    ...levels.map((k) => ({
      name:
        (caps.length
          ? en
            ? "Ceiling "
            : "价格上限 "
          : en
            ? "Price "
            : "价格 ") + k,
      points: [
        [0, k],
        [end, k],
      ] as Point[],
    })),
  ];
  if (lines.every((l) => line(l.points)))
    result.chart = {
      title: en ? "Worked example · Demand and supply" : "例题 · 供需图",
      x: /per week|每周|单位\/周/iu.test(text)
        ? en
          ? "Quantity Q (units/week)"
          : "数量 Q（单位/周）"
        : en
          ? "Quantity Q"
          : "数量 Q",
      y: /credits? per unit|信用点/iu.test(text)
        ? en
          ? "Price P (credits/unit)"
          : "价格 P（信用点/单位）"
        : en
          ? "Price P"
          : "价格 P",
      lines,
      caption: caps.length
        ? en
          ? "Compare each horizontal limit with the intersection. Only a lower limit creates a shortage."
          : "先比较水平限价线与供需交点的高度。上限低于均衡价时，两交点的水平距离才表示短缺。"
        : en
          ? "The intersection gives the clearing quantity and price."
          : "两条曲线交点的横、纵坐标分别是均衡数量和均衡价格。",
    };
  return result;
}
