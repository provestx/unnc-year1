import { examLanguage } from "../../lib/exams/language";
import { z } from "zod";
import { sectionParts, type Plan } from "../../lib/exams/contract";
import { ref } from "./citations";

// The model chooses the situation, parameters, goals and evidence. This
// small language has no free-form operators, answer or answer-index field.
// The numbers visible in every edition come from a single calculation.
const integer = z.number().int().min(-1000).max(1000);
const recipe = z
  .object({
    topic: z.string().trim().min(1).max(140),
    stem: z.string().trim().max(3000).optional(),
    refs: z.array(ref).min(1).max(8),
    model: z
      .object({
        type: z.enum(["lines", "market", "line", "quadratic"]),
        values: z.union([
          z.tuple([integer, integer, integer, integer]),
          z.tuple([integer, integer, integer]),
        ]),
        targets: z
          .array(
            z.enum([
              "intersection",
              "price",
              "quantity",
              "equilibrium",
              "shortage",
              "slope",
              "equation",
              "vertex",
              "span",
            ]),
          )
          .min(1)
          .max(3),
        cap: integer.optional(),
      })
      .strict(),
  })
  .strict();
const invalid = (): never => {
  throw Error("Unsupported numerical model");
};
export function fraction(n: number, d: number) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || !d)
    return invalid();
  let x = Math.abs(n),
    y = Math.abs(d);
  while (y) [x, y] = [y, x % y];
  n = (d < 0 ? -n : n) / x;
  d = Math.abs(d) / x;
  return d === 1 ? String(n) : n + "/" + d;
}
const plus = (n: number) => (n < 0 ? String(n) : "+" + n);
const line = (m: number, b: number) => m + "x" + plus(b);
type Result = {
  ask: string;
  answers: (delta: number) => string;
  verify: (delta: number) => string;
  steps: string[];
  review: string;
};
export function compileQuestion(
  raw: unknown,
  plan: Plan,
  section: Plan["sections"][number] | undefined,
) {
  if (!raw || typeof raw !== "object" || !("model" in raw)) return raw;
  const { topic, stem: description, refs, model } = recipe.parse(raw);
  // Only the compiler supplies the data. Drop an entire factual sentence
  // rather than leave a contradictory condition or unit after cutting a formula.
  const first = description?.split(/(?<=[.!?。！？])\s+/u, 1)[0] ?? "";
  const stem =
    first.length <= 500 &&
    !/[\p{N}=$<>?？]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|maximum|minimum|ceiling|increase|decrease|demand|supply|slope|intercept|answer|solve|find|calculate|select)\b|[零一二三四五六七八九十百千万]|供给|需求|限价|斜率|顶点/iu.test(
      first,
    )
      ? first
      : "";
  const {
    type,
    targets: requested,
    values: [a, b, c, radius],
    cap,
  } = model;
  const choice = section?.choice;
  // A vertex is fixed by a, b and c. The fourth parameter only specifies
  // the plotted range, which is not shown or asked for in a vertex choice.
  const d =
    radius ??
    (choice &&
    type === "quadratic" &&
    requested.length === 1 &&
    requested[0] === "vertex"
      ? 1
      : invalid());
  let targets = requested;
  // A slope-intercept equation determines both requested values. Only
  // fold this exact pair for a single choice. Written parts stay separate.
  const slopeAndEquation =
    choice &&
    type === "line" &&
    requested.length === 2 &&
    requested.includes("slope") &&
    requested.includes("equation");
  if (slopeAndEquation) targets = ["equation"];
  // In a single-choice market task the pair already contains its price
  // and quantity. Equilibrium can also be a prerequisite for testing a cap,
  // but the latter needs explicit support from the confirmed topic.
  if (
    choice &&
    type === "market" &&
    requested.includes("equilibrium") &&
    new Set(requested).size === requested.length &&
    requested.length > 1
  ) {
    if (
      requested.every(
        (t) => t === "price" || t === "quantity" || t === "equilibrium",
      )
    ) {
      targets = ["equilibrium"];
    } else if (
      requested.length === 2 &&
      requested.includes("shortage") &&
      cap !== undefined &&
      /ceiling|shortage|excess demand|价格上限|短缺|超额需求/iu.test(topic)
    ) {
      targets = ["shortage"];
    }
  }
  if (
    new Set(targets).size !== targets.length ||
    (choice && targets.length !== 1)
  )
    invalid();
  const marks = section
    ? (sectionParts(section) ?? [section.marks])
    : targets.map(() => 3);
  if (marks.length !== targets.length) invalid();
  const language = examLanguage(plan.language);
  const englishOnly = language === "en";
  const chineseOnly = language === "zh";
  const local = (en: string, zh: string) => (chineseOnly ? zh : en);
  const both = (en: string, zh: string) =>
    englishOnly ? en : chineseOnly ? zh : en + "\n" + zh;
  const tasks: Partial<Record<(typeof targets)[number], Result>> = {};
  let givens: string;
  const curves: { name: string; xs: number[]; ys: number[] }[] = [];
  function curve(name: string, xs: number[], f: (x: number) => number) {
    curves.push({ name, xs, ys: xs.map(f) });
  }
  if (type === "lines" || type === "market") {
    const market = type === "market";
    if (market && !(a > c && c >= 0 && b > 0 && d > 0)) invalid();
    const n = market ? a - c : d - b,
      den = market ? b + d : a - c;
    if (!den) invalid();
    const out = market ? a * den - b * n : a * n + b * den;
    const X = fraction(n, den),
      Y = fraction(out, den);
    const u = market ? "Q" : "x",
      v = market ? "P" : "y";
    const demand = a + "-" + (b === 1 ? "" : b) + "Q";
    const supply = (c ? c + "+" : "") + (d === 1 ? "" : d) + "Q";
    const one = market ? demand : line(a, b),
      two = market ? supply : line(c, d);
    const first = market ? local("Demand", "需求") : "A",
      second = market ? local("Supply", "供给") : "B";
    givens =
      first +
      " $" +
      v +
      "=" +
      one +
      "$, " +
      second +
      " $" +
      v +
      "=" +
      two +
      "$.";
    const steps = [
      both("Equate the two outputs.", "令两式的输出相等。") +
        " $" +
        one +
        "=" +
        two +
        "$.",
      both("Collect terms and divide.", "移项并除以系数。") +
        " $" +
        den +
        u +
        "=" +
        n +
        "$, $" +
        u +
        "=" +
        X +
        "$.",
      both(
        "Substitute into both equations. The outputs agree.",
        "代回两式，所得数值一致。",
      ) +
        " $" +
        v +
        "=" +
        Y +
        "$.",
    ];
    const review = both(
      "Check both equations and the order of the coordinates.",
      "将结果代回两式，核对坐标顺序。",
    );
    const compare = (i: number) => {
      const gap = (market ? -den : den) * i;
      return (
        (market
          ? both(
              "At this quantity, the gap between demand and supply prices is",
              "在该数量下，需求价格与供给价格之差为",
            )
          : both(
              "At this input, the difference between the two outputs is",
              "代入该横坐标，两式的输出之差为",
            )) +
        " $" +
        gap +
        "$."
      );
    };
    const pair: Result = {
      verify: compare,
      ask: market
        ? local("Find the market equilibrium (Q, P).", "求市场均衡点 (Q, P)。")
        : local(
            "Find the intersection (x, y) of A and B.",
            "求 A 和 B 的交点 (x, y)。",
          ),
      answers: (i) => "$(" + fraction(n + i * den, den) + "," + Y + ")$",
      steps,
      review,
    };
    if (!market) {
      tasks.intersection = pair;
      const xs = [Math.floor(n / den) - 3, Math.ceil(n / den) + 3];
      curve(first, xs, (x) => a * x + b);
      curve(second, xs, (x) => c * x + d);
    } else {
      tasks.equilibrium = pair;
      tasks.price = {
        ...pair,
        verify: (i) =>
          both("At this price, excess demand is", "该价格下的超额需求为") +
          " $" +
          fraction(-i * den, b * d) +
          "$.",
        ask: local("Find the equilibrium price.", "求均衡价格。"),
        answers: (i) => "$" + fraction(out + i * den, den) + "$",
      };
      tasks.quantity = {
        ...pair,
        ask: local("Find the equilibrium quantity.", "求均衡数量。"),
        answers: (i) => "$" + fraction(n + i * den, den) + "$",
      };
      const xs = [0, a / b];
      curve(first, xs, (x) => a - b * x);
      curve(second, [0, Math.min(a / b, (2 * n) / den)], (x) => c + d * x);
      if (cap !== undefined && targets.includes("shortage")) {
        if (cap < c || cap * den >= out) invalid();
        const wanted = a - cap,
          offered = cap - c;
        const delta = wanted * d - offered * b,
          scale = b * d;
        const shortage = fraction(delta, scale);
        tasks.shortage = {
          ask: local(
            "At a price ceiling of " +
              cap +
              (choice
                ? ", what is the shortage?"
                : ", calculate the shortage and explain the effect on trade."),
            "在价格上限为 " +
              cap +
              (choice
                ? " 时，短缺量是多少？"
                : " 时，求短缺量并解释对交易的影响。"),
          ),
          verify: (i) =>
            both("Adding this to supply gives", "供给量加上该数得到") +
            " $" +
            fraction(wanted + i * b, b) +
            "$. " +
            both("Demand is", "需求量为") +
            " $" +
            fraction(wanted, b) +
            "$.",
          answers: (i) => "$" + fraction(delta + i * scale, scale) + "$",
          steps: [
            both(
              "At the ceiling, solve the demand equation for quantity.",
              "把上限价格代入需求曲线。",
            ) +
              " $Q_d=(" +
              a +
              "-" +
              cap +
              ")/" +
              b +
              "=" +
              fraction(wanted, b) +
              "$.",
            both("Repeat for supply.", "同理代入供给曲线。") +
              " $Q_s=(" +
              cap +
              "-" +
              c +
              ")/" +
              d +
              "=" +
              fraction(offered, d) +
              "$.",
            both(
              "Demand exceeds supply. Sales cannot exceed quantity supplied.",
              "需求超过供给，交易量受供给限制。",
            ) +
              " $Q_d-Q_s=" +
              shortage +
              "$.",
          ],
          review: both(
            "Subtract supply from demand at the same controlled price.",
            "在同一限价下，用需求量减去供给量。",
          ),
        };
        curve(local("Ceiling", "价格上限"), xs, () => cap);
      }
    }
  } else if (type === "line") {
    if (a >= c || b === d) invalid();
    const m = fraction(d - b, c - a),
      k = b * c - d * a;
    givens =
      local("A straight line passes through ", "直线经过 ") +
      "$(" +
      a +
      "," +
      b +
      ")$, $(" +
      c +
      "," +
      d +
      ")$.";
    const base =
      both(
        "Divide the change in output by the change in input.",
        "用纵坐标变化量除以横坐标变化量。",
      ) +
      " $m=(" +
      d +
      "-(" +
      b +
      "))/(" +
      c +
      "-(" +
      a +
      "))=" +
      m +
      "$.";
    tasks.slope = {
      verify: (i) =>
        both(
          "This slope implies a vertical change of",
          "该斜率对应的纵坐标变化量为",
        ) +
        " $" +
        (d - b + i * (c - a)) +
        "$. " +
        both("The actual change is", "实际变化量为") +
        " $" +
        (d - b) +
        "$.",
      ask: local("What is the signed slope?", "有符号斜率是多少？"),
      answers: (i) => "$" + fraction(d - b + i * (c - a), c - a) + "$",
      steps: [
        base,
        both("Check the vertical change.", "核对纵坐标变化量。") +
          " $(" +
          m +
          ")(" +
          c +
          "-(" +
          a +
          "))=" +
          (d - b) +
          "$.",
      ],
      review: both(
        "Keep the same point order in both differences.",
        "分子和分母使用相同的点序。",
      ),
    };
    tasks.equation = {
      verify: (i) =>
        both("Substitute the second input.", "代入第二个点的横坐标。") +
        " $x=" +
        c +
        ", y=" +
        (d + i) +
        "$. " +
        both("The point requires", "题设要求") +
        " $y=" +
        d +
        "$.",
      ask: slopeAndEquation
        ? local(
            "Find the slope and select the equation that passes through both points.",
            "求斜率，并选出经过这两点的直线方程。",
          )
        : local("Determine the equation of the line.", "写出直线方程。"),
      answers: (i) =>
        "$y=(" + m + ")x+(" + fraction(k + i * (c - a), c - a) + ")$",
      steps: [
        base,
        both(
          "Use the first point to find the intercept.",
          "代入第一个点求截距。",
        ) +
          " $b=" +
          b +
          "-(" +
          m +
          ")(" +
          a +
          ")=" +
          fraction(k, c - a) +
          "$.",
        both("Verify the second point.", "代入第二个点验算。") +
          " $(" +
          m +
          ")(" +
          c +
          ")+(" +
          fraction(k, c - a) +
          ")=" +
          d +
          "$.",
      ],
      review: tasks.slope.review,
    };
    curve("y", [a, c], (x) => (x === a ? b : d));
  } else {
    if (
      !a ||
      d <= 0 ||
      Math.max(Math.abs(a), Math.abs(b), Math.abs(c), d) > 100
    )
      invalid();
    givens =
      "$y=" + a + "x^2" + plus(-2 * a * b) + "x" + plus(a * b * b + c) + "$.";
    const square = "$y=" + a + "(x" + plus(-b) + ")^2" + plus(c) + "$";
    tasks.vertex = {
      ask: local(
        choice
          ? "Which point is the vertex?"
          : "Find the vertex and identify the type of extremum.",
        choice ? "哪个点是顶点？" : "求顶点并判断极值类型。",
      ),
      verify: (i) =>
        both(
          "At the vertex the squared term must vanish.",
          "顶点处的平方项应为零。",
        ) +
        " $(x" +
        plus(-b) +
        ")^2=" +
        i * i +
        "$.",
      answers: (i) => "$(" + (b + i) + "," + c + ")$",
      steps: [
        both("Complete the square.", "配方。") + " " + square + ".",
        both("The square vanishes at the vertex.", "顶点处的平方项为零。") +
          " $x=" +
          b +
          "$, $y=" +
          c +
          "$.",
        a < 0
          ? both(
              "The leading coefficient is negative, so this is a maximum.",
              "二次项系数为负，取得最大值。",
            )
          : both(
              "The leading coefficient is positive, so this is a minimum.",
              "二次项系数为正，取得最小值。",
            ),
      ],
      review: both(
        "Do not exchange the input and output.",
        "区分取得极值的位置与极值本身。",
      ),
    };
    const bound = a * d * d + c;
    tasks.span = {
      ask:
        local(
          "Find the length of the interval where ",
          "求满足该条件的区间长度，",
        ) +
        "$y" +
        (a < 0 ? "\\ge " : "\\le ") +
        bound +
        "$.",
      verify: (i) =>
        both(
          "Starting at the left endpoint gives a right endpoint of",
          "从左端点加上此长度，所得右端点为",
        ) +
        " $" +
        (b + d + i) +
        "$. " +
        both("The boundary is", "实际边界为") +
        " $" +
        (b + d) +
        "$.",
      answers: (i) => "$" + (2 * d + i) + "$",
      steps: [
        both(
          "Complete the square and isolate the squared term.",
          "配方并分离平方项。",
        ) +
          " " +
          square +
          ", $(x" +
          plus(-b) +
          ")^2\\le " +
          d * d +
          "$.",
        both("Include both endpoints.", "取左右两个端点。") +
          " $[" +
          (b - d) +
          "," +
          (b + d) +
          "]$.",
        both("Subtract the left endpoint from the right.", "右端点减左端点。") +
          " $" +
          (b + d) +
          "-(" +
          (b - d) +
          ")=" +
          2 * d +
          "$.",
      ],
      review: both(
        "The radius is only half the span.",
        "单侧距离只是区间长度的一半。",
      ),
    };
    curve(
      "y",
      Array.from({ length: 9 }, (_, j) => b + ((j - 4) * d) / 2),
      (x) => a * (x - b) ** 2 + c,
    );
  }
  const parts = targets.map((target, i) => {
    const task = tasks[target] ?? invalid();
    const count = Math.min(task.steps.length, marks[i]);
    const steps = Array.from({ length: count }, (_, j) => ({
      text: j === count - 1 ? task.steps.slice(j).join("\n") : task.steps[j],
      marks: Math.floor(marks[i] / count) + (j < marks[i] % count ? 1 : 0),
    }));
    return {
      ask: task.ask,
      marks: marks[i],
      answer: task.answers(0),
      steps,
      review: task.review,
    };
  });
  const size = choice ? (section.optionCount ?? 4) : 0;
  const seed = Array.from(stem).reduce(
    (n, ch) => (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0,
    Math.abs(a + 3 * b + 7 * c + 11 * d),
  );
  const correct = (seed % Math.max(1, size)) + 1;
  const task = tasks[targets[0]]!;
  const deltas = Array.from({ length: size }, (_, j) => {
    const rank = (j + 1 - correct + size) % size;
    return (rank % 2 === seed % 2 ? 1 : -1) * Math.ceil(rank / 2);
  });
  const options = deltas.map(task.answers);
  const chart = choice
    ? undefined
    : {
        title: local("Model diagram", "模型示意图"),
        x: type === "market" ? "Q" : "x",
        y: type === "market" ? "P" : "y",
        lines: curves,
        caption: local(
          "Hypothetical data. Use the equations for exact results.",
          "假设数据，精确值以方程为准。",
        ),
      };
  return {
    topic,
    refs,
    stem: [stem, givens].filter(Boolean).join(" "),
    options,
    parts,
    chart,
    strategy: both(
      "Write the governing relation, solve, then substitute into the original model.",
      "先列关系式，求解后代回题目给出的原式。",
    ),
    ...(choice
      ? {
          correct,
          eliminations: options.map((v, i) => v + " " + task.verify(deltas[i])),
        }
      : {}),
  };
}
