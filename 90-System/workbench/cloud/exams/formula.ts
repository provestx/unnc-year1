import { examLanguage } from "../../lib/exams/language";
import type { Chapter } from "../../lib/exams/contract";

type Entry = Chapter["index"][number];

// Model-authored equations are proposals, not evidence. A recognised
// definition determines the whole display (including signs and units).
// Other formulas are shown in the original notation of the cited source.
export function groundedFormula(
  item: Entry,
  language: string,
  guide = false,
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
  // A point-slope formula mentions slope but teaches a different result.
  // Require the actual identity in the selected source before rebuilding it.
  const compact = source.replace(/[\s_{}$]/gu, "").replace(/−/gu, "-");
  if (
    /y=mx\+c/iu.test(compact) &&
    /c=y1-mx1/iu.test(compact) &&
    /intercept|equation|point.slope|截距|方程/iu.test(name)
  ) {
    return {
      kind: "formula",
      name: label("Line and intercept", "直线方程与纵截距"),
      detail:
        "$y=mx+c$, $c=y_1-mx_1$.\n" +
        label(
          "For a line through $(x_1,y_1)$ with finite slope $m$, $c$ is the output at $x=0$.",
          "已知直线过点 $(x_1,y_1)$，且斜率 $m$ 存在。纵截距 $c$ 为 $x=0$ 时的函数值。",
        ),
      refs,
    };
  }
  if (
    /complet(?:ed?|ing)[- ](?:the )?square|vertex|配方|顶点/iu.test(name) &&
    /a\(x-h\)\^?2\+k|h=-b\/\(2a\)|completing the square|配方/iu.test(
      source.replace(/−/gu, "-"),
    )
  ) {
    const vertex = /vertex|顶点/iu.test(name);
    return {
      kind: "formula",
      name: vertex
        ? label("Vertex", "顶点")
        : label("Completing the square", "配方法"),
      detail:
        (vertex
          ? "$h=-\\frac{b}{2a}$, $k=f(h)$."
          : "$f(x)=ax^2+bx+c=a(x-h)^2+k$.") +
        "\n" +
        (vertex
          ? label(
              "For $f(x)=ax^2+bx+c$ with $a\\ne0$, the vertex is $(h,k)$.",
              "对二次函数 $f(x)=ax^2+bx+c$，当 $a\\ne0$ 时，顶点为 $(h,k)$。",
            )
          : label(
              "With $a\\ne0$, use $h=-\\frac{b}{2a}$ and $k=f(h)$. The vertex is a maximum for $a<0$ and a minimum for $a>0$.",
              "当 $a\\ne0$ 时，取 $h=-\\frac{b}{2a}$，$k=f(h)$。若 $a<0$ 则顶点为最高点，若 $a>0$ 则为最低点。",
            )),
      refs,
    };
  }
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
  // Lines within a cited definition can be split at a source fragment
  // boundary. Use the complete supported identity or omit an unfinished
  // fragment, never label the first half of a sentence as a formula.
  if (
    guide &&
    /均衡|出清|供给的交点|equilibrium|market clearing/iu.test(name) &&
    /Qd=Qs/iu.test(detail.replace(/[\s_{}]/gu, "")) &&
    /(?:market clears where|equilibrium when)\s+quantity demanded equals quantity supplied\b/iu.test(
      source,
    ) &&
    refs.every((r) => r.source === refs[0].source && r.page === refs[0].page)
  )
    return {
      kind: "formula",
      name: label("Market clearing", "市场出清"),
      detail:
        "$Q_d(P^*)=Q_s(P^*)=Q^*$ " +
        label(
          "at the competitive equilibrium price.",
          "在竞争均衡价格下，需求量与供给量相等。",
        ),
      refs,
    };
  // Avoid carrying worked answers into an unmarked handout. A selected
  // page lacking a general relation cannot support an invented formula.
  const ref = refs.find(
    ({ excerpt }) =>
      /[=＝]|(?:equals|等于)/iu.test(excerpt) &&
      !/[?？]|\b(?:answer|solution|sample|example|worked|incorrect)\b|答案|解析|例题|错误|[=＝]\s*[-+−]?\d/iu.test(
        excerpt,
      ) &&
      !/(?:[=+*/−-]|\b(?:gives?|yields?|where|equals|with|and))\s*$/iu.test(
        excerpt,
      ),
  );
  if (
    !ref ||
    (guide && /\bequals\s+(?:quantity|price|the|a|an)\s*$/iu.test(ref.excerpt))
  )
    return;
  return {
    kind: "formula",
    name: /[=$<>+−]/u.test(name) ? label("Source formula", "资料原式") : name,
    detail: ref.excerpt,
    refs: [ref],
  };
}
