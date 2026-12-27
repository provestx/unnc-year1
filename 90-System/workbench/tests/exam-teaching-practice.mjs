import test, { after } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const { teachingPractice, checkLinearChart, splitStudyMath, renderStudyMath } =
  await stage2Api(
    { after },
    {
      additionalExports: [
        'export {teachingPractice} from "./cloud/exams/teaching-practice";',
        'export {checkLinearChart} from "./cloud/exams/linear";',
        'export {splitStudyMath,renderStudyMath} from "./lib/study-math";',
      ].join("\n"),
    },
  );

function example(heading, text, fields = {}) {
  return {
    heading,
    example: text,
    body: "",
    check: "Private answer",
    refs: [],
    ...fields,
  };
}
function read(c, en = true) {
  const before = structuredClone(c),
    guide = teachingPractice(c, en);
  assert.deepEqual(before, c);
  assert.deepEqual(teachingPractice(c, en), guide);
  assert.ok(
    guide.quiz?.prompt && guide.quiz?.answer && guide.quiz?.reason,
    c.heading,
  );
  assert.ok(guide.formula && guide.condition && guide.pitfall);
  assert.doesNotMatch(JSON.stringify(guide), /Private answer/u);
  for (const text of [
    guide.formula,
    guide.condition,
    guide.pitfall,
    ...Object.values(guide.quiz),
  ]) {
    if (en) assert.doesNotMatch(text, /\p{Script=Han}/u);
    for (const piece of splitStudyMath(text)) {
      if (piece.expression)
        assert.ok(renderStudyMath(piece.expression), piece.expression);
      else assert.ok(!piece.raw.includes("$"), piece.raw);
    }
  }
  if (guide.chart) {
    assert.ok(checkLinearChart(c.example, guide.chart));
    assert.ok(guide.chart.lines.length <= 4);
    for (const series of guide.chart.lines) {
      assert.ok(series.points.length >= 2 && series.points.length <= 16);
      series.points.forEach(([x, y], i, values) => {
        assert.ok(Number.isFinite(x) && Number.isFinite(y));
        if (i) assert.ok(values[i - 1][0] < x);
      });
    }
  }
  return guide;
}

test("a shortage may exceed actual sales, including in earlier notes with only two quantities", () => {
  const heading = "Shortage and sales";
  for (const text of [
    "At a binding ceiling $Q_d=40$, $Q_s=10$.",
    "Demand $Q_d=60-2P$, supply $Q_s=2P-10$. A ceiling of 10 applies.",
  ]) {
    const c = example(heading, text);
    const result = read(c, false);
    assert.match(result.pitfall, /40-10=30.*成交量为 \$10\$.*可以大于/u);
    assert.doesNotMatch(result.quiz.prompt, /Q_d=40|Q_s=10/u);
    const [d, s] = [...result.quiz.prompt.matchAll(/Q_[ds]=(\d+)/gu)].map(
      (m) => +m[1],
    );
    assert.equal(result.quiz.answer, `成交 ${s} 单位，短缺 ${d - s} 单位。`);
    assert.ok(result.quiz.reason.includes(`${s}+${d - s}=${d}`));
    assert.match(read(c).pitfall, /can exceed sales/u);
  }
});

test("quantity-only checks never subtract different products, periods or price observations", () => {
  const c = (text) => example("Shortage at a binding price ceiling", text);
  for (const text of [
    "At a binding ceiling $Q_d=40$ boxes are wanted daily and $Q_s=10$ boxes per hour are offered.",
    "$Q_d=40$ kg and $Q_s=10$ tonnes.",
    "$Q_d=40$ units per week, $Q_s=10$ units per hour.",
    "At $P=3$, $Q_d=40$. At $P=5$, $Q_s=10$.",
    "$Q_d=40$ and $Q_s=10$ at different prices.",
    "需求量 $Q_d=40$ 千克，供给量 $Q_s=10$ 吨。",
    "$Q_d-Q_s=30$ and $Q_d=40$.",
    "$Q_d=40 x$, $Q_s=10$.",
  ])
    assert.deepEqual(teachingPractice(c(text), true), {}, text);
  for (const text of [
    "At a binding ceiling $Q_d=40$ and $Q_s=10$.",
    "$Q_s=10$ units per week and $Q_d=40$ units per week.",
    "限价生效时，$Q_d=40$ 单位，$Q_s=10$ 单位。",
  ])
    assert.match(read(c(text)).pitfall, /40-10=30/u, text);
});

test("only complete isolated assignments can establish an example or a plotted line", () => {
  for (const [heading, text] of [
    ["Straight line", "The straight line is $2x-y=3x+2$."],
    ["Straight line", "$-y=3x+1$."],
    ["Straight line", "$2 y=4x+6$."],
    ["Straight line", "$2\\,y=4x+6$."],
    ["Straight line", "x = y=2x+1."],
    ["Straight line", "$y=2x+3!$."],
    ["Straight line", "$y=2x+3,000$."],
    ["Straight line", "Given (0,1), (2,5) and $y=2x+1/2$."],
    ["Quadratic", "The function is $2 f(x)=x^2+3$."],
    ["Quadratic", "$x-y=x^2-3x$."],
    ["Quadratic", "$f(x)=x^2+3 ab$."],
    ["Quadratic", "$f(x)=x^2+2,000$."],
    ["Shortage", "$2 Q_d=40$, $Q_s=10$."],
    ["Market equilibrium", "Demand $-P_d=16-Q$, supply $P_s=Q$."],
    ["Market equilibrium", "Demand $D(P)=20-P$, supply $2 S(P)=P$."],
    ["Market equilibrium", "Demand $P_d=16-Q$ + 2, supply $P_s=Q$."],
    ["Market equilibrium", "Demand $P_d=16-Q$, supply $P_s=Q+3,000$."],
    ...["2 P_c=6", "-P_c=6", "P_c=6x", "P_c=6(2)", "P_c=6,000", "P_c=6/2"].map(
      (cap) => ["Ceiling", "Demand $P_d=16-Q$, supply $P_s=Q$. $" + cap + "$."],
    ),
  ])
    assert.deepEqual(teachingPractice(example(heading, text), true), {}, text);
  for (const text of [
    "The straight line is $y=3x+2$.",
    "The equation is y = 2 + 3x.",
    "直线方程为 $y=3x+2$。",
  ])
    assert.deepEqual(
      read(example("Straight line", text)).chart.lines[0].points,
      [
        [0, 2],
        [2, 8],
      ],
      text,
    );
  const ordinary = read(
    example(
      "Price ceiling",
      "Demand $P_d=16-Q$, supply $P_s=Q$. $P_c=6$. The shortage is $Q_d-Q_s=10-6=4$.",
    ),
  );
  assert.match(ordinary.pitfall, /10-6=4/u);
});

test("binding, equal and nonbinding caps use the original axes and independent quiz values", () => {
  const curves = "Demand $P_d=32-2Q$, supply $P_s=2+Q$.";
  const c = example("Graphing a ceiling", curves + " $P_c=6$.");
  const result = read(c);
  assert.deepEqual(
    result.chart.lines.map((l) => l.points),
    [
      [
        [0, 32],
        [10, 12],
        [13, 6],
        [16, 0],
      ],
      [
        [0, 2],
        [4, 6],
        [10, 12],
        [16, 18],
      ],
      [
        [0, 6],
        [16, 6],
      ],
    ],
  );
  assert.match(result.pitfall, /13-4=9/u);
  assert.match(result.quiz.reason, /Q_d=.*Q_s=/u);
  for (const cap of [12, 14]) {
    const idle = read(example("Ceiling", curves + ` $P_c=${cap}$.`));
    assert.match(idle.pitfall, /no shortage/u);
    assert.match(idle.quiz.answer, /^No\./u);
    assert.doesNotMatch(idle.quiz.prompt, /P_d=32-/u);
  }
  const both = read(
    example(
      "Price ceilings",
      curves + " $P_c=7$ and $P_c=15$.\n两种价格上限 $P_c=7$ 和 $P_c=15$。",
    ),
    false,
  );
  assert.equal(both.chart.lines.length, 4);
  assert.match(both.pitfall, /P_c=7.*12\.5-5=7\.5/u);
  assert.match(both.quiz.answer, /不会/u);
  assert.equal(read({ ...c, chart: result.chart }).chart, undefined);
});

test("ordinary clearing, horizontal graph reading and independent calculations are distinct", () => {
  const eq = read(
    example("Market equilibrium", "Demand $P=22-2Q$ and supply $P=4+Q$."),
  );
  const graph = read(
    example(
      "Reading a graph",
      "Demand passes through (0,22), (6,10), (11,0); supply passes through (0,4), (6,10), (11,15). At a price of 8, read across.",
      { body: "Straight lines with quantity horizontal and price vertical." },
    ),
  );
  assert.deepEqual(graph.chart.lines[0].points, [
    [0, 22],
    [6, 10],
    [11, 0],
  ]);
  assert.deepEqual(graph.chart.lines[2].points, [
    [0, 8],
    [11, 8],
  ]);
  assert.notEqual(eq.quiz.prompt, graph.quiz.prompt);
  const [, a, c] = /P_d=(\d+)-Q.*P_s=(\d+)\+Q/u.exec(eq.quiz.prompt);
  const q = (+a - +c) / 2,
    p = +c + q;
  assert.notEqual(q, 6);
  assert.equal(eq.quiz.answer, `$Q^*=${q}$, $P^*=${p}$`);
  assert.ok(eq.quiz.reason.includes(`${a}-${q}=${p}`));
  assert.match(graph.quiz.answer, /Excess supply/u);
});

test("a unique straight line yields an exact signed slope, substitution and original plot", () => {
  const text =
    "The straight line through (3,2) and (-1,10) has equation $y=8-2x$.\n直线经过 (-1,10) 和 (3,2)。";
  const eq = read(example("Line equation", text)),
    slope = read(example("Slope", text), false);
  assert.deepEqual(eq.chart.lines[0].points, [
    [-1, 10],
    [3, 2],
  ]);
  assert.notEqual(eq.quiz.prompt, slope.quiz.prompt);
  for (const { quiz } of [eq, slope]) {
    const [[x, y], [u, v]] = [
      ...quiz.prompt.matchAll(/\((-?\d+),(-?\d+)\)/gu),
    ].map((m) => [+m[1], +m[2]]);
    const m = (v - y) / (u - x),
      b = y - m * x;
    assert.ok(quiz.answer.includes(`m=${m}`));
    if (quiz === eq.quiz) assert.ok(quiz.answer.includes(`y=${m}x+${b}`));
    assert.equal(m * u + b, v);
  }
  assert.deepEqual(
    read(example("直线方程", "已知 $y=3x-1$。"), false).chart.lines[0].points,
    [
      [0, -1],
      [2, 5],
    ],
  );
});

test("ambiguous, contradictory or unsupported examples never manufacture facts", () => {
  for (const [heading, text] of [
    ["Market equilibrium", "Demand $Q_d=60-P$."],
    ["Market equilibrium", "Demand $Q_d=60-P$, $Q_d=30-P$, supply $Q_s=2P$."],
    ["Market equilibrium", "Demand $P_d=16-Q$, supply $P_s=Q$. $P^*=9$."],
    [
      "Price ceiling",
      "Demand $P_d=40-Q$, supply $P_s=4+Q$. A tax applies. $P_c=8$.",
    ],
    ["Price ceiling", "Demand $P_d=40-Q$, supply $P_s=4+Q$. $P_c=1$."],
    ["Price ceiling", "Demand $P_d=40-Q$, supply $P_s=4+Q$. $P_c=8/3$."],
    ["Shortage", "$Q_d=40$, $Q_d=30$, $Q_s=10$."],
    ["Slope", "A line through (1,4) and (1,5)."],
    ["Slope", "Three points (1,2), (2,3), (3,8)."],
    ["Slope", "A line through (1,4) and (2,5) with $y=3x+1$."],
    ["Quadratic", "Parabola through (1,1), (2,4)."],
    ["Quadratic", "Consider $y=x^2$ and $y=2x^2$."],
    ["Unrelated", "Read 3 books and 4 pages."],
  ])
    assert.deepEqual(teachingPractice(example(heading, text), true), {}, text);
});

test("vertex and expanded forms lead to separate input/value checks on the real line and a restricted interval", () => {
  for (const [expression, expected] of [
    ["$f(x)=9-(x-3)^2$ on $[0,6]$.", "maximum"],
    ["$y=(x-4)^2+6$ for $2\\le x\\le 3$.", "minimum"],
  ]) {
    const { quiz } = read(example("Quadratic optimisation", expression));
    assert.ok(quiz.prompt.includes(expected));
    const [, sign, h, k, l, r] =
      /f\(x\)=(-?)\(x-(\d+)\)\^2\+(\d+).*?\$(\d+)\\le x\\le (\d+)/u.exec(
        quiz.prompt,
      );
    const evaluate = (x) => (sign ? -1 : 1) * (x - h) ** 2 + Number(k);
    assert.ok(+h < +l && +l < +r);
    assert.equal(quiz.answer, "$x=" + l + "$, $f(x)=" + evaluate(l) + "$");
    assert.ok(quiz.reason.includes("f(" + r + ")=" + evaluate(r)));
  }
  const full = read(example("二次函数最值", "已知 $y=2x^2-8x+12$。"), false);
  assert.match(full.quiz.reason, /开口向上/u);
  assert.match(full.quiz.prompt, /最小值/u);
  assert.doesNotMatch(full.quiz.reason, /端点/u);
});

test("a full straight-line domain includes the illustrated input and both endpoints", () => {
  const text =
    "可行范围 $0\\le x\\le 8$，$x=0$ 得 $y=4$，$x=4$ 得 $y=16$。方程为 $y=3x+4$，在 $0\\le x\\le 8$ 内成立。";
  const guide = read(example("斜率的含义", text), false);
  assert.deepEqual(guide.chart.lines[0].points, [
    [0, 4],
    [4, 16],
    [8, 28],
  ]);
  for (const other of [text.replace("8", "10"), text.replaceAll("\\le", "<")])
    assert.equal(
      teachingPractice(example("斜率的含义", other), false).chart,
      undefined,
    );
});
