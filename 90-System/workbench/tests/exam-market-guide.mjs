import test, { after } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
const { marketGuide, teachingPractice, checkCalculations } = await stage2Api(
  { after },
  {
    additionalExports: [
      'export {marketGuide} from "./cloud/exams/teaching-market-guide";',
      'export {teachingPractice} from "./cloud/exams/teaching-practice";',
      'export {checkCalculations} from "./cloud/exams/calculation";',
    ].join("\n"),
  },
);
function concept(example, extra = {}) {
  return {
    heading: "Market equilibrium",
    body: "保留原有情境",
    example,
    check: "核对两式",
    refs: [],
    ...extra,
  };
}
function read(c, english = false) {
  const copy = structuredClone(c),
    result = { ...c, ...marketGuide(c, english) };
  assert.deepEqual(c, copy);
  assert.deepEqual({ ...result, ...marketGuide(result, english) }, result);
  assert.equal(result.chart, c.chart);
  assert.equal(result.refs, c.refs);
  return result;
}
test("verify a labelled substitution against the same inverse curves and one stated price", () => {
  for (const [a, b, p, q, bad] of [
    [18, 2, 4, 7, "9-Q"],
    [37, 3, 7, 10, "16-2Q"],
    [47, 5, 12, 7, "18-Q"],
  ]) {
    const text = `面包市场反需求 $P=${a}-${b}Q$，反供给 $P=2+Q$，数量为箱每周。比较 $P=${p}$。由需求 $${bad}=${p}$ 得 $Q_d=${q}$。`;
    const c = concept(text, { chart: { title: "保留原图" } });
    assert.equal(read(c).example, text.replace(bad, `${a}-${b}Q`));
    for (const uncertain of [
      text + "再比较 $P=10$。",
      text + "税率另计。",
      text + "另一组需求 $P=90-Q$。",
      text.replace("箱每周", "公斤每周和箱每月"),
      text.replace("Q_d=" + q, "Q_d=99"),
      text.replace("P=" + a, "2P=" + a),
    ])
      assert.deepEqual(marketGuide(concept(uncertain), false), {}, uncertain);
  }
  const exact =
    "Demand $P=24-4Q$, supply $P=2+Q$. At $P=0$, $6-Q=0$ gives $Q_d=6$.";
  assert.equal(read(concept(exact), true).example, exact);
});
test("only remove discarded trials when the last complete market independently clears", () => {
  const prefix = "某市场需求为 ";
  const trial = "$Q_d=25-3P$，$Q_s=2P-2$。结果非整数；改设 ";
  const final =
    "$Q_d=34-3P$，$Q_s=2P-6$，$P=8$，$Q=10$。最高限价 $P_c=5$。$Q_d(5)=34-15=19$，$Q_s(5)=10-6=4$。短缺 $19-4=15$ 件每周。";
  const c = concept(prefix + trial + final, { heading: "Binding ceiling" });
  const result = read(c);
  assert.equal(result.example, prefix + final);
  assert.ok(teachingPractice(result, false).quiz);
  for (const variant of [
    { ...c, chart: { title: "Compare markets" } },
    { ...c, example: c.example.replace("改设", "另一个市场") },
    { ...c, example: c.example.replace("结果非整数", "比较两个市场") },
    { ...c, example: c.example.replace("Q=10", "Q=12") },
    { ...c, example: c.example.replace("P_c=5", "P_c=7") },
    { ...c, example: c.example.replace("P_c=5", "P_c=5$ 和 $P_c=6") },
  ])
    assert.equal(read(variant).example, variant.example);
});
test("quiz repair is scoped to the prompt, exact clearing price and matching wrong fraction", () => {
  const quiz = {
    prompt:
      "已知 $Q_d=40-4P$，$Q_s=3P-7$，价格单位为元每件，数量为件每期。求均衡。",
    answer: "$P=47/7$ 元，$Q=172/7$ 件。",
    reason: "代回得 $Q=40-4\\times47/7=172/7$。",
  };
  const c = concept("Unrelated example.", { quiz });
  const result = read(c);
  assert.equal(result.quiz.prompt, quiz.prompt);
  assert.equal(result.quiz.answer, "$P=47/7$ 元，$Q=92/7$ 件。");
  assert.match(result.quiz.reason, /=92\/7/u);
  assert.ok(checkCalculations(result.quiz.reason));
  for (const field of ["answer", "reason", "prompt"]) {
    const changed = {
      ...quiz,
      [field]: quiz[field].replace(/47\/7|40-4P/u, "9"),
    };
    assert.deepEqual(read({ ...c, quiz: changed }).quiz, changed);
  }
});
test("keep context, sales units and both controls while providing an independent check", () => {
  const c = concept(
    "某市场 $Q_d=36-3P$，$Q_s=2P-4$，数量为斤每周，价格为元每斤。$P_c=10$ 元时 $Q=12$、$P=8$。$P_c=6$ 元时供给为 8 斤每周。",
    { heading: "Non-binding ceiling", body: "成交量是实际成交笔数。" },
  );
  const result = read(c);
  assert.match(result.body, /商品数量/u);
  assert.match(result.example, /斤每周.*元每斤.*P_c=10.*P_c=6/u);
  assert.ok(teachingPractice(result, false).quiz);
});
test("recall includes both curves and the necessary positive slope magnitudes", () => {
  const c = concept(
    "反需求 $P=20-2Q$，反供给 $P=2+Q$，每周用 units per week 计量。",
    {
      condition: "需求斜率 $b>0$，$d>0$。",
      recall: {
        prompt: "判断交点是否在第一象限，已知 $a>c>=0$。",
        answer: "不成立",
        reason: "价格可能为负。",
      },
    },
  );
  const result = read(c);
  assert.match(result.recall.prompt, /P_d=a-bQ.*P_s=c\+dQ.*b>0.*d>0/u);
  assert.match(result.recall.reason, /c\+dQ/u);
});

test("recognise equality as a third price comparison and retain prices, units and the reference fragments", () => {
  const curves = "反需求为 $P=22-3Q$，反供给为 $P=2+2Q$。";
  const quiz = {
    prompt:
      curves + "在 $P=10$ 处求两种数量，并判断该价格相对均衡价格是高还是低。",
    answer: "$Q_d=4$ units per week，$Q_s=4$ units per week。",
    reason:
      "需求 $4\\cdot$数量形式：$10=22-3Q$ 得 $Q=4$；供给 $10=2+2Q$ 得 $Q=4$。",
  };
  const c = concept(curves, {
    quiz,
    refs: [{ excerpt: "Quantity supplied and quantity demanded." }],
    formula: "需求量 $Q_d=\\frac{a-P_0}{b}$，供给量 $Q_s=\\frac{P_0-c}{d}$。",
    focus: "价格管制等制度性约束会改变结果。",
  });
  const fixed = read(c);
  assert.match(fixed.quiz.prompt, /高于、等于还是低于/u);
  assert.doesNotMatch(fixed.quiz.reason, /\\cdot/u);
  assert.match(fixed.quiz.reason, /10=22-3Q.*10=2\+2Q/u);
  assert.equal(fixed.quiz.answer, quiz.answer);
  assert.ok(fixed.formula.endsWith(c.formula));
  assert.match(fixed.formula, /c\\le P_0\\le a/u);
  assert.match(fixed.focus, /具有约束力/u);
  const other = { ...quiz, prompt: quiz.prompt.replace("P=10", "P=8") };
  assert.deepEqual(read({ ...c, quiz: other }).quiz, other);
  assert.deepEqual(read(c, true), c);
});

test("label fully matched sales in worked ceilings, the check and its graph reading, without assuming that shortage is unsold inventory", () => {
  const example =
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$，限价 $P_c=5$。短缺 10，成交量 5。";
  const c = concept(example, {
    body: "关键在于实际成交量不是需求量，而是需求与供给中较小的那个量。",
    formula:
      "短缺量 $=Q_d(P_c)-Q_s(P_c)$。实际成交量 $=\\min\\{Q_d(P_c),Q_s(P_c)\\}$。",
    pitfall:
      "短缺 $=15-5=10$；短缺中超出成交量的部分，是愿意买却买不到的需求。",
    recall: {
      prompt: "判断：在生效的最高限价下，短缺量一定等于成交量。",
      answer: "不一定。",
      reason: "仅在 $Q_d=2Q_s$ 时相等。",
    },
    quiz: {
      prompt:
        "给定逆需求 $P=24-3Q$，逆供给 $P=3+2Q$，数量单位为箱每期。画出示意图并判断限价 $P_c=6$ 是否生效，求成交量。",
      answer: "$Q_d=6$ 箱，$Q_s=1.5$ 箱，成交量 1.5 箱。",
      reason: "短缺 $6-1.5=4.5$。",
    },
  });
  const fixed = read(c);
  for (const text of [
    fixed.body,
    fixed.example,
    fixed.formula,
    fixed.recall.prompt,
    fixed.quiz.prompt,
  ])
    assert.match(text, /充分交易/u);
  assert.ok(fixed.example.includes(example));
  assert.match(fixed.pitfall, /15-5=10.*全部短缺量/u);
  assert.equal(fixed.quiz.answer, c.quiz.answer);
  assert.match(
    fixed.quiz.reason,
    /横轴.*纵轴.*P=6.*\(1\.5,6\).*\(6,6\).*水平距离/u,
  );
  assert.ok(checkCalculations(fixed.quiz.reason));
  const chartRecall = {
    prompt: "判断：图上限价水平线与需求曲线的交点横坐标就是实际成交量。",
    answer: "不成立。",
    reason: "需求量为 $Q_d$，全部售出时成交量为 $Q_s$。",
  };
  const chart = read({ ...c, recall: chartRecall });
  assert.match(chart.recall.prompt, /限价生效.*充分交易/u);
  assert.equal(chart.recall.reason, chartRecall.reason);
});

test("keep nonbinding, rationed, unsupported and English cases unchanged", () => {
  for (const text of [
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$。限价 $P_c=8$，成交量 9。",
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$。限价 $P_c=5$，排队导致成交量仅 3。",
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$。限价 $P_c=5$，仅部分售出，成交量 2。",
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$。限价 $P_c=1$，成交量 0。",
    "某市场 $Q_d=30-3P$，$Q_s=2P-5$。限价 $P_c=5/2$，成交量 0。",
    "Demand $Q_d=30-3P$, supply $Q_s=2P-5$. With $P_c=5$ sales are 5.",
  ]) {
    const c = concept(text, {
      quiz: {
        prompt: text,
        answer: "成交量见上。",
        reason: "Keep this evidence.",
      },
    });
    assert.deepEqual(read(c), c);
  }
});
test("only state matching for supported sales and recompute drawing coordinates for a different market", () => {
  const curves =
    "某地小麦需求 $Q_d=50-5P$，供给 $Q_s=4P-8$，价格单位为元每斤，数量为斤每周。限价 $P_c=4$ 元。";
  const example =
    curves + "短缺 $30-8=22$ 斤每周，成交量 $\\min\\{30,8\\}=8$ 斤每周。";
  const quiz = {
    prompt:
      "已知逆需求 $P=28-4Q$，逆供给 $P=4+2Q$。画图比较 $P_c=8$ 时的供给与需求。",
    answer: "$Q_d=5$ 箱，$Q_s=2$ 箱。",
    reason: "$5-2=3$。",
  };
  const fixed = read(concept(example, { quiz }));
  assert.match(fixed.example, /充分交易.*元每斤.*斤每周.*30-8=22/u);
  assert.equal(fixed.quiz.prompt, quiz.prompt);
  assert.match(fixed.quiz.reason, /\(2,8\).*\(5,8\)/u);
  for (const data of [
    { ...quiz, answer: "$Q_d=8$ 箱，$Q_s=2$ 箱。" },
    { ...quiz, prompt: quiz.prompt.replace("P_c=8", "P_c=17") },
    { ...quiz, prompt: quiz.prompt.replace("P_c=8", "P_c=8/3") },
    { ...quiz, reason: "横轴为数量，纵轴为价格。" },
  ])
    assert.deepEqual(read(concept(example, { quiz: data })).quiz, data);
  for (const statement of [
    "成交量 3 斤每周。",
    "成交量 8,000 斤每周。",
    "问成交量上限是多少。",
    "假设充分交易，成交量 8 斤每周。",
  ]) {
    const item = concept(curves + statement);
    assert.deepEqual(read(item), item);
  }
});
