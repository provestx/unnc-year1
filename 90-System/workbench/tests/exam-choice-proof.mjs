import {
  choice,
  marketPair,
  shortageAsks,
  first,
  second,
  old,
  stem,
} from "./fixtures/market-choices.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const {
  generation,
  project,
  choiceProof,
  marketAtPrice,
  originality,
  documentPlan,
  timeBudget,
  reviewAdvice,
  sourceQuote,
  currentEdition,
  sourceNote,
  valueNote,
} = await stage2Api(
  { after },
  {
    additionalExports: [
      'export { originality } from "./cloud/exams/originality";',
      'export { generation, project } from "./cloud/exams/generate";',
      'export { choiceProof } from "./cloud/exams/choice-proof";',
      'export { marketAtPrice } from "./cloud/exams/linear";',
      'export { documentPlan, timeBudget, reviewAdvice, sourceQuote, currentEdition, sourceNote, valueNote } from "./app/exams/paper-plan";',
    ].join("\n"),
  },
);

const source = {
  source: 1,
  page: 1,
  unit: "page",
  role: "mock",
  text: "Compare the effects of price controls and elasticity on sales.",
};
const section = {
  type: "Multiple choice",
  level: "standard",
  count: 2,
  choice: true,
  optionCount: 4,
  marks: 2,
  instructions: "Select exactly one option.",
};
const plan = {
  topics: ["Demand"],
  language: "English",
  difficulty: "Standard",
  excluded: "",
  unknown: "",
  minutes: 15,
  sections: [section],
};
const job = {
  input: { mode: "mock", sources: [{ role: "mock" }] },
  plan,
  count: 1,
  progress: 0,
};
const work = (pending) => generation(job, [source], [], pending);
const unsafe = { code: "UNSAFE_OUTPUT" };
test("Seminar 2: independently calculate B +1.4% and excess demand 30 − 10 = 20", () => {
  const { qd, qs } = marketAtPrice(stem);
  assert.deepEqual([qd, qs, qd - qs], [30, 10, 20]);
  assert.equal(choiceProof(first)?.state, "verified");
  assert.deepEqual(choiceProof(old), { state: "conflict", reason: "no_match" });
  assert.equal(choiceProof(second)?.state, "verified");
  assert.throws(() => work().validate({ questions: [first, old] }), unsafe);
  const initial = work().validate({ questions: [first, old] }, true);
  assert.deepEqual(initial.pending.slots.map(Boolean), [true, false]);
  const retry = work(structuredClone(initial.pending));
  const request = JSON.parse(retry.source);
  assert.deepEqual(request.unit.indices, [1]);
  assert.equal(request.repair.locked[0].stem, stem);
  assert.equal(initial.pending.corrections[0].issue.number, 2);
  assert.ok(!retry.source.includes(first.parts[0].answer));
  const changed = { ...second, stem: stem.replace("50", "52") };
  assert.throws(() => retry.validate({ questions: [changed] }), unsafe);
  const done = retry.validate({ questions: [second] }, true);
  assert.equal(done.pending, undefined);
  assert.deepEqual(done.questions[0], initial.pending.slots[0]);
  for (const part of ["key", "review"]) {
    const q = project([done], part).questions;
    assert.deepEqual(
      q.map((v) => [v.correct, v.unverifiedParts]),
      [
        [2, undefined],
        [1, undefined],
      ],
    );
    assert.deepEqual(
      q.map((v) => v.parts[0].answer),
      [first.options[1], second.options[0]],
    );
  }
  for (const part of ["paper", "sheet"]) {
    const doc = project([done], part);
    assert.doesNotMatch(
      JSON.stringify(doc),
      /correct|answer|steps|review|refs|proof|unverifiedParts/u,
    );
    assert.deepEqual(
      doc.questions.map((q) => q.parts[0].marks),
      [2, 2],
    );
  }
});
test("repairing a shortage question after a clearing price does not duplicate the earlier calculation", () => {
  const { price, shortage, missing } = marketPair(
    "At a price ceiling of 10, what is the shortage?",
  );
  const { stem } = price;
  const initial = work().validate({ questions: [price, missing] }, true);
  assert.deepEqual(initial.pending.slots.map(Boolean), [true, false]);
  const fixed = work(initial.pending).validate({ questions: [shortage] }, true);
  assert.equal(fixed.pending, undefined);
  assert.deepEqual(fixed.questions[0], initial.pending.slots[0]);
  assert.deepEqual(
    project([fixed], "key").questions.map((q) => q.correct),
    [2, 1],
  );
  assert.deepEqual(
    work().validate({ questions: [price, shortage] }, true).questions,
    fixed.questions,
  );
  const stored = (q) => q.stem + " " + q.parts[0].ask;
  for (const [q, other] of [
    [price, shortage],
    [shortage, price],
  ]) {
    const gate = originality([], [stored(q)]);
    assert.equal(gate(other), true);
    assert.equal(gate(q), false);
    assert.equal(gate(other), false);
    const changed = structuredClone(q);
    changed.stem = stem.replace("60", "64");
    assert.equal(originality([], [stored(q)])(changed), false);
    assert.equal(
      originality([{ role: "mock", text: stored(q) }], [])(other),
      false,
    );
    const vague = structuredClone(other);
    vague.parts[0].ask = "What is the market outcome?";
    assert.equal(originality([], [stored(q)])(vague), false);
  }
});

for (const ask of shortageAsks) {
  test("one price and one quantity, including a locked repair: " + ask, () => {
    const { price, shortage, missing } = marketPair(ask);
    assert.equal(choiceProof(price)?.state, "verified");
    assert.equal(choiceProof(shortage)?.state, "verified");
    const direct = work().validate({ questions: [price, shortage] }, true);
    assert.equal(direct.pending?.issue, undefined);
    const initial = work().validate({ questions: [price, missing] }, true);
    assert.deepEqual(initial.pending.slots.map(Boolean), [true, false]);
    const retry = work(initial.pending);
    const request = JSON.parse(retry.source);
    assert.deepEqual(request.unit.indices, [1]);
    assert.equal(request.repair.locked[0].parts[0].ask, ask);
    const fixed = retry.validate({ questions: [shortage] }, true);
    assert.equal(fixed.pending, undefined);
    assert.deepEqual(fixed.questions, direct.questions);
    assert.deepEqual(
      fixed.questions.map((q) => q.correct),
      [2, 1],
    );
    const stored = (q) => q.stem + " " + q.parts[0].ask;
    const standard = marketPair(
      "At a price ceiling of 10, what is the shortage?",
    ).shortage;
    assert.equal(originality([], [stored(shortage)])(price), true);
    assert.equal(originality([], [stored(standard)])(shortage), false);
    assert.equal(
      originality([{ role: "mock", text: stored(price) }], [])(shortage),
      false,
    );
    const inStem = (q) => ({
      ...q,
      stem: q.stem + " A price ceiling of 10 applies.",
      parts: q.parts.map((p) => ({
        ...p,
        ask: p.ask.replace(/^At a price ceiling of 10, /u, ""),
      })),
    });
    const withControl = [inStem(price), inStem(shortage)];
    const recast = stored(inStem(standard))
      .replace("60-2P", "2(30-P)")
      .replace("2P$", "P+P$");
    assert.equal(
      originality([{ role: "mock", text: recast }], [])(withControl[1]),
      false,
    );
    assert.equal(originality([], [recast])(withControl[1]), false);
    assert.equal(
      work().validate({ questions: withControl }, true).pending,
      undefined,
    );
    assert.equal(
      originality([], [stored(inStem(standard))])(withControl[1]),
      false,
    );
    assert.equal(
      originality(
        [{ role: "mock", text: stored(withControl[0]) }],
        [],
      )(withControl[1]),
      false,
    );
    const story =
      "A remote fishing village restricts boat rentals during the annual summer festival. ";
    assert.equal(
      originality(
        [],
        [story + stored(price)],
      )({ ...shortage, stem: story + shortage.stem }),
      false,
    );
    const other = structuredClone(shortage);
    other.parts[0].ask = ask.replace("10", "8");
    assert.equal(choiceProof(other)?.reason, "no_match");
    assert.equal(originality([], [stored(shortage)])(other), false);
    other.parts[0].answer = other.options[0] = "A shortage of 28 units";
    other.parts[0].steps = [
      { text: "$Q_d=44$, $Q_s=16$.", marks: 1 },
      { text: "The shortage is $44-16=28$ units.", marks: 1 },
    ];
    assert.equal(choiceProof(other)?.state, "verified");
    assert.equal(
      work().validate({ questions: [price, other] }, true).pending,
      undefined,
    );
    assert.throws(() => retry.validate({ questions: [other] }), unsafe);
  });
}

test("answer evidence rejects duplicate equivalents, changed equations and wrong keys", () => {
  const changes = [
    [
      (q) => {
        q.options[2] = "20-unit shortage";
      },
      "multiple_matches",
    ],
    [
      (q) => {
        q.options[2] = "Excess demand of 20 units";
      },
      "multiple_matches",
    ],
    [
      (q) => {
        q.parts[0].steps[1].text = "Replace with $Q_d=52-5P$ and $Q_s=5P-8$.";
      },
      "changed_conditions",
    ],
    [
      (q) => {
        q.parts[0].review = "Use $Q_s=5P-8$.";
      },
      "changed_conditions",
    ],
    [
      (q) => {
        q.correct = 2;
        q.parts[0].answer = q.options[1];
      },
      "wrong_answer",
    ],
  ];
  for (const [change, reason] of changes) {
    const q = structuredClone(second);
    change(q);
    assert.deepEqual(choiceProof(q), { state: "conflict", reason });
    assert.throws(() => work().validate({ questions: [first, q] }), unsafe);
  }
  const bad = structuredClone(first);
  bad.options[2] = "Total revenue rises by 1.40%";
  assert.deepEqual(choiceProof(bad), {
    state: "conflict",
    reason: "multiple_matches",
  });
});
test("a fixed price in the question is not the quantity being asked for", () => {
  const q = choice(
    "Demand is $Q_d=60-2P$ and supply is $Q_s=2P$.",
    "At a price ceiling of 10, what is the shortage?",
    ["20", "30", "10", "40"],
    1,
    ["$Q_d=40$, $Q_s=20$.", "The shortage is 20 units."],
    "Subtract supply from demand at the given price.",
  );
  assert.equal(choiceProof(q)?.state, "verified");
  assert.equal(
    work().validate({ questions: [first, q] }).questions[1].unverifiedParts,
    undefined,
  );
  assert.equal(choiceProof({ ...q, correct: 2 })?.reason, "wrong_answer");
  q.parts[0].ask = "What is the excess demand at a price of 10?";
  assert.equal(choiceProof(q)?.state, "verified");
  for (const ask of [
    "At a price ceiling of 10, what price clears the shortage?",
    "At a price of 10, what is the shortage percentage?",
    "A price ceiling of 10 applies. Which price eliminates the shortage?",
  ]) {
    q.parts[0].ask = ask;
    assert.notEqual(choiceProof(q)?.state, "verified");
  }
});
test("a clearing price and a shortage share use their own units in generation and saved papers", () => {
  const stem = "Demand is $Q_d=60-2P$ and supply is $Q_s=2P$.";
  const options = ["20", "15", "0", "50"];
  const clear = ["Set demand equal to supply.", "$60-2P=2P$ gives $P=15$."];
  const share = [
    "At the given price, $Q_d=40$, $Q_s=20$.",
    "The shortage is 20 units, so $20/40=50\\%$.",
  ];
  for (const [ask, answers, correct, steps] of [
    [
      "At a price ceiling of 10, what price clears the shortage?",
      options,
      2,
      clear,
    ],
    [
      "A price ceiling of 10 applies. Which price eliminates the shortage?",
      options,
      2,
      clear,
    ],
    [
      "At a price of 10, what percentage of demand is the shortage?",
      options,
      4,
      share,
    ],
    [
      "At a price of 10, what percentage of quantity demanded is the shortage?",
      options.map((s) => s + "%"),
      4,
      share,
    ],
    ["当价格上限为10时，短缺量占需求量的百分之几？", options, 4, share],
    [
      "At a price of 10, what is the shortage as a fraction of quantity demanded?",
      ["1/4", "1/3", "1/2", "1"],
      3,
      share,
    ],
    [
      "At a price ceiling of 20, what is the surplus?",
      options,
      3,
      ["The clearing price is 15.", "This ceiling does not bind."],
    ],
    [
      "At a price floor of 10, what is the shortage?",
      options,
      3,
      ["The clearing price is 15.", "This floor does not bind."],
    ],
  ]) {
    const q = choice(
      stem,
      ask,
      answers,
      correct,
      steps,
      "Use the requested measure.",
    );
    assert.equal(choiceProof(q)?.state, "verified", ask);
    const page = work().validate({ questions: [first, q] }, true);
    assert.equal(page.pending, undefined, ask);
    assert.equal(
      project([page], "key").questions[1].unverifiedParts,
      undefined,
      ask,
    );
    const wrong = structuredClone(q);
    wrong.correct = 1;
    wrong.parts[0].answer = answers[0];
    assert.equal(choiceProof(wrong)?.reason, "wrong_answer", ask);
    assert.throws(
      () => project([{ questions: [first, wrong] }], "paper"),
      unsafe,
      ask,
    );
    const saved = work().validate({ questions: [first, wrong] }, true);
    assert.equal(
      saved.pending.corrections[0].issue.reason,
      "wrong_answer",
      ask,
    );
    const fixed = work(saved.pending).validate({ questions: [q] }, true);
    assert.deepEqual(fixed.questions, page.questions, ask);
  }
  const ambiguous = choice(
    stem,
    "At a price of 10, what is the shortage percentage?",
    options,
    4,
    share,
    "Check the base.",
  );
  assert.deepEqual(
    work().validate({ questions: [first, ambiguous] }).questions[1]
      .unverifiedParts,
    [0],
  );
  for (const [ask, correct, contradiction] of [
    [
      "At a price of 10, what price clears the shortage?",
      2,
      "The equilibrium price is 20.",
    ],
    ["At a price of 10, what price clears the shortage?", 2, "$P^*=20$."],
    [
      "At a price of 10, what percentage of demand is the shortage?",
      4,
      "The shortage is 20% of demand.",
    ],
  ]) {
    const q = choice(
      stem,
      ask,
      options,
      correct,
      [share[0], contradiction],
      "Check both curves.",
    );
    assert.throws(
      () => work().validate({ questions: [first, q] }),
      unsafe,
      contradiction,
    );
    assert.throws(
      () => project([{ questions: [first, q] }], "key"),
      unsafe,
      contradiction,
    );
  }
});
test("positive variants include Chinese, excess supply and different coefficients", () => {
  const q = choice(
    "市场需求为 Qd=64−4P，供给为 Qs=2P+4，限价为 8。",
    "市场结果如何？",
    ["过剩12单位", "短缺 12 单位", "过剩 10 单位", "短缺 10 单位"],
    2,
    ["需求量为32，供给量为20。", "短缺12单位。"],
    "核对方向。",
  );
  assert.equal(choiceProof(q)?.state, "verified");
  const floor = choice(
    "Demand $Q_d=100-2P$ and supply $Q_s=20+2P$. A price floor of 25 is imposed.",
    "What happens?",
    [
      "Shortage of 20 units",
      "Surplus of 20 units",
      "5-unit shortage",
      "Surplus of 10 units",
    ],
    2,
    ["$Q_d=50$, $Q_s=70$.", "The surplus is 20 units."],
    "Do not use $Q_s=20+P$.",
  );
  assert.equal(choiceProof(floor)?.state, "verified");
  for (const good of [q, floor]) {
    const result = work().validate({ questions: [first, good] });
    assert.equal(result.questions[1].unverifiedParts, undefined);
  }
  const other = choice(
    "A shop has a price elasticity of demand of 2. Price increases by 10%.",
    "What happens to total revenue?",
    ["+10%", "-10%", "-12%", "-20%"],
    3,
    ["Quantity falls by 20%.", "Revenue falls by 12%."],
    "Check direction.",
  );
  assert.equal(choiceProof(other)?.state, "verified");
  const unknown = structuredClone(second);
  unknown.options[2] = "A statement requiring additional context.";
  assert.equal(choiceProof(unknown)?.state, "unverified");
  assert.deepEqual(
    work().validate({ questions: [first, unknown] }).questions[1]
      .unverifiedParts,
    [0],
  );
});
test("legacy projections fail before redaction for either edition", () => {
  for (const part of ["paper", "sheet", "review", "key", "formula"]) {
    assert.throws(() => project([{ questions: [first, old] }], part), unsafe);
    assert.throws(
      () => project([{ questions: [first, { ...second, correct: 2 }] }], part),
      unsafe,
    );
    assert.throws(
      () =>
        project(
          [
            {
              questions: [
                {
                  ...first,
                  parts: [{ ...first.parts[0], answer: "A decrease of 1.4%" }],
                },
              ],
            },
          ],
          part,
        ),
      unsafe,
    );
  }
  const stale = { ...first, unverifiedParts: [0] };
  assert.equal(
    project([{ questions: [stale] }], "key").questions[0].unverifiedParts,
    undefined,
  );
  assert.deepEqual(stale.unverifiedParts, [0]);
  const batch = { ...job, questionVersions: ["current"] };
  assert.equal(currentEdition(job, 1, {}), false);
  assert.equal(currentEdition(batch, 1, { questionVersion: "old" }), false);
  assert.equal(currentEdition(batch, 1, { questionVersion: "current" }), true);
  assert.equal(
    currentEdition({ ...batch, questionIssues: [{ book: 1 }] }, 1, {
      questionVersion: "current",
    }),
    false,
  );
});
test("non-binding controls and unsupported estimates do not manufacture a conflict", () => {
  const nonbinding = structuredClone(second);
  nonbinding.stem = stem.replace("of 4", "of P=8");
  nonbinding.options[0] = nonbinding.parts[0].answer = "Equilibrium";
  nonbinding.parts[0].steps = [
    { text: "The limit is above the clearing price.", marks: 2 },
  ];
  assert.equal(choiceProof(nonbinding)?.state, "verified");
  const rounded = structuredClone(second);
  rounded.stem = stem.replace("50", "50.04");
  rounded.parts[0].ask =
    "What is the market outcome, rounded to the nearest unit?";
  rounded.parts[0].steps = [{ text: "Round the gap at the end.", marks: 2 }];
  assert.equal(choiceProof(rounded)?.state, "verified");
  const narrative = structuredClone(first);
  narrative.stem =
    "The price elasticity of demand for this product is 1.60. Its price falls by 2.5%.";
  assert.equal(choiceProof(narrative)?.state, "verified");
  for (const variant of [
    "Price elasticity of demand is 1.60. Quantity increases by 2.5%.",
    "Arc price elasticity of demand is 1.60. Price falls by 2.5%.",
    "PED = 1.60, but his price changes and an unrelated cost falls by 2.5%.",
    "PED = 1.60. Price falls by 2.5%, then rises by 2.5%.",
    "PED = 1.60 and PED = 2. Price falls by 2.5%.",
  ])
    assert.equal(choiceProof({ ...first, stem: variant }), undefined, variant);
  const counterexample = structuredClone(second);
  counterexample.parts[0].review =
    "A shortage of 12 units is incorrect. Do not use $Q_d=42-5P$.";
  assert.equal(choiceProof(counterexample)?.state, "verified");
});
test("unchanged givens apply to scalar choices, conclusions and repeated attempts", () => {
  for (const review of [
    "The shortage is 12 units.",
    "因此，市场短缺12单位。",
    "No option matches.",
    "The correct answer is B.",
    "正确答案为B。",
  ]) {
    const q = structuredClone(second);
    q.parts[0].review = review;
    assert.deepEqual(
      choiceProof(q),
      { state: "conflict", reason: "wrong_answer" },
      review,
    );
  }
  const numeric = structuredClone(second);
  numeric.parts[0].ask = "What is the shortage?";
  numeric.options = ["20 units", "12 units", "10 units", "30 units"];
  numeric.parts[0].answer = numeric.options[0];
  assert.equal(choiceProof(numeric)?.state, "verified");
  numeric.parts[0].review = "Use $Q_d=52-5P$ and $Q_s=5P-8$.";
  assert.equal(choiceProof(numeric)?.reason, "changed_conditions");
  const wrong = structuredClone(second);
  wrong.parts[0].answer = wrong.options[3];
  const saved = work().validate({ questions: [first, wrong] }, true);
  assert.equal(saved.pending.corrections[0].issue.reason, "wrong_answer");
  assert.equal(
    work(saved.pending).validate({ questions: [second] }, true).questions
      .length,
    2,
  );
});
test("single-item and later-section repair retain exact numbering and marks", () => {
  const batch = {
    ...job,
    plan: {
      ...plan,
      sections: [
        { ...section, count: 7 },
        { ...section, count: 1 },
      ],
    },
    progress: 2,
  };
  const original = generation(batch, [source], []);
  const broken = original.validate({ questions: [old] }, true);
  assert.equal(broken.pending.corrections[0].issue.number, 8);
  const retry = generation(batch, [source], [], broken.pending);
  const changed = structuredClone(second);
  changed.parts[0].ask = "Which statement is true?";
  assert.equal(
    retry.validate({ questions: [changed] }, true).pending.corrections[0].draft
      .parts[0].ask,
    second.parts[0].ask,
  );
  assert.equal(
    retry.validate({ questions: [second] }, true).questions[0].correct,
    1,
  );
});
test("candidate instructions, time and source labels use the final mock", () => {
  const custom = {
    ...plan,
    rules: [
      "Show all calculations.",
      "Label the axes and curves.",
      "Express monetary amounts in dollars.",
      "Round to one decimal place.",
    ],
  };
  const actual = documentPlan({ ...job, plan: custom }, "paper");
  assert.deepEqual(actual.rules, [
    "Choose one option for each question. Mark it on the answer sheet.",
    "Round to one decimal place.",
  ]);
  assert.equal(custom.rules.length, 4);
  const monetary = documentPlan({ ...job, plan: custom }, "paper", {
    questions: [{ ...second, stem: "A seller charges 10 dollars." }],
  });
  assert.ok(monetary.rules.includes("Express monetary amounts in dollars."));
  assert.equal(timeBudget(plan, 2), "作答预算 7.5 分钟");
  assert.match(reviewAdvice("建议用 1 至 2 分钟。"), /熟练参考用时/);
  assert.match(sourceNote(job, source), /原题定位/);
  assert.match(valueNote(second), /新编数值/);
  const course = { input: { sources: [{ role: "course" }] } };
  assert.equal(
    sourceQuote(job, {
      ...source,
      excerpt: "D. 20 units. Q2. The cola market ...",
    }),
    "",
  );
  assert.equal(sourceNote(course, source), "概念参考");
  assert.match(
    sourceQuote(course, { ...source, excerpt: "An elasticity is a ratio." }),
    /ratio/,
  );
});
