import { fraction } from "./numerical";
import { market } from "./linear";

// In a worked two-point example we can compute both ratios. Keep the
// substitution check and replace only the sentence about reversing units.
export function slopeCheck(example: string, check: string) {
  if (!/slope|斜率/iu.test(check)) return check;
  const pts = new Map<string, number[]>();
  for (const m of example.matchAll(
    /\(\s*(-?\d{1,6})\s*[,，]\s*(-?\d{1,6})\s*\)/gu,
  )) {
    const pair = [Number(m[1]), Number(m[2])];
    pts.set(pair.join(","), pair);
  }
  if (pts.size !== 2) return check;
  const [[x, y], [u, v]] = pts.values();
  const dx = u - x,
    dy = v - y;
  if (!dx || !dy) return check;
  const slope = fraction(dy, dx),
    inverse = fraction(dx, dy);
  const en =
    /\b(?:slope|gradient) of [-+]?\d[^.!?]*\bdivid(?:e|ed|ing)\b[^.!?]*\bby\b/iu;
  const zh = /斜率为\s*[-+]?\d[^。]*除以/u;
  return check.replace(
    /(?:If you (?:obtained|got)|若得到)[^\n。!?！？]*?(?:\.(?=\s|$)|。|$)/giu,
    (sentence) => {
      if (!en.test(sentence) && !zh.test(sentence)) return sentence;
      return zh.test(sentence)
        ? "纵向变化量除以横向变化量得到斜率 $m=" +
            slope +
            "$。颠倒分子分母得到的是倒数 $" +
            inverse +
            "$，单位也随之颠倒。"
        : "Divide the vertical change by the horizontal change to get $m=" +
            slope +
            "$. Reversing the changes gives the reciprocal $" +
            inverse +
            "$ with inverted units.";
    },
  );
}

// Only fix a prose price if the two schedules AND an explicit worked
// result independently identify the same clearing price. Never replace
// the price cap or an intermediate hypothetical substitution.
export function alignWorkedPrice(
  stem: string,
  part: { answer: string; steps: { text: string }[] },
) {
  if (!/demand|需求/iu.test(stem) || !/supply|供给/iu.test(stem)) return;
  if (
    /tax|shift|subsid|subsequent|revenue|profit|after|税|移动|补贴|收入|利润/iu.test(
      stem,
    )
  )
    return;
  const curves = market(stem, "p"),
    demand = curves.get("d"),
    supply = curves.get("s");
  if (demand?.length !== 1 || supply?.length !== 1) return;
  const [[m, b]] = demand,
    [[n, c]] = supply;
  if (!(m < 0 && n > 0 && b > c)) return;
  const price = (n * b - m * c) / (n - m);
  const decimal = Number(price.toFixed(6));
  if (price <= 0 || Math.abs(decimal - price) > 1e-10) return;
  const proves = (text: string) =>
    Array.from(
      text.matchAll(
        /\bP\s*=\s*(?:[-+*\\\d. ]+=\s*)?(\d+(?:\.\d+)?)(?=\s*\$)/gu,
      ),
    ).some((m) => Number(m[1]) === decimal);
  if (!part.steps.some((s) => proves(s.text))) return;
  part.answer = part.answer.replace(
    /(\b(?:equilibrium|clearing) price (?:of|is) |均衡价格?(?:是|为)\s*)(\d+(?:\.\d+)?)(?=\s+(?:credits?|dollars?|units?)\b|[，。积分元])/giu,
    (_, label) => label + decimal,
  );
  for (const step of part.steps) {
    const revised = step.text.replace(
      /\$P=[\d.+*/ -]+=[\d.]+\$\?\s*No:\s*(?=\$)/giu,
      "",
    );
    if (revised !== step.text && proves(revised)) step.text = revised;
  }
}
