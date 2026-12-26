import { market } from "./linear";
import { fraction } from "./numerical";

// A terminating decimal when short, otherwise an exact reduced fraction.
// Bounds below keep every intermediate product inside the safe integer range.
function display(n: number, d: number) {
  for (const k of [1, 10, 100, 1000])
    if ((n * k) % d === 0) return String(n / d);
  return fraction(n, d);
}

export function teachingMarket(text: string): string {
  const en =
    /\b(?:ceiling|cap|demand|supply|maximum|shortage|sales|traded)\b/iu.test(
      text,
    );
  const zh = /\p{Script=Han}/u.test(text);
  const pair = (english: string, chinese: string) =>
    [en ? english : "", zh ? chinese : ""].filter(Boolean).join("\n");
  // A short glossary definition sometimes applies the short-side rule at
  // the legal limit even when that limit does not constrain the market.
  if (
    text.length < 240 &&
    !/\d|\$|binding|约束/iu.test(text) &&
    /cannot exceed the smaller of quantity demanded and quantity supplied at the ceiling price|不得超过上限价格下需求量与供给量中的较小者/iu.test(
      text,
    )
  )
    return pair(
      "At a binding ceiling, actual sales equal the quantity supplied. At or above the clearing price, the ceiling leaves equilibrium sales unchanged.",
      "价格上限低于均衡价时，实际成交量等于该上限下的供给量。上限等于或高于均衡价时，成交量仍为均衡数量。",
    );
  if (
    !/\b(?:ceiling|price cap|maximum price|legal maximum)\b|\bP_\{?c\}?\s*=|上限|最高价|限价/iu.test(
      text,
    ) ||
    !/\b(?:binding|sales|traded|shortage|clearing|excess demand)\b|约束|销售|成交|交易|短缺|出清|超额需求/iu.test(
      text,
    ) ||
    /\b(?:floor|minimum|tax|subsidy|shift|quota|welfare|counterfactual|suppose instead|fixed price|revenue|rationing)\b|价格下限|最低价|税|补贴|平移|配额|福利|固定价格|收入|配给/iu.test(
      text,
    )
  )
    return text;
  const plain = text.replace(/\$|\\[()[\]]/gu, "").replace(/[−－]/gu, "-");
  const caps = new Set<number>();
  for (const m of plain.matchAll(
    /(?:\bP_?\{?c\}?\s*=|(?:\b(?:ceiling|price cap|maximum price|legal maximum)\b|上限|最高价|限价)\s*(?:(?:is|of|at|set|to|为|是|降至|提高至|定为)\s*)*(?:P\s*=)?[:：=]?)\s*(\d{1,4}(?:\.\d{1,2})?)(?!\d|\.\d|\s*[/+*%^-])/giu,
  ))
    caps.add(Number(m[1]));
  if (!caps.size || caps.size > 2) return text;

  // Some checks state just the clearing equality, without Q_d / Q_s.
  // Only recover the curves from a complete, oppositely sloped pair.
  let source = text;
  for (const m of plain.matchAll(
    /(?:^|[\s:：,，])(\d+\s*-\s*\d*P)\s*=\s*((?:\d*P\s*[+-]\s*\d+|\d+\s*\+\s*\d*P|\d*P))(?=$|[。，,;；]|\.(?!\d)|\s+(?:and|so|giving|thus)\b)/giu,
  ))
    source += " $Q_d=" + m[1] + "$ $Q_s=" + m[2] + "$";
  const inverse = /\bP(?:_?\{?[ds]\}?)?\s*=\s*\d+\s*-\s*\d*Q\b/iu.test(plain);
  const models = market(source, inverse ? "p" : "q");
  const demand = models.get("d"),
    supply = models.get("s");
  if (demand?.length !== 1 || supply?.length !== 1) return text;
  const [[slope, a]] = demand,
    [[d, c]] = supply,
    b = -slope;
  if (
    ![a, b, c, d].every((n) => Number.isInteger(n) && Math.abs(n) <= 1000) ||
    b <= 0 ||
    d <= 0
  )
    return text;
  // Direct Q(P) or inverse P(Q), with one common denominator at clearing.
  const den = b + d,
    cross = a * d + b * c;
  const pn = inverse ? cross : a - c,
    qn = inverse ? a - c : cross;
  if (pn <= 0 || qn <= 0) return text;
  const p = display(pn, den),
    q = display(qn, den);
  const x = inverse ? "Q" : "P",
    y = inverse ? "P" : "Q";
  const lhs = a + "-" + (b === 1 ? "" : b) + x;
  const rhs = (d === 1 ? "" : d) + x + (c === 0 ? "" : (c > 0 ? "+" : "") + c);
  const schedules = "$" + y + "_d=" + lhs + "$, $" + y + "_s=" + rhs + "$";
  const curves = "$" + lhs + "=" + rhs + "$";
  const solution = "$P^*=" + p + "$, $Q^*=" + q + "$";
  const quick = /quick check|self[- ]check|自检|自测/iu.test(text);
  const weekly = /per week|每周|单位\/周/iu.test(text);
  const credits = /credits? per unit|信用点/iu.test(text);
  const english = [
    (quick ? "Quick check. Does the ceiling affect sales? " : "") +
      "Demand and supply are " +
      schedules +
      "." +
      (credits ? " Price is in credits per unit." : "") +
      " At equilibrium, " +
      curves +
      ", giving " +
      solution +
      ".",
  ];
  const chinese = [
    (quick ? "快速自检。限价会影响成交量吗？" : "") +
      "需求和供给分别为 " +
      schedules +
      "。" +
      (credits ? "价格单位为每单位商品的信用点。" : "") +
      "令供需相等，解 " +
      curves +
      " 得 " +
      solution +
      "。",
  ];
  for (const cap of caps) {
    const k = Math.round(cap * 100);
    const label = "$P_c=" + cap + "$";
    const lead = "The ceiling " + label + " ";
    if (k * den >= 100 * pn) {
      english.push(
        lead +
          "is non-binding. The price stays at $" +
          p +
          "$, so demand and supply both equal $" +
          q +
          "$. There is no shortage and actual sales are $" +
          q +
          "$" +
          (weekly ? " units per week" : "") +
          ".",
      );
      chinese.push(
        "价格上限 " +
          label +
          " 不低于均衡价，没有约束力。市场价格仍为 $" +
          p +
          "$，需求量和供给量均为 $" +
          q +
          "$，没有短缺，实际成交量为" +
          (weekly ? "每周" : "") +
          " $" +
          q +
          "$ 单位。",
      );
      continue;
    }
    const dn = inverse ? 100 * a - k : 100 * a - b * k,
      dd = inverse ? b : 1;
    const sn = inverse ? k - 100 * c : 100 * c + d * k,
      sd = inverse ? d : 1;
    if (sn < 0 || dn < 0) return text;
    const want = display(dn, 100 * dd),
      offer = display(sn, 100 * sd);
    const shortage = display(dn * sd - sn * dd, 100 * dd * sd);
    const amounts = "$Q_d=" + want + "$, $Q_s=" + offer + "$";
    const gap = "$Q_d-Q_s=" + want + "-" + offer + "=" + shortage + "$";
    english.push(
      lead +
        "is binding. At this price, " +
        amounts +
        ". The shortage is " +
        gap +
        ". Supply limits actual sales to $" +
        offer +
        "$" +
        (weekly ? " units per week" : "") +
        ".",
    );
    chinese.push(
      "价格上限 " +
        label +
        " 低于均衡价，具有约束力。代入该价格得 " +
        amounts +
        "。短缺量为 " +
        gap +
        "。成交量受供给约束，实际成交量为" +
        (weekly ? "每周" : "") +
        " $" +
        offer +
        "$ 单位。",
    );
  }
  const result = pair(english.join(" "), chinese.join(""));
  return result && result.length <= 3000 ? result : text;
}
