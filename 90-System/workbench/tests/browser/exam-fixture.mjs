// Hand-written, disposable training data. Only native-worker-runtime imports this.
export const lesson =
  "Opportunity cost is the value of the next best alternative forgone. A linear production frontier has a constant slope. Slope is the change in vertical output divided by the corresponding change in horizontal output. Show all calculations. For a chart of kites against lamps, use the absolute slope to calculate the cost of one more lamp. Sample test: 30 minutes, 1 two-mark multiple choice question and 1 six-mark analysis. Exclude trade policy.";
let invalidChoices = 0;
let marketCorrections = 0;
let merged = 0;
let mixedAttempts = 0;
let partialRepairs = 0;
let chapterRepairs = 0;
let translations = 0;
let englishChapter = false;
export async function examResponse({
  pages: inputs,
  mode,
  unit,
  plan,
  snippets,
  repair,
}) {
  if (snippets) {
    if (
      inputs ||
      plan ||
      unit ||
      JSON.stringify(snippets) !== '["Measure the [[1]] kites forgone."]'
    )
      throw Error("Only the missing translation may be requested");
    const results = [
      "计算放弃的 [[1]] 只风筝，另加９９９。",
      "计算获得的 [[1]] 只风筝。",
      "计算放弃的 [[1]] 只风筝。",
    ];
    return { translations: [results[translations++]] };
  }
  const pages = inputs.map((p) => ({
    ...p,
    text: Object.values(p.lines).join(""),
  }));
  if (
    !unit &&
    mode === "mock" &&
    pages.length === 6 &&
    pages[0].text.startsWith("Synthetic specimen.")
  ) {
    const topic = "Linear models";
    return {
      plan: {
        topics: [topic],
        excluded: "Integration",
        unknown: "",
        language: "English",
        difficulty: "基础",
        minutes: 25,
        rules: [],
        sections: [
          {
            type: "Single answer",
            level: "foundation",
            choice: true,
            count: 2,
            marks: 2,
            instructions: "Choose one answer.",
          },
          {
            type: "Structured",
            level: "standard",
            choice: false,
            count: 1,
            marks: 8,
            instructions: "Show both steps.",
          },
        ],
      },
      evidence: [
        {
          topic,
          ref: {
            source: 2,
            page: 2,
            excerpt: "Case 150: slope 2 with an intercept of 150. 最后一行。",
          },
        },
      ],
    };
  }
  const market =
    mode === "mock" &&
    pages.length === 3 &&
    pages[1].text.includes("Market demand is Qd=36-P");
  const topics = market
    ? ["Market equilibrium", "Price ceilings"]
    : ["Opportunity cost · 机会成本", "Production frontier · 生产边界"];
  const ref = market
    ? { source: 1, page: 2, line: 2 }
    : { source: 1, page: 1, line: 1 };
  const slope = market
    ? { source: 1, page: 3, line: 3 }
    : { source: 1, page: 1, line: 2 };
  if (!unit)
    return {
      plan: {
        topics,
        excluded: "Trade policy · 贸易政策",
        unknown: "样题未指定难度，建议先按基础与进阶分配。",
        language: "英文题目，中英双语解析与讲义",
        difficulty: "基础与应用",
        rules: mode === "mock" ? ["Show all calculations."] : [],
        minutes: mode === "mock" ? 30 : 0,
        sections:
          mode === "mock"
            ? [
                {
                  type: "Multiple choice",
                  level: "foundation",
                  choice: true,
                  count: 1,
                  marks: 2,
                  instructions: "Choose one answer.",
                },
                {
                  type: "Analysis",
                  level: "standard",
                  choice: false,
                  count: 1,
                  marks: 6,
                  instructions: "Show both steps.",
                },
              ]
            : [],
      },
      evidence: topics.map((topic, i) => ({ topic, ref: i ? slope : ref })),
    };
  if (!market && pages[0].text !== lesson)
    throw Error("Unexpected synthetic lecture");
  if (unit.book === 2) await new Promise((r) => setTimeout(r, 900));
  if (mode === "mock" && /^同一市场 [123]$/u.test(plan.difficulty)) {
    const { marketPair, shortageAsks } =
      await import("../fixtures/market-choices.mjs");
    const index = Number(plan.difficulty.at(-1)) - 1;
    const ask = shortageAsks[index];
    const { price, shortage, missing } = marketPair(ask);
    // One missing option is corrected once. The two clean variants should
    // complete without any correction call.
    if (!repair)
      return { questions: [price, index === 1 ? missing : shortage] };
    if (
      index !== 1 ||
      JSON.stringify(unit.indices) !== "[1]" ||
      repair.locked?.[0]?.stem !== shortage.stem ||
      repair.locked[0].parts[0].ask !== ask
    )
      throw Error("Unexpected market correction");
    return { questions: [shortage] };
  }
  if (mode === "mock" && plan.difficulty === "单选复算") {
    const { first, second, old, stem } =
      await import("../fixtures/market-choices.mjs");
    if (!repair) return { questions: [first, old] };
    if (
      JSON.stringify(unit.indices) !== "[1]" ||
      repair.locked?.[0]?.stem !== stem ||
      repair.locked[0].parts[0].ask !== old.parts[0].ask ||
      JSON.stringify(repair).includes(first.parts[0].answer)
    )
      throw Error("Expected only the original Q2 givens");
    // One failed automatic repair. Only an explicit retry may proceed.
    return {
      questions: [
        marketCorrections++
          ? {
              ...second,
              strategy: "熟练时约 1 至 2 分钟。先看限价，再检查方向。",
            }
          : old,
      ],
    };
  }
  const rate = unit.book + 1;
  const chart = {
    title: "Production possibilities",
    caption:
      "Daily capacity at full employment. Each point denotes one feasible production mix.",
    x: "Lamps per day",
    y: "Kites per day",
    lines: [
      {
        name: "Frontier",
        xs: [0, 2, 4, 6],
        ys: [6 * rate, 4 * rate, 2 * rate, 0],
      },
    ],
  };
  const choice = {
    stem:
      unit.book === 2
        ? "A craft fair offers a switch from producing 9 kites to producing 3 lamps."
        : "A workshop can exchange one lamp for " +
          rate +
          " kites at a constant rate.",
    options: ["1 kite", rate + " kites", rate * 2 + " kites"],
    correct: 2,
    eliminations: [
      "One is the increase in lamps. 混淆了两种产品。",
      "The cost is the number of kites lost per lamp. 按每盏灯计算。",
      "This is the cost for two lamps. 数量多算了一倍。",
    ],
    strategy: "先找出放弃的产品，再把损失量除以新增灯数，最后核对单位。",
    parts: [
      {
        ask: "What is the opportunity cost of one lamp?",
        answer: rate + " kites",
        marks: 2,
        steps: [
          {
            text: "Measure what is forgone. 放弃的风筝数量为 " + rate + "。",
            marks: 2,
          },
        ],
        review:
          "Count the alternative forgone, not the output gained. 注意比较方向。",
      },
    ],
    refs: [ref],
  };
  const written = {
    stem:
      unit.book === 2
        ? "A school plans its festival output using the daily capacity limits below."
        : "A studio uses all its resources on the frontier shown in Figure " +
          unit.book +
          ".",
    strategy: "确认坐标轴的单位。先计算斜率，再用两点产量差检验结果。",
    options: [],
    chart,
    refs: [slope],
    parts: [
      {
        ask: "Find the slope of this frontier.",
        marks: 3,
        answer: "$m=-" + rate + "$",
        steps: [
          { text: "Read both intercepts. 取两端截距。", marks: 1 },
          {
            text: "$m=\\frac{0-" + rate * 6 + "}{6-0}=-" + rate + "$",
            marks: 2,
          },
        ],
        review:
          "Keep the order of the points consistent. 分子分母需保持相同方向。",
      },
      {
        ask: "Sketch the frontier. Mark a two-lamp increase from zero and interpret the trade-off.",
        marks: 3,
        answer:
          "The studio gives up " +
          rate * 2 +
          " kites. 少生产 " +
          rate * 2 +
          " 只风筝。",
        steps: [
          {
            text: "Draw the segment joining the intercepts and mark the point at two lamps. 标明两盏灯处的产量。",
            marks: 1,
          },
          { text: "$2\\times" + rate + "=" + rate * 2 + "$ kites", marks: 2 },
        ],
        review: "State the units. 不要忽略单位。",
      },
    ],
  };
  if (mode === "mock") {
    choice.topic = topics[0];
    written.topic = topics[1];
    if (market && plan.difficulty === "混合断点") {
      if (unit.section === 0) {
        if (mixedAttempts || unit.size !== 2)
          throw Error("Do not regenerate the retained section");
        return {
          questions: [
            {
              topic: topics[0],
              refs: [ref],
              model: {
                type: "market",
                values: [42, 3, 6, 3],
                targets: ["equilibrium"],
              },
            },
            {
              topic: topics[1],
              refs: [{ source: 1, page: 2, line: 3 }],
              model: {
                type: "market",
                values: [30, 2, 6, 2],
                targets: ["shortage"],
                cap: 10,
              },
            },
          ],
        };
      }
      const attempt = ++mixedAttempts;
      if (attempt === 3) return '{"questions":[';
      if (attempt <= 2) {
        const parts = [
          {
            ask: "Find the equilibrium quantity.",
            answer: "$9$",
            marks: 2,
            steps: [
              { text: "Equate demand and supply. 令需求等于供给。", marks: 1 },
              { text: "$Q=\\frac{36}$", marks: 1 },
            ],
            review: "Check the denominator. 核对分母。",
          },
          {
            ask: "Find the equilibrium price.",
            answer: "$22$",
            marks: 2,
            steps: [
              {
                text: "Substitute $Q=9$ into supply. 将均衡量代回供给函数。",
                marks: 2,
              },
            ],
            review: "Use the same quantity. 保持数量不变。",
          },
          {
            ask: "At a ceiling of 16, determine the shortage.",
            answer: "$6$",
            marks: 4,
            steps: [
              {
                text: "Subtract supply from demand. 需求量减供给量。$12-6=6$",
                marks: 4,
              },
            ],
            review: "Keep the order. 注意相减顺序。",
          },
        ];
        return {
          questions: [
            {
              topic: topics[1],
              refs: [slope],
              stem: "Demand $P=40-2Q$, supply $P=4+2Q$.",
              options: [],
              parts,
              strategy: "先求均衡，再核对限价下供需数量之差。",
            },
          ],
        };
      }
      // A completed sample must not depend on authorising unverified answers.
      return {
        questions: [
          {
            topic: topics[1],
            refs: [attempt === 4 ? { ...slope, line: 999 } : slope],
            model: {
              type: "market",
              values: [40, 2, 4, 2],
              targets: ["quantity", "price", "shortage"],
              cap: 16,
            },
          },
        ],
      };
    }
    if (plan.sections[0].count === 3 && plan.sections[1]?.marks === 10) {
      // Keep position 0, contradict the key at 1 and omit position 2.
      // Then try to replace the agreed 4 + 6 split with a single 10-mark answer.
      if (unit.section === 0) {
        const initial = !unit.indices && unit.size === 3;
        if (
          !initial &&
          (unit.size !== 2 || JSON.stringify(unit.indices) !== "[1,2]")
        )
          throw Error("Unexpected repair scope");
        // Ten is the total verified by substitution, not the value of x.
        // Keep both steps identical so only the selected answer changes.
        const trays = {
          ...choice,
          stem: "A painter divides ten trays of paint equally between two stalls. With $x$ trays per stall, $2x=10$.",
          options: ["10", "5", "20"],
          correct: initial ? 1 : 2,
          eliminations: [
            "Ten is the total across both stalls. 这是两个摊位的总数。",
            "Each stall receives half the total. 每个摊位分得一半。",
            "This doubles the total. 错把总数乘以二。",
          ],
          strategy: "先求每个摊位分到的数量，再代回原式核对总数。",
          parts: [
            {
              ask: "Find $x$.",
              marks: 2,
              answer: initial ? "10" : "5",
              steps: [
                {
                  text: "Divide both sides by two. 两边同除以二。$x=5$",
                  marks: 1,
                },
                {
                  text: "Check by substitution. 代回原式验算。$2(5)=10$",
                  marks: 1,
                },
              ],
              review: "验算得到的是两个摊位的总数，不是每个摊位的数量。",
            },
          ],
        };
        if (initial) return { questions: [choice, trays] };
        if (!partialRepairs++) return { questions: [{ ...trays, correct: 1 }] };
        const gradient = {
          topic: topics[1],
          stem: "A bakery can produce either $(2,19)$ or $(6,7)$ batches of bread and pastries on its linear frontier.",
          options: ["$m=3$", "$m=-12$", "$m=-3$"],
          correct: 3,
          refs: [slope],
          strategy: "用两个产量组合检验斜率的方向和大小。",
          eliminations: [
            "This loses the negative sign. 忽略了产量下降。",
            "This is the vertical change alone. 未除以横向变化量。",
            "Pastry output falls by three per extra bread batch. 每多一批面包少三批糕点。",
          ],
          parts: [
            {
              ask: "With bread on the horizontal axis, what is the signed slope $m$?",
              marks: 2,
              answer: "$m=-3$",
              steps: [
                {
                  text: "Find the changes. 计算变化量。$6-2=4$, $7-19=-12$.",
                  marks: 1,
                },
                {
                  text: "Divide vertical by horizontal change. 纵向变化量除以横向变化量。$m=\\frac{-12}{4}=-3$.",
                  marks: 1,
                },
              ],
              review: "斜率保留负号，绝对值才是每批面包的机会成本。",
            },
          ],
        };
        return { questions: [trays, gradient] };
      }
      if (merged++ < 2) {
        return {
          questions: [
            {
              ...written,
              parts: [
                {
                  ...written.parts[0],
                  marks: 10,
                  steps: [{ text: "A single merged task.", marks: 10 }],
                },
              ],
            },
          ],
        };
      }
      written.parts[0].marks = 4;
      written.parts[0].steps[1].marks = 3;
      written.parts[1].marks = 6;
      written.parts[1].steps[1].marks = 5;
    }
    if (unit.book === 2 && unit.section === 0 && invalidChoices++ < 2) {
      choice.options[0] = choice.options[1];
    }
    return {
      formulae:
        unit.section === 0
          ? []
          : [
              {
                kind: "formula",
                name: "Slope · 斜率",
                detail:
                  "$m=\\frac{\\Delta y}{\\Delta x}$ for a linear frontier with $\\Delta x\\ne 0$.",
                refs: [slope],
              },
            ],
      questions: [plan.sections[unit.section].choice ? choice : written],
    };
  }
  if (plan.difficulty === "英文偏好" && unit.book === 1) {
    choice.parts[0].steps[0].text = "Measure the 2 kites forgone.";
  }
  if (plan.difficulty === "双语补译" && unit.book === 1) {
    if (englishChapter) throw Error("Recreated an existing chapter");
    englishChapter = true;
    choice.parts[0].steps[0].text = "Measure the 2 kites forgone.";
  }
  const output = {
    chapter: {
      concepts: [
        {
          heading: unit.topic,
          body:
            unit.book === 1
              ? "The best forgone alternative is the opportunity cost. 机会成本取决于放弃的最佳替代方案。"
              : "A linear frontier has a constant trade-off. 直线边界的斜率不随产量变化。",
          example:
            "Example · A workshop trades " +
            rate +
            " kites for one lamp. 每增加一盏灯，需放弃 " +
            rate +
            " 只风筝。",
          check:
            "Would the cost double for two lamps? Yes, because slope is constant. 斜率不变，成本翻倍。",
          refs: [ref, slope],
          chart,
        },
      ],
      index: [
        {
          kind: "formula",
          name: "Slope · 斜率",
          detail: "$m=\\frac{\\Delta y}{\\Delta x}$",
          refs: [slope],
        },
        {
          kind: "term",
          name: "Opportunity cost",
          detail:
            "Value of the next best alternative forgone. 放弃的最佳替代方案的价值。",
          refs: [ref],
        },
      ],
      gaps: "No evidence for variable costs. 缺少可变成本的资料。",
    },
    questions: [unit.book === 1 ? choice : written],
  };
  const captions = new Map([
    ["数据文件", "Data file: Opportunity cost.docx."],
    ["来源文件", "Source File: Opportunity cost.docx."],
    ["正文不等式", "0 < input < 10"],
    ["破折号对照", "Data file — Opportunity cost.docx."],
  ]);
  const caption = captions.get(plan.difficulty);
  if (caption) {
    const concept = output.chapter.concepts[0];
    concept.body = caption + " " + concept.body;
  }
  if (plan.difficulty === "章节补全") {
    if (unit.book === 1) {
      if (repair) {
        if (
          !repair.only?.includes("Return only {questions") ||
          !repair.check.includes("source")
        )
          throw Error("Expected only a cited exercise");
        return { questions: output.questions };
      }
      choice.refs = [{ ...ref, line: 999 }];
    } else {
      if (repair) {
        if (!repair.only?.includes("Return only {chapter"))
          throw Error("Expected only a chapter");
        if (++chapterRepairs === 2) return { chapter: output.chapter };
        return { chapter: { ...output.chapter, concepts: [] } };
      }
      output.chapter.concepts = [];
    }
  }
  if (plan.difficulty === "成本分布") {
    const concept = output.chapter.concepts[0];
    concept.body =
      "Cost profile: " +
      (unit.book === 1
        ? "Data file: annual production figures. "
        : "Assume $0 < input < 10$. Compare x < p > 1. ") +
      concept.body;
  }
  if (plan.difficulty === "混合错误" && unit.book === 2 && !repair) {
    output.chapter.concepts[0].body = "<script>alert(1)</script>";
    delete output.chapter.concepts[0].check;
  }
  if (plan.difficulty === "危险内容")
    output.chapter.gaps = "<script>alert(1)</script>";
  return output;
}
