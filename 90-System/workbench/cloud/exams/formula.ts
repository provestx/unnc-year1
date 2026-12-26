import { examLanguage } from "../../lib/exams/language";
import type { Chapter } from "../../lib/exams/contract";

type Entry = Chapter["index"][number];

// Model-authored equations are proposals, not evidence. A recognised
// definition determines the whole display (including signs and units).
// Other formulas are shown in the original notation of the cited source.
export function groundedFormula(
  item: Entry,
  language: string,
): Entry | undefined {
  const { name, detail, refs } = item;
  const slope = /\b(?:slope|gradient)\b|斜率|斜度/iu;
  const signs = /[xy]_?[12]\s*[-−]\s*[xy]_?[12]|(?:Δ|\\Delta)\s*[xy]/iu;
  const source = refs.map((r) => r.excerpt).join(" ");
  const goal =
    slope.test(name) || (/\bm\s*=/iu.test(detail) && signs.test(detail));
  if (item.kind !== "formula" && !goal) return item;
  const lang = examLanguage(language);
  const label = (en: string, zh: string) =>
    lang === "en" ? en : lang === "zh" ? zh : en + " / " + zh;
  if (
    goal &&
    (slope.test(source) || signs.test(source)) &&
    !/elasticity|derivative|tangent|弹性|导数|切线/iu.test(name)
  ) {
    return {
      kind: "formula",
      name: label("Slope", "直线斜率"),
      detail:
        "$m=\\frac{y_2-y_1}{x_2-x_1}$, $x_2\\ne x_1$.\n" +
        label(
          "Use the same point order in both differences. Units are vertical units per horizontal unit.",
          "分子、分母使用相同的点序。单位为纵轴单位除以横轴单位。",
        ),
      refs,
    };
  }
  // A rate defined as a ratio of two changes has no independent sign,
  // scale or unit supplied by the model.
  const rate = /\\frac\{\\Delta\s+([A-Za-z])\}\{\\Delta\s+t\}/u.exec(detail);
  if (
    rate &&
    /\brate\b|变化率|速率/iu.test(name) &&
    /rate|change|per unit time|变化率|单位时间/iu.test(source)
  ) {
    const ratio = "$\\frac{\\Delta " + rate[1] + "}{\\Delta t}$";
    return {
      kind: "formula",
      name: lang === "custom" ? "Mean rate" : label("Mean rate", "平均变化率"),
      detail:
        ratio +
        " " +
        (lang === "custom"
          ? "for nonzero elapsed time."
          : label("for nonzero elapsed time.", "经过的时间须非零。")),
      refs,
    };
  }
  if (
    /(?:equilibrium|clearing|均衡|出清)/iu.test(name) &&
    /(?:equilibrium|clears|均衡|出清)/iu.test(source) &&
    /P=a-bQ/iu.test(detail.replace(/\s/gu, "")) &&
    /P=c\+dQ/iu.test(detail.replace(/\s/gu, ""))
  ) {
    return {
      kind: "formula",
      name: label("Linear market equilibrium", "线性市场均衡"),
      detail:
        "$P=a-bQ$, $P=c+dQ$, $a>c$, $b,d>0$.\n$Q^*=\\frac{a-c}{b+d}$, $P^*=\\frac{ad+bc}{b+d}$.\n" +
        label(
          "Use the same quantity and price units for both curves.",
          "两条曲线须采用相同的数量和价格单位。",
        ),
      refs,
    };
  }
  // Avoid carrying worked answers into an unmarked handout. A selected
  // page lacking a general relation cannot support an invented formula.
  const ref = refs.find(
    ({ excerpt }) =>
      /[=＝]|(?:equals|等于)/iu.test(excerpt) &&
      !/[?？]|\b(?:answer|solution|sample|example|worked|incorrect)\b|答案|解析|例题|错误|[=＝]\s*[-+−]?\d/iu.test(
        excerpt,
      ) &&
      !/[=+*/−-]\s*$/u.test(excerpt),
  );
  if (!ref) return;
  return {
    kind: "formula",
    name: /[=$<>+−]/u.test(name) ? label("Source formula", "资料原式") : name,
    detail: ref.excerpt,
    refs: [ref],
  };
}
