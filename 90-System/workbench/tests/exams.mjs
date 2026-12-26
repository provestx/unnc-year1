// Generated practice content only. No account, provider or coursework required.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const {
  blueprint,
  schedule,
  score,
  readExam,
  writeExam,
  CONTRACT_VERSION,
  generation,
  validatePlan,
  parseIntakeModelJson,
  createConfiguredModelEvidenceRoot,
  createReviewedModelProofAuthority,
  previewTextModelBody,
  templates,
  project,
} = await stage2Api(
  { after },
  {
    additionalExports: `
    export * from "./lib/exams/contract.ts";
    export { parseIntakeModelJson } from "./cloud/model-response.ts";
    export { CONTRACT_VERSION } from "./lib/stage2-contracts.ts";
    export { createConfiguredModelEvidenceRoot, createReviewedModelProofAuthority, previewTextModelBody } from "./cloud/model-request-proof.ts";
    export { generation, validatePlan, project, templates } from "./cloud/exams/generate.ts";
  `,
  },
);

const courseId = randomUUID();
const id = randomUUID();
const revision = randomUUID();
const mock = { role: "mock", versionId: randomUUID(), from: 3, to: 3 };
const course = { role: "course", versionId: randomUUID(), from: 4, to: 8 };
const input = { courseId, mode: "mock", sources: [mock, course] };
const sample = "Calculate the rate of change of the river level in autumn.";
const pages = [
  { source: 1, role: "mock", page: 3, unit: "page", text: sample },
  {
    source: 2,
    role: "course",
    page: 4,
    unit: "slide",
    text: "Slope measures\n change in volume per unit time.",
  },
];
const ref = { source: 2, page: 4, excerpt: "Slope measures change" };
const choice = {
  type: "Select one",
  level: "foundation",
  choice: true,
  count: 1,
  marks: 2,
  instructions: "Choose the best rate.",
};
const written = {
  type: "Analysis",
  level: "stretch",
  choice: false,
  count: 1,
  marks: 5,
  instructions: "Show all calculations.",
};
const plan = {
  topics: ["Rates"],
  excluded: "Pressure",
  unknown: "Unit conversions",
  language: "English with Chinese explanations",
  difficulty: "Mixed",
  minutes: 17,
  sections: [choice, written],
};
const notes = { ...plan, minutes: 0, sections: [] };
const unsafe = { code: "UNSAFE_OUTPUT", status: 422 };
function request(progress = 0, previous = [], selected = plan, mode = "mock") {
  return generation(
    { input: { ...input, mode }, progress, count: 1, plan: selected },
    pages,
    previous,
  );
}
function proposal(mode = "mock") {
  return generation(
    { input: { ...input, mode }, progress: 0, count: 0 },
    pages,
    [],
  );
}

test("requests bind a batch to a course, qualified sources and a revision", () => {
  const command = { contractVersion: CONTRACT_VERSION, id };
  const create = { ...command, action: "create", input };
  assert.deepEqual(writeExam.parse(create), create);
  for (const sources of [
    [],
    [course],
    [mock, mock],
    [{ ...mock, from: 4 }],
    [{ ...mock, to: 2001 }],
  ]) {
    assert.equal(
      writeExam.safeParse({ ...create, input: { ...input, sources } }).success,
      false,
    );
  }
  assert.equal(
    writeExam.safeParse({
      ...create,
      input: { ...input, mode: "notes", sources: [mock] },
    }).success,
    false,
  );
  assert.equal(
    writeExam.safeParse({ ...create, ownerId: randomUUID() }).success,
    false,
  );
  const confirm = { ...command, action: "confirm", plan, revision, count: 12 };
  assert.deepEqual(writeExam.parse(confirm), confirm);
  for (const count of [0, 1.5, 13])
    assert.equal(writeExam.safeParse({ ...confirm, count }).success, false);
  for (const action of ["advance", "cancel", "retry", "recover"]) {
    assert.equal(writeExam.safeParse({ ...command, action }).success, false);
    assert.equal(
      writeExam.safeParse({ ...command, action, revision }).success,
      true,
    );
  }
  assert.equal(readExam.parse({ id, book: "1", part: "sheet" }).book, 1);
  for (const query of [
    { id, courseId },
    { id, part: "key" },
    { id, book: 1 },
    { id, book: 0, part: "key" },
    { courseId, part: "paper", book: 1 },
    { id, preview: mock.versionId },
  ]) {
    assert.equal(readExam.safeParse(query).success, false);
  }
});

test("blueprint enforces topic and question limits and needs a time before confirmation", () => {
  assert.deepEqual(blueprint.parse(plan), plan);
  for (const override of [
    { topics: [] },
    { topics: ["Rates", " Rates "] },
    { minutes: 601 },
    {
      sections: [
        { ...choice, count: 60 },
        { ...written, count: 21 },
      ],
    },
    { sections: [{ ...written, marks: 0 }] },
  ]) {
    assert.equal(blueprint.safeParse({ ...plan, ...override }).success, false);
  }
  const untimed = { ...plan, minutes: 0 };
  validatePlan(untimed, "mock");
  assert.throws(() => validatePlan(untimed, "mock", true), unsafe);
  assert.throws(() => validatePlan(notes, "mock"), unsafe);
  assert.throws(() => validatePlan(plan, "notes"), unsafe);
  assert.throws(
    () => validatePlan({ ...notes, minutes: 50 }, "notes", true),
    unsafe,
  );
  validatePlan(notes, "notes", true);
});

test("schedule preserves question order, partial segments, marks and separate volumes", () => {
  const mixed = {
    ...plan,
    sections: [
      { ...choice, count: 13 },
      { ...written, count: 2 },
    ],
  };
  assert.equal(score(mixed), 36);
  const units = schedule("mock", mixed, 2);
  assert.equal(units.length, 10);
  for (const book of [1, 2]) {
    const perBook = units.filter((u) => u.book === book);
    assert.deepEqual(
      perBook.map((u) => [u.section, u.start, u.size]),
      [
        [0, 0, 6],
        [0, 6, 6],
        [0, 12, 1],
        [1, 0, 1],
        [1, 1, 1],
      ],
    );
  }
  const chapters = schedule(
    "notes",
    { ...notes, topics: ["Rates", "Units"] },
    10,
  );
  assert.deepEqual(
    chapters.map((u) => [u.book, u.topic]),
    [
      [1, "Rates"],
      [2, "Units"],
    ],
  );
});

test("topic proposals bind exact selected pages, never a model-supplied locator", () => {
  const evidence = [{ topic: "Rates", ref }];
  const { validate } = proposal();
  assert.deepEqual(validate({ plan, evidence }).evidence[0].ref, {
    ...ref,
    unit: "slide",
  });
  for (const bad of [
    { source: 1 },
    { page: 5 },
    { excerpt: "Unsupported claim" },
    { unit: "page" },
  ]) {
    assert.throws(
      () =>
        validate({
          plan,
          evidence: [{ topic: "Rates", ref: { ...ref, ...bad } }],
        }),
      unsafe,
    );
  }
  assert.throws(
    () =>
      validate({
        plan: { ...plan, topics: ["Rates", "Units"] },
        evidence: [...evidence, ...evidence],
      }),
    unsafe,
  );
  assert.throws(
    () => validate({ plan: { ...plan, language: "<b>English</b>" }, evidence }),
    unsafe,
  );
});

const chart = {
  title: "Sample tank readings",
  x: "Elapsed time (s)",
  y: "Volume (L)",
  lines: [{ name: "Tank P", xs: [0, 2, 4], ys: [3, 7, 11] }],
};
const plotted = {
  ...chart,
  lines: [
    {
      name: "Tank P",
      points: [
        [0, 3],
        [2, 7],
        [4, 11],
      ],
    },
  ],
};
const wire = (value) => parseIntakeModelJson(JSON.stringify(value));
const select = {
  stem: "A pump fills tank P at a constant rate.",
  chart,
  options: ["1 L/s", "2 L/s", "4 L/s"],
  correct: 2,
  refs: [ref],
  parts: [
    {
      ask: "How fast is water entering the tank?",
      marks: 2,
      answer: "2 L/s",
      steps: [
        { text: "变化量为 $11-3=8$ L。", marks: 1 },
        { text: "$\\frac{8}{4}=2$ L/s。", marks: 1 },
      ],
      review: "不要把初始水量算进增量。",
    },
  ],
};
const analysis = {
  stem: "A vessel initially holds five litres and gains three litres every second.",
  options: [],
  refs: [ref],
  parts: [
    {
      ask: "Write a volume function of time $t$.",
      marks: 2,
      answer: "$V(t)=5+3t$",
      steps: [{ text: "初值为 5，斜率为 3。", marks: 2 }],
      review: "保留初始值。",
    },
    {
      ask: "When does the volume reach 17 litres?",
      marks: 3,
      answer: "4 seconds",
      steps: [
        { text: "Solve $5+3t=17$.", marks: 1 },
        { text: "$t=(17-5)/3=4$.", marks: 2 },
      ],
      review: "检查时间单位。",
    },
  ],
};
const chapter = {
  concepts: [
    {
      heading: "Rate",
      body: "Divide change in volume by elapsed time.",
      example: "Example: 6 L over 2 s gives 3 L/s.",
      check: "With equal time, doubling the change doubles the rate.",
      refs: [ref],
      chart,
    },
  ],
  index: [
    {
      kind: "formula",
      name: "Mean rate",
      detail: "$\\frac{\\Delta V}{\\Delta t}$ for nonzero elapsed time.",
      refs: [ref],
    },
  ],
  gaps: "No evidence for variable rates.",
};
const one = (q) => ({ questions: [q] });
const handout = { ...one(analysis), chapter };
const validateNotes = (data) => request(0, [], notes, "notes").validate(data);

test("the model parser accepts charts at chapter depth and validation is repeatable", () => {
  const lecture = validateNotes(wire(handout));
  assert.deepEqual(lecture.chapter.concepts[0].chart, plotted);
  const { validate } = request();
  const response = wire(one(select));
  assert.throws(
    () => validate(one({ ...select, refs: [{ ...ref, page: 7 }] })),
    unsafe,
  );
  const first = validate(response);
  assert.deepEqual(first.questions[0].chart, plotted);
  assert.deepEqual(validate(response), first);
});

test("paper and matching blank response sheet omit all key, review and source fields", () => {
  const steps = [
    request().validate(one(select)),
    request(1).validate(one(analysis)),
  ];
  const paper = project(steps, "paper");
  assert.deepEqual(
    paper.questions,
    [select, analysis].map(({ stem, chart, options, parts }) => ({
      stem,
      options,
      ...(chart ? { chart: plotted } : {}),
      parts: parts.map(({ ask, marks }) => ({ ask, marks })),
    })),
  );
  assert.deepEqual(project(steps, "sheet"), {
    questions: [
      { stem: "", options: ["", "", ""], parts: [{ ask: "", marks: 2 }] },
      {
        stem: "",
        options: [],
        parts: [
          { ask: "", marks: 2 },
          { ask: "", marks: 3 },
        ],
      },
    ],
  });
  const [mcq, long] = project(steps, "key").questions;
  assert.deepEqual(mcq.parts, select.parts);
  assert.deepEqual(long.parts, analysis.parts);
  assert.deepEqual(long.refs, [{ ...ref, unit: "slide" }]);
  const [[t0, v0], , [t1, v1]] = paper.questions[0].chart.lines[0].points;
  assert.equal(mcq.options[mcq.correct - 1], `${(v1 - v0) / (t1 - t0)} L/s`);
});

test("rejects mismatched question types, choice index, duplicate options and marks", () => {
  const part = select.parts[0];
  for (const override of [
    { options: ["1 L/s", "2 L/s", "１ l/S"] },
    { options: ["1 L/s", "2 L/s", "1.00 L/s"] },
    { options: ["1 L/s", "2 L/s"] },
    { correct: 1 },
    { correct: 4 },
    { correct: undefined },
    { parts: [part, part] },
    { parts: [{ ...part, steps: part.steps.slice(1) }] },
    { refs: [] },
    { refs: [{ ...ref, page: 8 }] },
    { solution: "2 L/s" },
  ])
    assert.throws(
      () => request().validate(one({ ...select, ...override })),
      unsafe,
    );
  assert.throws(() => request().validate(one(analysis)), unsafe);
  assert.throws(
    () => request(1).validate(one({ ...analysis, correct: 1 })),
    unsafe,
  );
  assert.throws(
    () =>
      request(1).validate(one({ ...analysis, parts: analysis.parts.slice(1) })),
    unsafe,
  );
  assert.throws(() => request(1).validate(handout), unsafe);
  assert.throws(
    () => request().validate({ questions: [select, select] }),
    unsafe,
  );
});

test("no solution labels in prompts, options, chart labels or axes", () => {
  for (const override of [
    { stem: "Answer: B" },
    { options: ["1 L/s ✓", "2 L/s", "4 L/s"] },
    { parts: [{ ...select.parts[0], ask: "答案是第二项" }] },
    { chart: { ...chart, title: "Solution: B" } },
    { chart: { ...chart, x: "Answer: B" } },
    { chart: { ...chart, y: "答案是B" } },
    {
      chart: {
        ...chart,
        lines: [{ ...chart.lines[0], name: "Correct option is B" }],
      },
    },
  ])
    assert.throws(
      () => request().validate(one({ ...select, ...override })),
      unsafe,
      JSON.stringify(override),
    );
});

test("math delimiters, KaTeX errors, active content and invalid series fail closed", () => {
  for (const stem of [
    "$x+1",
    "$\\frac{3}$",
    "$\\badcommand{x}$",
    "<svg></svg>",
    "$\\href{https://example.org}{x}$",
    "A\u202eB",
  ]) {
    assert.throws(
      () => request().validate(one({ ...select, stem })),
      unsafe,
      stem,
    );
  }
  const line = chart.lines[0];
  for (const badLine of [
    { xs: [0], ys: [0] },
    { xs: [2, 2, 3] },
    { xs: [1, 0, 2] },
    { ys: [0, 1] },
    { ys: [0, 1, Infinity] },
    { ys: [0, 1, 1e8] },
  ]) {
    const bad = { ...chart, lines: [{ ...line, ...badLine }] };
    assert.throws(
      () => request().validate(one({ ...select, chart: bad })),
      unsafe,
    );
  }
  assert.throws(
    () =>
      request().validate(
        one({ ...select, chart: { ...chart, lines: [line, line] } }),
      ),
    unsafe,
  );
});

test("rejects copied source text, repeated prompts in one segment and prior books", () => {
  assert.throws(
    () => request().validate(one({ ...select, stem: sample.toUpperCase() })),
    unsafe,
  );
  const earlier = select.stem + " " + select.parts[0].ask;
  assert.throws(
    () => request(0, [earlier.toUpperCase()]).validate(one(select)),
    unsafe,
  );
  const pair = { ...plan, sections: [{ ...choice, count: 2 }] };
  assert.throws(
    () =>
      request(0, [], pair).validate({
        questions: [
          select,
          { ...select, stem: "  " + select.stem.toLowerCase() },
        ],
      }),
    unsafe,
  );
});

test("notes require course evidence and separate chapter, exercise and answer views", () => {
  const reading = validateNotes(handout);
  const lecture = project([reading], "notes");
  assert.deepEqual(lecture.questions, []);
  assert.equal(lecture.chapter.gaps, chapter.gaps);
  assert.equal(lecture.chapter.concepts[0].refs[0].unit, "slide");
  assert.equal(
    project([reading], "index").overview[0].index[0].refs[0].page,
    4,
  );
  assert.equal(project([reading], "paper").chapter, undefined);
  assert.deepEqual(
    project([reading], "key").questions[0].parts,
    analysis.parts,
  );
  const mockOnly = { source: 1, page: 3, excerpt: "Calculate the rate" };
  assert.throws(() => validateNotes(one(analysis)), unsafe);
  for (const bad of [
    { concepts: [{ ...chapter.concepts[0], refs: [mockOnly] }] },
    { index: [{ ...chapter.index[0], refs: [{ ...ref, page: 6 }] }] },
    { index: [{ ...chapter.index[0], detail: "$\\badcommand$" }] },
  ])
    assert.throws(
      () => validateNotes({ ...handout, chapter: { ...chapter, ...bad } }),
      unsafe,
    );
});

test("offline DeepSeek envelope preserves the full material and plan prefix between segments", async () => {
  const authority = createReviewedModelProofAuthority(
    await createConfiguredModelEvidenceRoot(templates, "deepseek"),
  );
  function preview(work) {
    const body = JSON.parse(
      previewTextModelBody(authority, {
        templateId: work.templateId,
        purpose: "intake_draft",
        maxOutputTokens: 8192,
        text: work.source,
        originalSha256: "2".repeat(64),
      }),
    );
    const [system, user] = body.messages;
    assert.equal(system.role, "system");
    assert.equal(user.role, "user");
    assert.equal(system.content.includes(sample), false);
    const { source } = JSON.parse(user.content);
    assert.deepEqual(Object.keys(JSON.parse(source)), [
      "domain",
      "mode",
      "pages",
      "plan",
      "unit",
      "previous",
    ]);
    assert.deepEqual(
      JSON.parse(source).pages.map(({ lines, ...meta }) => ({
        ...meta,
        text: Object.values(lines).join(""),
      })),
      pages,
    );
    assert.deepEqual(JSON.parse(source).plan, plan);
    const boundary = user.content.indexOf(',\\"unit\\":{');
    assert.ok(boundary > 0);
    return {
      system,
      prefix: user.content.slice(0, boundary),
      unit: JSON.parse(source).unit,
      history: JSON.parse(source).previous,
    };
  }
  const first = preview(request());
  const previous = Array.from(
    { length: 75 },
    (_, i) => i + " " + "x".repeat(170),
  );
  const next = preview(request(1, previous));
  assert.deepEqual(first.system, next.system);
  assert.equal(first.prefix, next.prefix);
  assert.notDeepEqual(first.unit, next.unit);
  assert.deepEqual(first.history, []);
  assert.deepEqual(
    next.history,
    previous.slice(-60).map((s) => s.slice(0, 120)),
  );
});

test("only restrained, non-repeating practice instructions can appear on the cover", () => {
  const rules = ["Show all intermediate calculations."];
  const confirmed = {
    ...plan,
    rules,
    unknown: "No official exam time supplied.",
  };
  const parsed = proposal().validate({
    plan: confirmed,
    evidence: [{ topic: "Rates", ref }],
  });
  assert.deepEqual(parsed.plan, confirmed);
  for (const bad of [Array(9).fill("Rule"), [""], ["x".repeat(201)]]) {
    assert.equal(blueprint.safeParse({ ...plan, rules: bad }).success, false);
  }
  for (const bad of [
    [...rules, rules[0].toUpperCase()],
    ["Official exam paper"],
    ["官方命题"],
    ["Correct option: B"],
    ["解析：选 B"],
  ])
    assert.throws(
      () => validatePlan({ ...plan, rules: bad }, "mock", true),
      unsafe,
    );
  assert.throws(
    () =>
      validatePlan(
        { ...plan, sections: [{ ...choice, instructions: "答案是第二项" }] },
        "mock",
      ),
    unsafe,
  );
});

const enriched = {
  ...select,
  topic: "Rates",
  strategy: "建议约五分钟。先找端点，再核对斜率的单位。",
  eliminations: [
    "Incorrect. Counting half the change gives one litre per second.",
    "Correct. The volume rises by eight litres in four seconds.",
    "Incorrect. The time interval is not the filling rate.",
  ],
  chart: {
    ...chart,
    caption: "Hypothetical volume (L) over elapsed time (s).",
  },
};
const referenceSheet = chapter.index;
test("strategy, topic, eliminations and formulae are private to their reading views", () => {
  const steps = [
    request().validate(wire({ ...one(enriched), formulae: referenceSheet })),
    request(1).validate(wire({ ...one(analysis), formulae: referenceSheet })),
  ];
  const key = project(steps, "key");
  const marked = key.questions[0];
  assert.equal(marked.topic, enriched.topic);
  assert.equal(marked.strategy, enriched.strategy);
  assert.deepEqual(marked.eliminations, enriched.eliminations);
  assert.deepEqual(project(steps, "review"), key);
  for (const part of ["paper", "sheet"]) {
    const reading = project(steps, part);
    assert.equal(reading.formulae, undefined);
    for (const field of [
      "topic",
      "strategy",
      "eliminations",
      "correct",
      "refs",
    ]) {
      assert.equal(Object.hasOwn(reading.questions[0], field), false);
    }
  }
  assert.equal(project(steps, "sheet").questions[0].chart, undefined);
  assert.equal(
    project(steps, "paper").questions[0].chart.caption,
    enriched.chart.caption,
  );
  assert.equal(key.formulae, undefined);
  assert.deepEqual(project(steps, "formula"), {
    questions: [],
    formulae: [{ ...referenceSheet[0], refs: [{ ...ref, unit: "slide" }] }],
  });
  assert.deepEqual(project([request().validate(one(select))], "formula"), {
    questions: [],
    formulae: [],
  });
});

test("formulae need real pages, reject solution labels and preserve supporting references when merged", () => {
  const entry = referenceSheet[0];
  for (const bad of [
    { ...entry, refs: [{ ...ref, source: 1 }] },
    { ...entry, detail: "Solution: 2 L/s" },
    { ...entry, detail: "$\\invalid$" },
  ]) {
    assert.throws(
      () => request().validate({ ...one(select), formulae: [bad] }),
      unsafe,
    );
  }
  assert.throws(
    () =>
      request().validate({ ...one(select), formulae: Array(9).fill(entry) }),
    unsafe,
  );
  assert.throws(
    () => validateNotes({ ...handout, formulae: referenceSheet }),
    unsafe,
  );
  const first = request().validate({ ...one(select), formulae: [entry] });
  const second = request(1).validate({
    ...one(analysis),
    formulae: [
      { ...entry, refs: [{ ...ref, excerpt: "volume per unit time" }] },
    ],
  });
  const output = project([first, second], "formula");
  assert.equal(output.formulae.length, 1);
  assert.equal(output.formulae[0].refs.length, 2);
  assert.equal(first.formulae[0].refs.length, 1);
});

test("rejects inconsistent eliminations, equivalent choices, out-of-scope topics and revealing captions", () => {
  const [a, b, c] = enriched.eliminations;
  for (const override of [
    { eliminations: [a, b] },
    { eliminations: [a, b, c, a] },
    { eliminations: [a, b, a] },
    { eliminations: [b, a, c] },
    { eliminations: ["B. " + a, b, c] },
    { options: ["1/2 L/s", "2 L/s", "0.50 L/s"] },
    { options: ["$\\frac{1}{2}$", "2 L/s", "50%"] },
    { options: ["A. 1 L/s", "2 L/s", "4 L/s"] },
    { topic: "Pressure" },
    { strategy: "   " },
    { chart: { ...chart, caption: "Option B is correct." } },
    { chart: { ...chart, caption: "答案：Ｂ" } },
    { chart: { ...chart, caption: "$\\boxed{2}$" } },
    { chart: { ...chart, caption: "x".repeat(301) } },
  ]) {
    assert.throws(
      () => request().validate(one({ ...enriched, ...override })),
      unsafe,
      JSON.stringify(override),
    );
  }
  assert.throws(
    () => request(1).validate(one({ ...analysis, eliminations: [a, b, c] })),
    unsafe,
  );
  const multi = { ...notes, topics: ["Rates", "Units"] };
  assert.throws(
    () =>
      request(1, [], multi, "notes").validate({
        ...handout,
        questions: [enriched],
      }),
    unsafe,
  );
  const mockOnly = { source: 1, page: 3, excerpt: "Calculate the rate" };
  assert.throws(
    () =>
      validateNotes({
        ...handout,
        questions: [{ ...enriched, refs: [mockOnly] }],
      }),
    unsafe,
  );
  assert.throws(
    () =>
      validateNotes({
        ...handout,
        chapter: {
          ...chapter,
          index: [{ ...referenceSheet[0], refs: [mockOnly] }],
        },
      }),
    unsafe,
  );
});

test("only explicit plotting tasks get a blank drawing area, with no prompt disclosure", () => {
  const asks = [
    "Sketch the changing volume.",
    "Plot $V$ against $t$.",
    "Draw a labelled graph.",
    "画出图像。",
    "Interpret the graph.",
    "Draw a conclusion from the chart.",
    "Do not sketch the curve.",
    "无需绘制曲线。",
  ];
  const parts = asks.map((ask) => ({ ...analysis.parts[0], ask }));
  const steps = [one({ ...analysis, parts })];
  const sheet = project(steps, "sheet");
  assert.deepEqual(
    sheet.questions[0].parts,
    asks.map((_, i) => ({
      ask: "",
      marks: 2,
      ...(i < 4 ? { drawing: true } : {}),
    })),
  );
  assert.deepEqual(
    project(steps, "paper").questions[0].parts,
    asks.map((ask) => ({ ask, marks: 2 })),
  );
});

test("confirmed ordered marks enforce each part, not just the total", () => {
  const withMarks = (n, i) => ({
    ...analysis.parts[i],
    marks: n,
    steps: [{ text: "Apply the stated rate.", marks: n }],
  });
  const shape = (...values) =>
    one({ ...analysis, parts: values.map(withMarks) });
  const structured = { ...written, marks: 10 };
  for (const constraint of [
    { partMarks: [4, 6] },
    { instructions: "Two parts: 4 marks and 6 marks." },
    { instructions: "Two subquestions worth 4 and 6 marks respectively." },
    { instructions: "两问，分值 4＋6 分" },
    { instructions: "(a) 4 marks (b) 6 marks" },
    { instructions: "两小问，分别 4 分和 6 分" },
    { instructions: "Part (a) [4], part (b) [6]." },
  ]) {
    const layout = { ...plan, sections: [{ ...structured, ...constraint }] };
    assert.ok(blueprint.safeParse(layout).success, JSON.stringify(constraint));
    const proposalOutput = proposal().validate({
      plan: layout,
      evidence: [{ topic: "Rates", ref }],
    });
    assert.deepEqual(
      proposalOutput.plan.sections[0].partMarks,
      [4, 6],
      JSON.stringify(constraint),
    );
    const { validate } = request(0, [], layout);
    for (const wrong of [[10], [6, 4], [5, 5], [4, 5]])
      assert.throws(() => validate(shape(...wrong)), unsafe);
    const result = validate(shape(4, 6));
    for (const part of ["paper", "sheet", "key", "review"])
      assert.deepEqual(
        project([result], part).questions[0].parts.map((p) => p.marks),
        [4, 6],
      );
    assert.deepEqual(
      project([result], "key").questions[0].parts.map((p) => p.answer),
      analysis.parts.map((p) => p.answer),
    );
  }
  for (const section of [
    { ...structured, partMarks: [5, 6] },
    { ...structured, partMarks: [10, 0] },
    { ...structured, partMarks: [4, 6], instructions: "6 + 4 marks" },
    { ...structured, partMarks: [4, 6], instructions: "Three subquestions" },
    { ...choice, partMarks: [1, 1] },
    { ...choice, optionCount: 8 },
    { ...structured, optionCount: 4 },
  ])
    assert.equal(
      blueprint.safeParse({ ...plan, sections: [section] }).success,
      false,
    );
  const equal = request(0, [], {
    ...plan,
    sections: [
      { ...structured, instructions: "Include two 5-mark subquestions." },
    ],
  });
  assert.throws(() => equal.validate(shape(4, 6)), unsafe);
  assert.ok(equal.validate(shape(5, 5)));
  const countOnly = request(0, [], {
    ...plan,
    sections: [{ ...structured, instructions: "Answer two parts." }],
  });
  assert.throws(() => countOnly.validate(shape(10)), unsafe);
  assert.ok(countOnly.validate(shape(4, 6)));
  assert.throws(
    () =>
      request(0, [], {
        ...plan,
        sections: [{ ...choice, optionCount: 4 }],
      }).validate(one(select)),
    unsafe,
  );
});

test("a settled partially valid group keeps good answers private and requests only the missing positions", () => {
  const selected = {
    ...plan,
    sections: [{ ...choice, count: 3, optionCount: 3 }],
  };
  const job = { input, progress: 0, count: 1, plan: selected };
  const first = structuredClone(select);
  const third = {
    ...select,
    stem: "Visitors compare the daily water consumption of two fountains.",
  };
  const bad = { ...select, correct: 3 };
  const work = generation(job, pages, []);
  const raw = { questions: [first, bad, third] };
  assert.throws(() => work.validate(raw), unsafe);
  const saved = work.validate(raw, true);
  assert.deepEqual(saved.questions, []);
  assert.equal(saved.pending.slots[1], null);
  assert.equal(saved.pending.slots[0].parts[0].answer, "2 L/s");
  const retry = generation(
    job,
    pages,
    [],
    JSON.parse(JSON.stringify(saved.pending)),
  );
  const prompt = JSON.parse(retry.source);
  assert.equal(prompt.unit.size, 1);
  assert.deepEqual(prompt.unit.indices, [1]);
  assert.equal(prompt.previous.length, 2);
  assert.ok(!retry.source.includes(first.parts[0].review));
  assert.throws(() => retry.validate(raw, true), unsafe);
  assert.throws(() => retry.validate(one(first), true), unsafe);
  assert.throws(() => retry.validate(one(bad), true), unsafe);
  const replace = {
    ...select,
    stem: "A windy day changes the delivery rate of a mechanical sprinkler.",
  };
  const finished = retry.validate(one(replace), true);
  assert.deepEqual(
    finished.questions.map((q) => q.stem),
    [first.stem, replace.stem, third.stem],
  );
  assert.equal(finished.pending, undefined);
});

test("light rewrites of sample and prior scenarios are rejected without banning generic math tasks", () => {
  const before =
    "A craft workshop produces 30 baskets and 5 wooden toys during each shift. Find productivity.";
  const similar = {
    ...select,
    stem: "During each shift a craft workshop produces 20 baskets and four wooden toys.",
  };
  assert.throws(() => request(0, [before]).validate(one(similar)), unsafe);
  const changed = structuredClone(pages);
  changed[0].text = "Q1. " + before + " (4 marks)";
  assert.throws(
    () =>
      generation({ input, progress: 0, count: 1, plan }, changed, []).validate(
        one(similar),
      ),
    unsafe,
  );
  assert.throws(
    () =>
      request(0, [
        "某手工车间每班生产30个篮子和5件木制玩具。求产量。",
      ]).validate(
        one({ ...select, stem: "某手工车间每班生产20个篮子和四件木制玩具。" }),
      ),
    unsafe,
  );
  assert.ok(
    request(0, ["已知函数 $f(x)=x^2$，请计算它的导数。"]).validate(
      one({ ...select, stem: "已知函数 $g(x)=3x$。" }),
    ),
  );
});

test("line references resolve against selected originals and support several citations per topic", () => {
  const examples = [
    {
      ...pages[0],
      text: "At a binding ceiling, sales cannot exceed available supply.",
    },
    pages[1],
  ];
  const work = generation({ input, count: 0, progress: 0 }, examples, []);
  const cited = { source: 1, page: 3, line: 1 };
  const answer = work.validate({
    plan: { ...plan, topics: ["Markets", "Rates"] },
    evidence: [
      { topic: 2, ref },
      { topic: 1, ref: cited },
      { topic: "Markets", ref },
      { topic: "Markets", ref: cited },
      { topic: "Rates", ref: cited },
      { topic: 2, ref: { source: 2, page: 4, line: 1 } },
    ],
  });
  assert.deepEqual(
    answer.evidence.map((e) => e.topic),
    ["Markets", "Markets", "Rates", "Rates", "Rates"],
  );
  assert.equal(answer.evidence[0].ref.excerpt, examples[0].text);
  const quote = work.validate({
    plan,
    evidence: [
      { topic: 1, ref: { source: 1, page: 3, excerpt: "A binding ceiling" } },
    ],
  }).evidence[0].ref;
  assert.equal(quote.excerpt, "a binding ceiling");
  for (const bad of [
    { topic: 2, ref },
    { topic: "unlisted", ref },
    { topic: 1, ref: { ...cited, line: 2 } },
    { topic: 1, ref: { ...cited, excerpt: "untrusted" } },
    { topic: 1, ref: { source: 1, page: 3, excerpt: "A non-binding ceiling" } },
  ]) {
    assert.throws(() => work.validate({ plan, evidence: [bad] }), unsafe);
  }
});

test("retain all material including supplementary characters and the final sentence in numbered lines", () => {
  const text =
    ("This is a long sentence. 这是合成的页码与数值。" + "𝛼".repeat(52)).repeat(
      12,
    ) + " The very last sentence.";
  const work = generation(
    { input, count: 0, progress: 0 },
    [{ ...pages[0], text }],
    [],
  );
  const lines = Object.values(JSON.parse(work.source).pages[0].lines);
  assert.equal(lines.join(""), text);
  assert.ok(lines.every((s) => s.length <= 100 && s.isWellFormed()));
  const result = work.validate({
    plan,
    evidence: [{ topic: 1, ref: { source: 1, page: 3, line: lines.length } }],
  });
  assert.ok(result.evidence[0].ref.excerpt.endsWith("last sentence."));
});

test("negative endorsement statements are not claims of official status", () => {
  for (const unknown of [
    "This is not an official exam.",
    "Not official exam material.",
    "本练习不是官方试卷，不代表学校官方命题。",
    "This is a non-official paper.",
  ])
    validatePlan({ ...plan, unknown }, "mock");
  for (const unknown of [
    "An official paper",
    "This is not official exam material. Official answer key.",
    "非官方试卷。官方命题。",
  ])
    assert.throws(() => validatePlan({ ...plan, unknown }, "mock"), unsafe);
});

test("reject verifiably wrong solved arithmetic in notes, solutions and worked steps", () => {
  for (const expression of [
    "$m=\\frac{17-3}{8-5}=\\frac{14}{3}=4$",
    "$2(4)+3=12$",
    "$14/3\\approx 4.6$",
  ]) {
    const wrong = structuredClone(handout);
    wrong.chapter.concepts[0].example = expression;
    assert.throws(() => validateNotes(wrong), unsafe);
  }
  const document = structuredClone(handout);
  document.chapter.concepts[0].example = "$14/3\\approx 4.67$";
  document.questions[0].parts[0].answer = "$m=4$";
  document.questions[0].parts[0].steps[0].text = "$m=14/3$";
  assert.throws(() => validateNotes(document), unsafe);
  document.questions[0].parts[0].answer = "$m=\\frac{14}{3}$";
  validateNotes(document);
});

test("a short provider response persists each valid position through repeated partial repairs", () => {
  const selected = { ...plan, sections: [{ ...choice, count: 10 }] };
  const job = { input, plan: selected, progress: 1, count: 1 };
  const start = (pending) => generation(job, pages, [], pending);
  const second = { ...select, stem: "River levels rise after rainfall." };
  const third = { ...select, stem: "A faucet slowly fills a metal basin." };
  const fourth = { ...select, stem: "A well supplies a greenhouse." };
  const work = start();
  assert.equal(work.unit.start, 6);
  assert.throws(() => work.validate(one(select)), unsafe);
  const partial = work.validate(one(select), true);
  assert.deepEqual(partial.questions, []);
  assert.deepEqual(partial.pending.slots.map(Boolean), [
    true,
    false,
    false,
    false,
  ]);
  const repair = start(structuredClone(partial.pending));
  assert.deepEqual(repair.unit.indices, [7, 8, 9]);
  assert.throws(() => repair.validate(one(select), true), unsafe);
  const partialAgain = repair.validate({ questions: [null, third] }, true);
  assert.deepEqual(partialAgain.pending.slots.map(Boolean), [
    true,
    false,
    true,
    false,
  ]);
  const last = start(structuredClone(partialAgain.pending));
  assert.deepEqual(last.unit.indices, [7, 9]);
  assert.equal(last.unit.size, 2);
  assert.equal(last.source.includes(select.parts[0].review), false);
  const output = last.validate({ questions: [second, fourth] }, true);
  assert.equal(output.pending, undefined);
  assert.deepEqual(
    output.questions.map((q) => q.stem),
    [select, second, third, fourth].map((q) => q.stem),
  );
  assert.throws(
    () => last.validate({ questions: [second, third, fourth] }, true),
    unsafe,
  );
  assert.throws(
    () => start().validate({ questions: [{ ...select, correct: 1 }] }, true),
    unsafe,
  );
});

test("final scalar answers agree with the worked result across answer and choice documents", () => {
  const solved = (answer, text = "$x=10/2=5$", ask = "Solve for $x$.") => ({
    stem: "An unknown value doubles to ten.",
    options: [],
    refs: [ref],
    parts: [
      {
        ask,
        answer,
        marks: 5,
        steps: [{ text, marks: 5 }],
        review: "Check by substitution.",
      },
    ],
  });
  for (const answer of ["4", "$4$", "The answer is 4.", "$x=4$", "x=4"]) {
    assert.throws(
      () => request(1).validate(one(solved(answer))),
      unsafe,
      answer,
    );
    assert.throws(
      () => validateNotes({ ...handout, ...one(solved(answer)) }),
      unsafe,
      answer,
    );
  }
  for (const value of ["$x=5$", "$x=10/2=5$. Therefore $x=5$."]) {
    assert.throws(() => request(1).validate(one(solved("x=4", value))), unsafe);
    request(1).validate(one(solved("5", value)));
  }
  request(1).validate(one(solved("5")));
  request(1).validate(one(solved("4.67", "$x=14/3$")));
  request(1).validate(one(solved("$y=4$", "$x=10/2=5$", "Find $y$.")));
  const q = solved("4");
  const options = ["4", "5", "6"];
  const mc = {
    ...q,
    options,
    correct: 1,
    parts: [
      {
        ...q.parts[0],
        marks: 2,
        steps: [{ ...q.parts[0].steps[0], marks: 2 }],
      },
    ],
  };
  assert.throws(() => request().validate(one(mc)), unsafe);
  const corrected = {
    ...mc,
    correct: 2,
    parts: [{ ...mc.parts[0], answer: "5" }],
  };
  request().validate(one(corrected));
  for (const repeated of ["$10/2$", "2+3", "$\\frac{15}{3}$"]) {
    assert.throws(
      () =>
        request().validate(
          one({ ...corrected, options: [repeated, "5", "6"] }),
        ),
      unsafe,
    );
  }
});

test("short concrete formula tasks cannot be copied or re-numbered across mock pages or papers", () => {
  const solve = (stem, ask) =>
    one({
      stem,
      options: [],
      refs: [ref],
      parts: [
        {
          ...analysis.parts[0],
          ask,
          marks: 5,
          answer: "4",
          steps: [{ marks: 5, text: "Isolate the unknown." }],
        },
      ],
    });
  const check = (sample, response, copied) => {
    const sources = [{ ...pages[0], text: sample }, pages[1]];
    for (const work of [
      generation({ input, plan, count: 1, progress: 1 }, sources, []),
      request(1, [sample]),
    ]) {
      if (copied) assert.throws(() => work.validate(response), unsafe, sample);
      else work.validate(response);
    }
  };
  const result = solve("Given $2x+3=11$.", "Find $x$.");
  check("Solve 2x + 3 = 11.", result, true);
  check("Q3. Solve $5x+7=27$ for x. [2 marks]", result, true);
  check("求解方程 $3x+1=13$。", result, true);
  check("Find x: $2x=8$.", solve("$3x=12$", "Solve."), true);
  check("Evaluate $2+2$.", solve("Calculate $3+1$.", "Give the value."), true);
  check(
    "Differentiate $x^2+2x$.",
    solve("Consider $x^{2}+2x$.", "Find its derivative."),
    true,
  );
  check(
    "Differentiate $x^2+2x$.",
    solve("Consider $x^{2}+2x$.", "Integrate."),
    false,
  );
  check("Solve $2x^2+3=11$.", result, false);
  check(
    "Use $y=mx+c$ to represent parcel fees.",
    solve("Use $y=mx+c$ to represent a ticket price.", "Find the intercept."),
    false,
  );
  check(
    "A factory outputs $q=2t+3$ units. Find the demand slope.",
    solve(
      "A water meter displays $q=3t+4$ after a reset.",
      "Find the maximum flow.",
    ),
    false,
  );
});

test("citations preserve signs and token boundaries in captured quotes and numbered lines", () => {
  const example = (text) =>
    generation({ input, count: 0, progress: 0 }, [{ ...pages[0], text }], []);
  const cite = (w, r) =>
    w.validate({
      plan,
      evidence: [{ topic: 1, ref: { source: 1, page: 3, ...r } }],
    }).evidence[0].ref.excerpt;
  const data = example(
    "A rise is not expected. A non-binding cap. The slope is −12.50% per day. 损失为- 43.5个百分点。",
  );
  for (const excerpt of [
    "12.50% per day",
    "2.50% per day",
    "−12.50",
    "binding cap",
    "expec",
    "43.5个百分点",
  ]) {
    assert.throws(() => cite(data, { excerpt }), unsafe, excerpt);
  }
  for (const excerpt of [
    "−12.50% per day",
    "non-binding cap",
    "- 43.5个百分点",
  ]) {
    assert.equal(cite(data, { excerpt }), excerpt);
  }
  const repeated = example("Rate = −8.25% previously. Now 8.25% annually.");
  assert.equal(cite(repeated, { excerpt: "8.25%" }), "8.25%");
  for (const mark of ["-", "−", "− ", "负"]) {
    for (let pad = 88; pad <= 104; pad++) {
      const token = mark + "123.45%";
      const text =
        "例".repeat(pad) +
        token +
        "为本节课给出的相对变化率，每年进行一次调整。";
      const work = example(text);
      const fragments = Object.values(JSON.parse(work.source).pages[0].lines);
      assert.equal(fragments.join(""), text);
      const index = fragments.findIndex((line) => line.includes(token));
      assert.ok(index >= 0, token + " split after " + pad);
      assert.ok(cite(work, { line: index + 1 }).includes(token));
    }
  }
});
