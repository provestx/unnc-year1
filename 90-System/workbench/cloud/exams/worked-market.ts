import { market } from "./linear";
import { fraction } from "./numerical";

type Part = {
  ask: string;
  answer: string;
  marks: number;
  steps: Array<{ text: string; marks: number }>;
};

// A standard written task may express the same inverse curves as a recipe.
// Reuse the chart checker's axes. Only reconstruct a missing bilingual
// solution when the whole requested calculation is determined by the stem.
export function completeMarketWork(stem: string, part: Part) {
  if (
    part.steps.some((s) => /\p{Script=Han}/u.test(s.text)) ||
    !/\bdemand\b/iu.test(stem) ||
    !/\bsupply\b/iu.test(stem) ||
    /tax|shift|shock|after|change|welfare|surplus of|evaluate|discuss|words?|diagram|sketch|round|decimal|significant|elasticity|policy|except|not |compare the|initially/iu.test(
      stem + " " + part.ask,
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
  const both = (en: string, zh: string) => en + "\n" + zh;
  const unit = /units? per week/iu.test(stem)
    ? [" units per week", " 单位/周"]
    : ["", ""];
  const money = /credits? per unit/iu.test(stem)
    ? [" credits per unit", " 信用点/单位"]
    : ["", ""];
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
    answer = both(
      "Equilibrium quantity $Q^*=" +
        q +
        "$" +
        unit[0] +
        ", price $P^*=" +
        p +
        "$" +
        money[0] +
        ".",
      "均衡数量为 $Q^*=" +
        q +
        "$" +
        unit[1] +
        "，均衡价格为 $P^*=" +
        p +
        "$" +
        money[1] +
        "。",
    );
    const relation = "$" + a + "-" + b + "Q=" + c + "+" + d + "Q$";
    const solve = "$" + den + "Q=" + n + "$, $Q^*=" + q + "$";
    const buyer = "$P=" + a + "-" + b + "(" + q + ")=" + p + "$";
    const seller = "$P=" + c + "+" + d + "(" + q + ")=" + p + "$";
    steps = [
      both(
        "Equate the two prices at the same quantity. " + relation + ".",
        "同一交易量下，令两个价格相等。" + relation + "。",
      ),
      both(
        "Collect the quantity terms. " + solve + ".",
        "移项并解出均衡数量。" + solve + "。",
      ),
      both(
        "Substitute into inverse demand. " + buyer + ".",
        "代入反需求曲线。" + buyer + "。",
      ),
      both(
        "Verify the price independently from supply. " +
          seller +
          ". Both prices agree.",
        "用反供给曲线独立核对。" + seller + "，两式价格一致。",
      ),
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
    const balance =
      diff > 0
        ? ["Excess demand", "超额需求"]
        : diff < 0
          ? ["Excess supply", "超额供给"]
          : ["Market clears", "市场出清"];
    const pair = "$Q_d=" + x + "$, $Q_s=" + y + "$";
    answer = both(
      "At $P=" +
        priceAt +
        "$, " +
        pair +
        unit[0] +
        ". " +
        balance[0] +
        ", $" +
        abs +
        "$" +
        unit[0] +
        ".",
      "当 $P=" +
        priceAt +
        "$ 时，" +
        pair +
        unit[1] +
        "。" +
        balance[1] +
        "，差额为 $" +
        abs +
        "$" +
        unit[1] +
        "。",
    );
    const want = "$Q_d=(" + a + "-" + priceAt + ")/" + b + "=" + x + "$";
    const offer = "$Q_s=(" + priceAt + "-" + c + ")/" + d + "=" + y + "$";
    const delta = "$Q_d-Q_s=" + fraction(diff, b * d) + "$";
    steps = [
      both(
        "Solve for demand at the stated price. " + want + ".",
        "代入给定价格求需求量。" + want + "。",
      ),
      both(
        "Solve for supply at the same price. " + offer + ".",
        "在同一价格下求供给量。" + offer + "。",
      ),
      both(
        "Compare the two quantities. " + delta + ". " + balance[0] + ".",
        "比较需求量与供给量。" + delta + "，" + balance[1] + "。",
      ),
    ];
  } else return;
  if (
    part.steps.length > steps.length ||
    part.steps.reduce((n, s) => n + s.marks, 0) !== part.marks
  )
    return;
  part.answer = answer;
  part.steps.forEach((s, i) => {
    s.text = i === part.steps.length - 1 ? steps.slice(i).join("\n") : steps[i];
  });
}
