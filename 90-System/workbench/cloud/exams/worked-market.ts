import { market } from "./linear";
import { fraction } from "./numerical";
import type { Question } from "../../lib/exams/contract";

// Optional Chinese notes on a verified calculation. Never replace any
// English answer or award, even when the relation looks familiar.
export function completeMarketWork(
  stem: string,
  part: Question["parts"][number],
) {
  if (
    !part.answer ||
    !part.steps?.length ||
    /\p{Script=Han}/u.test(part.answer) ||
    part.steps.some((s) => /\p{Script=Han}/u.test(s.text)) ||
    !/\bdemand\b/iu.test(stem) ||
    !/\bsupply\b/iu.test(stem) ||
    /tax|shift|shock|after|change|welfare|surplus of|evaluate|discuss|words?|diagram|sketch|round|decimal|significant|elasticity|policy|except|not |compare the|initially|revenue|income|profit|cost|expenditure|turnover|sales|receipts/iu.test(
      [stem, part.ask, part.answer, ...part.steps.map((s) => s.text)].join(" "),
    )
  )
    return;
  const lines = market(stem, "p");
  const demand = lines.get("d"),
    supply = lines.get("s");
  if (demand?.length !== 1 || supply?.length !== 1) return;
  const [slope, a] = demand[0],
    [d, c] = supply[0],
    b = -slope;
  if (
    ![a, b, c, d].every((n) => Number.isInteger(n) && Math.abs(n) <= 1000) ||
    !(a > c && c >= 0 && b > 0 && d > 0)
  )
    return;

  const unit = /units? per week/iu.test(stem) ? " 单位/周" : "";
  const money = /credits? per unit/iu.test(stem) ? " 信用点/单位" : "";
  const n = a - c,
    den = b + d,
    price = a * d + b * c;
  const q = fraction(n, den),
    p = fraction(price, den);
  const ask = part.ask;
  const given =
    /(?:at (?:a |the )?price (?:of )?|when (?:the )?price is |at \$?P\s*=\s*)\$?(\d{1,4})(?![.\d/])/iu.exec(
      ask,
    );
  let answer: string, steps: string[];
  if (
    !given &&
    /\b(?:equilibrium|clearing)\b/iu.test(ask) &&
    /\bquantity\b/iu.test(ask) &&
    /\bprice\b/iu.test(ask) &&
    !/shortage|excess|ceiling|imbalance/iu.test(ask)
  ) {
    if (
      part.steps.length !== 4 ||
      !/equat|equal/iu.test(part.steps[0].text) ||
      !/collect|solv|rearrang/iu.test(part.steps[1].text) ||
      !/demand/iu.test(part.steps[2].text) ||
      !/supply/iu.test(part.steps[3].text)
    )
      return;
    answer =
      "均衡数量为 $Q^*=" +
      q +
      "$" +
      unit +
      "，均衡价格为 $P^*=" +
      p +
      "$" +
      money +
      "。";
    const relation = "$" + a + "-" + b + "Q=" + c + "+" + d + "Q$";
    const solve = "$" + den + "Q=" + n + "$, $Q^*=" + q + "$";
    const buyer = "$P=" + a + "-" + b + "(" + q + ")=" + p + "$";
    const seller = "$P=" + c + "+" + d + "(" + q + ")=" + p + "$";
    steps = [
      "同一交易量下，令两个价格相等。" + relation + "。",
      "移项并解出均衡数量。" + solve + "。",
      "代入反需求曲线。" + buyer + "。",
      "用反供给曲线独立核对。" + seller + "，两式价格一致。",
    ];
  } else if (
    given &&
    /\b(?:demanded|demand)\b/iu.test(ask) &&
    /\b(?:supplied|supply)\b/iu.test(ask) &&
    /\b(?:imbalance|gap|excess|shortage|surplus)\b/iu.test(ask)
  ) {
    const priceAt = Number(given[1]);
    if (priceAt < c || priceAt > a) return;
    const x = fraction(a - priceAt, b),
      y = fraction(priceAt - c, d),
      diff = price - den * priceAt,
      abs = fraction(Math.abs(diff), b * d);
    const balance = diff > 0 ? "超额需求" : diff < 0 ? "超额供给" : "市场出清";
    const pair = "$Q_d=" + x + "$, $Q_s=" + y + "$";
    if (
      part.steps.length !== 3 ||
      !/demand/iu.test(part.steps[0].text) ||
      !/supply/iu.test(part.steps[1].text) ||
      !/exceed|gap|imbalance/iu.test(part.steps[2].text)
    )
      return;
    answer =
      "当 $P=" +
      priceAt +
      "$ 时，" +
      pair +
      unit +
      "。" +
      balance +
      "，差额为 $" +
      abs +
      "$" +
      unit +
      "。";
    const want = "$Q_d=(" + a + "-" + priceAt + ")/" + b + "=" + x + "$";
    const offer = "$Q_s=(" + priceAt + "-" + c + ")/" + d + "=" + y + "$";
    const delta = "$Q_d-Q_s=" + fraction(diff, b * d) + "$";
    steps = [
      "代入给定价格求需求量。" + want + "。",
      "代入给定价格求供给量。" + offer + "。",
      "比较需求量与供给量。" + delta + "，" + balance + "。",
    ];
  } else return;
  part.answerZh = answer;
  part.steps.forEach((s, i) => {
    s.textZh = steps[i];
  });
}
