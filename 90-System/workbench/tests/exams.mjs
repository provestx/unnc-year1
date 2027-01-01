// Generated practice content only. No account, provider or coursework required.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const {
  examLanguage,
  translationTask,
  blueprint,
  schedule,
  score,
  readExam,
  writeExam,
  CONTRACT_VERSION,
  generation,
  validatePlan,
  parseIntakeModelJson,
  quoteExamFractions,
  normalizeExamContent,
  modelOutputDiagnostic,
  checkLinearChart,
  checkLinearChoice,
  createConfiguredModelEvidenceRoot,
  createReviewedModelProofAuthority,
  previewTextModelBody,
  guidedSource, replyGuide,
  templates,
  project,
} = await stage2Api(
  { after },
  {
    additionalExports: `
    export * from "./lib/exams/contract.ts";
    export {guidedSource, replyGuide} from "./cloud/model-reply-guide.ts";
    export { examLanguage } from "./lib/exams/language.ts";
    export { translationTask } from "./cloud/exams/language.ts";
    export { modelOutputDiagnostic } from "./lib/model-output-diagnostics.ts";
    export { quoteExamFractions, normalizeExamContent } from "./cloud/exams/fractions.ts";
    export { checkLinearChoice, checkLinearChart } from "./cloud/exams/linear.ts";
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
  const whole = { ...mock, from: 1, to: 128, allPages: true };
  const all = { ...create, input: { ...input, sources: [whole] } };
  assert.deepEqual(writeExam.parse(all), all);
  assert.equal(
    readExam.parse({ courseId, coverage: mock.versionId }).coverage,
    mock.versionId,
  );
  for (const sources of [
    [],
    [course],
    [mock, mock],
    [{ ...mock, from: 4 }],
    [{ ...mock, to: 2001 }],
    [{ ...whole, from: 2 }],
    [{ ...whole, to: undefined }],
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
    { id, coverage: mock.versionId },
    { courseId, coverage: mock.versionId, preview: mock.versionId },
    { courseId, coverage: mock.versionId, page: 1 },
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
        text: guidedSource(work.source, replyGuide(work.templateId)),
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
      "replyChecklist",
    ]);
    assert.match(JSON.parse(source).replyChecklist, /unit.size/);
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

test("bounded difficulty descriptions survive planning and confirmation without truncation", () => {
  for (const size of [172, 196, 400]) {
    const difficulty = "A".repeat(size);
    const result = proposal().validate({
      plan: { ...plan, difficulty },
      evidence: [{ topic: 1, ref }],
    });
    const cmd = {
      contractVersion: CONTRACT_VERSION,
      id,
      action: "confirm",
      plan: result.plan,
      count: 2,
      revision,
    };
    assert.equal(writeExam.parse(cmd).plan.difficulty, difficulty);
  }
  assert.ok(
    !blueprint.safeParse({ ...plan, difficulty: "A".repeat(401) }).success,
  );
});

test("a provable two-point model must have exactly one valid answer and consistent working", () => {
  const question = {
    stem: "A line passes through $(1,6)$ and $(4,15)$.",
    options: ["$h=3t+3$", "$h=3t-3$", "$h=t+5$", "$h=4t+2$"],
    correct: 1,
    refs: [ref],
    parts: [
      {
        ask: "Which model gives the height?",
        answer: "$h=3t+3$",
        steps: [
          { text: "$m=(15-6)/(4-1)=3$", marks: 1 },
          { text: "$h=3t+3$", marks: 1 },
        ],
        marks: 2,
        review: "检查两个坐标。",
      },
    ],
  };
  const incorrect = {
    ...question,
    options: ["$h=3t+4$", ...question.options.slice(1)],
    parts: [{ ...question.parts[0], answer: "$h=3t+4$" }],
  };
  const duplicate = {
    ...question,
    options: [...question.options.slice(0, 3), "$h=3(t+1)$"],
  };
  for (const invalid of [incorrect, duplicate])
    assert.throws(() => request().validate(one(invalid)), unsafe);
  request().validate(one(question));
  for (const stem of [
    "The function has $h(1)=6$, $h(4)=15$.",
    "At $t=1$, $h=6$ and at $t=4$, $h=15$.",
    question.stem,
  ]) {
    for (const [q, ok] of [
      [question, true],
      [incorrect, false],
      [duplicate, false],
    ]) {
      const { ask, steps } = q.parts[0];
      assert.equal(
        checkLinearChoice(stem, ask, q.options, q.correct, steps),
        ok,
        stem,
      );
    }
    assert.equal(
      checkLinearChoice(stem, question.parts[0].ask, question.options, 1, [
        { text: "$h=3t+1$" },
      ]),
      false,
    );
  }
  const job = {
    input,
    progress: 0,
    count: 1,
    plan: { ...plan, sections: [{ ...choice, count: 2, optionCount: 4 }] },
  };
  const group = generation(job, pages, []);
  assert.equal(JSON.parse(group.source).unit.required.questions, 2);
  const other = { ...select, options: [...select.options, "12 L/s"] };
  const raw = { questions: [incorrect, other, question, duplicate] };
  assert.throws(() => group.validate(raw), unsafe);
  const checked = group.validate(raw, true);
  assert.deepEqual(
    checked.questions.map((q) => q.stem),
    [question.stem, other.stem],
  );
  assert.equal(checked.questions[0].parts[0].answer, "$h=3t+3$");
  const repair = group.validate(
    { questions: [incorrect, other, duplicate, incorrect] },
    true,
  );
  assert.deepEqual(repair.pending.slots.map(Boolean), [false, true]);
});

test("repair only bare rational coordinates and answer literals before strict parsing", () => {
  const quote = quoteExamFractions;
  const raw =
    '{"xs":[0,1/2,2/3,3/4,4/5,5/6,6/7,7/8,8/9,9/10,10/11,11/12],"ys":[-1 / 2,0.5],"answer":14/3}';
  assert.throws(() => parseIntakeModelJson(raw));
  assert.equal(
    quote(String.raw`{"answer":"$\frac{12}{5}$"}`),
    String.raw`{"answer":"$\\frac{12}{5}$"}`,
  );
  const fixed = quote(raw);
  assert.equal(quote(fixed), fixed);
  const parsed = parseIntakeModelJson(fixed);
  assert.equal(parsed.xs[11], "11/12");
  assert.equal(parsed.ys[0], "-1/2");
  assert.equal(parsed.answer, "14/3");
  const untouched = JSON.stringify({
    citation: '"xs":[2/3]',
    answer: "$\\frac{2}{3}$",
    name: "3/4",
  });
  assert.equal(quote(untouched), untouched);
  for (const invalid of [
    '{"xs":[1/0]}',
    '{"xs":[1/3 +2]}',
    '{"marks":1/3}',
    '{"xs":[1/2],"xs":[1/2]}',
    '{"ys":[1/2]} another',
  ])
    assert.throws(() => parseIntakeModelJson(quote(invalid)));
  const value = structuredClone(select);
  value.chart.lines[0].xs = [0, "4/2", 4];
  const inputText = JSON.stringify(one(value)).replace('"4/2"', "4/2");
  const result = request().validate(parseIntakeModelJson(quote(inputText)));
  assert.deepEqual(
    result.questions[0].chart.lines[0].points,
    plotted.lines[0].points,
  );
  for (const bad of ["1/0", "Math.random()", "2+2", "4/2 xyz"]) {
    value.chart.lines[0].xs[1] = bad;
    assert.throws(() => request().validate(one(value)), unsafe);
  }
});

test("supply and demand data must satisfy each explicit equation on the labelled axes", () => {
  const fig = {
    x: "Quantity (Q)",
    y: "Price (P)",
    lines: [
      {
        name: "Demand",
        points: [
          [0, 50],
          [40, 30],
          [100, 0],
        ],
      },
      {
        name: "Supply",
        points: [
          [20, 0],
          [40, 10],
          [80, 30],
        ],
      },
    ],
  };
  const incorrect = structuredClone(fig);
  incorrect.lines[0].points[1][1] = 29;
  for (const text of [
    "$Q_d=100-2P$ and $Q_s=20+2P$.",
    "需求 $Q_{d}=100-2P$，供给 $Q_{s}=20+2P$。",
    "Inverse demand P=50-Q/2 and supply P=Q/2-10.",
  ]) {
    assert.equal(checkLinearChart(text, fig), true);
    assert.equal(checkLinearChart(text, incorrect), false, text);
  }
  const notes = structuredClone(handout);
  const topic = notes.chapter.concepts[0];
  topic.example = "Demand $Q_d=100-2P$ and supply $Q_s=20+2P$.";
  topic.chart = {
    title: "Supply",
    x: fig.x,
    y: fig.y,
    lines: [{ name: "Supply", xs: [20, 40, 80], ys: [0, 10, 30] }],
  };
  validateNotes(notes);
  topic.chart.lines[0].ys[2] = 31;
  assert.throws(() => validateNotes(notes), unsafe);
});

test("bilingual explanations include reasoning and Chinese review, while an English-only plan stays English", () => {
  const notePlan = {
    ...notes,
    language: "English questions, bilingual English and Chinese explanations",
  };
  const validate = (d) => request(0, [], notePlan, "notes").validate(d);
  const d = structuredClone(handout);
  d.chapter.concepts[0].body += " 先求体积变化，再除以时间。";
  const p = d.questions[0].parts[0];
  const second = d.questions[0].parts[1];
  second.steps[0].text += " 列出到达指定体积时的方程。";
  p.answer = "The volume grows steadily.\n体积匀速增加。";
  p.steps[0].text += " Use the initial value and slope.";
  validate(d);
  for (const override of [
    { review: "Check the rate." },
    { answer: "The volume grows steadily." },
    { steps: [{ marks: 2, text: "Use the slope and intercept." }] },
  ]) {
    const fail = structuredClone(d);
    Object.assign(fail.questions[0].parts[0], override);
    assert.throws(() => validate(fail), unsafe);
    request(0, [], { ...notes, language: "English only" }, "notes").validate(
      fail,
    );
  }
});

test("a derived equation must agree with the selected model even for narrative measurements", () => {
  const options = ["$h=2.5t+3$", "$h=3t+2.5$", "$h=6t+3$", "$h=24t+3$"];
  const steps = [
    { text: "The rate is $m=(27-3)/8=3$." },
    { text: "Hence $h=3t+3$. 因此得到直线方程。" },
  ];
  for (const stem of [
    "The height rises linearly from $(0,3)$ to $(8,27)$.",
    "A tank starts at height 3 and reaches height 27 after eight minutes at a constant rate.",
  ]) {
    const verify = (answers, working) =>
      checkLinearChoice(
        stem,
        "Which expression gives the height?",
        answers,
        1,
        working,
      );
    assert.equal(verify(options, steps), false);
    const fixed = ["$h=3(t+1)$", ...options.slice(1)];
    assert.equal(
      verify(fixed, [...steps, { text: "Reject $h=2.5t+3$." }]),
      true,
    );
    assert.equal(verify([...fixed.slice(0, 3), "$h(t)=3+3t$"], steps), false);
  }
});

test("price controls leave labelled demand and supply equations in force", () => {
  const area =
    "Demand $Q_d=24-2P$ and supply $Q_s=3P-6$. After a ceiling at $P=4$, compare demand and supply.";
  const correct = {
    x: "Quantity",
    y: "Price",
    lines: [
      {
        name: "$Q_d$",
        points: [
          [0, 12],
          [12, 6],
          [16, 4],
          [24, 0],
        ],
      },
      {
        name: "$Q_s$",
        points: [
          [0, 2],
          [6, 4],
          [12, 6],
        ],
      },
    ],
  };
  assert.equal(checkLinearChart(area, correct), true);
  for (const [index, points] of [
    [
      [5, 7],
      [12, 0],
    ],
    [
      [0, -2],
      [5, 1],
      [14, 4],
    ],
  ].entries()) {
    const wrong = structuredClone(correct);
    wrong.lines[index].points = points;
    assert.equal(checkLinearChart(area, wrong), false);
  }
});
test("renamed variables retain their relationships and the requested operation", async (t) => {
  const { originality } = await stage2Api(t, {
    additionalExports:
      'export { originality } from "./cloud/exams/originality.ts";',
  });
  for (const [stem, ask, expected] of [
    ["Given $2z+3z=20$.", "Find $z$.", false],
    ["Given $2z+3w=20$.", "Find $z$.", true],
    ["Given $2z+3z=20$.", "Graph this equation.", true],
  ]) {
    const sample = "Solve $3x+4x=35$.";
    for (const check of [
      originality([], [sample]),
      originality([{ role: "mock", text: sample }], []),
    ])
      assert.equal(check({ stem, parts: [{ ask }] }), expected, stem + ask);
  }
});

test("source budgets and numbered citations cannot change a signed amount or cite punctuation", async (t) => {
  const { sourcePrefix, citations } = await stage2Api(t, {
    additionalExports:
      'export { sourcePrefix, citations } from "./cloud/exams/citations.ts";',
  });
  const header = "例".repeat(94);
  const locator = { source: 1, page: 3 };
  const source = (text) => citations([{ ...pages[0], text }]);
  for (const amount of [
    "−1,\n234.50%",
    "负1 234.50%",
    "- 1,234.\n50%",
    "−1\n234.50%",
  ]) {
    const text = header + amount + "为课件所述年度变化。";
    const canonical = amount.replace(/\s+/g, " ");
    const normalized = text.replace(/\s+/g, " ");
    for (let i = 1; i < canonical.length; i++)
      assert.equal(sourcePrefix(normalized, header.length + i), header);
    const { numbered, bind } = source(text);
    const chunks = Object.values(numbered[0].lines);
    assert.equal(chunks.join(""), text);
    const index = chunks.findIndex((s) => s.includes(amount));
    assert.ok(index >= 0, amount);
    assert.ok(bind({ ...locator, line: index + 1 }).excerpt.includes(amount));
    assert.equal(bind({ ...locator, excerpt: canonical }).excerpt, canonical);
    for (const excerpt of [
      "234.50%",
      "234. 50%",
      "50%为课件",
      canonical.slice(1).trim(),
    ])
      assert.throws(() => bind({ ...locator, excerpt }), unsafe, excerpt);
  }
  const long = "a".repeat(101) + ".";
  const { bind } = source(long);
  assert.throws(() => bind({ ...locator, line: 2 }), unsafe);
  assert.throws(
    () => source("....").bind({ ...locator, excerpt: "...." }),
    unsafe,
  );
  assert.equal(sourcePrefix("Intro nextWord", 9), "Intro");
  const full = "材料".repeat(3417) + "。";
  assert.equal(sourcePrefix(full, 6835), full);
  assert.equal(Object.values(source(full).numbered[0].lines).join(""), full);
});
test("only comparable, unambiguous final economic conclusions contradict each other", async (t) => {
  const { consistentDirection } = await stage2Api(t, {
    additionalExports:
      'export { consistentDirection } from "./cloud/exams/direction.ts";',
  });
  const check = (answer, step) => consistentDirection(answer, [{ text: step }]);
  for (const [answer, step] of [
    ["Quantity demanded rises.", "Thus quantity demanded falls."],
    ["需求量上升。", "需求量下跌。"],
    ["Quantity supplied decreases.", "供给量将增加。"],
    ["A shortage of 20 units.", "This creates a surplus."],
    ["市场短缺。", "Excess supply."],
    ["Binding.", "Non-binding."],
    ["The ceiling is non‑binding.", "价格上限有约束力。"],
  ]) {
    assert.equal(check(answer, step), false, answer);
    assert.equal(check(step, answer), false, step);
    assert.equal(check(answer, answer), true);
  }
  for (const [answer, step] of [
    ["Quantity demanded rises.", "Supply falls."],
    ["Demand rises.", "Quantity demanded falls."],
    [
      "Quantity demanded rises.",
      "If the price increases, quantity demanded falls.",
    ],
    ["Demand rises.", "Demand falls in case B."],
    ["需求量上升。", "需求量下降的说法是错误的。"],
    ["Binding.", "It is not non-binding."],
    ["The ceiling is binding.", "The floor is non-binding."],
    ["A shortage.", "Consumer surplus rises."],
    ["Demand rises.", "Aggregate demand falls."],
    [
      "Quantity demanded rises in market A.",
      "Quantity demanded falls in market B.",
    ],
    ["A surplus.", "This eliminates the shortage."],
    ["A surplus.", "A shortage?"],
    ["A shortage.", "A surplus or a shortage is possible."],
    ["A shortage.", "It was a surplus initially."],
    ["Binding.", "The computed price is 8."],
  ])
    assert.equal(check(answer, step), true, step);
  assert.equal(
    consistentDirection("Demand rises.", [
      { text: "Demand falls." },
      { text: "Demand rises." },
    ]),
    true,
  );
});

test("worked checks bind the requested value, never the last substitution", async (t) => {
  const { checkWorkedAnswer: check } = await stage2Api(t, {
    additionalExports:
      'export {checkWorkedAnswer} from "./cloud/exams/calculation.ts";',
  });
  assert.equal(
    check("14 whole hours, costing 98? No: the answer is 11 hours.", [
      { text: "The largest feasible booking is 11 hours." },
    ]),
    false,
  );
  assert.equal(
    check("11 hours.", [{ text: "14 hours? No: the answer is 11 hours." }]),
    true,
  );
  for (const [stem, ask, steps, yes, no] of [
    [
      "$2x=10$",
      "Find $x$.",
      ["$x=5$", "Check: $2(5)=10$."],
      ["5", "$x=5$"],
      ["10", "x=10"],
    ],
    ["$2x=10$", "Find $x$.", ["$x=4$"], [], ["4", "5"]],
    ["$3(x-2)=x+8$", "Find $x$.", ["Isolate the unknown."], ["7"], ["6"]],
    [
      "$3x=14$",
      "Find x exactly.",
      ["$x=\\frac{14}{3}$", "$3\\cdot\\frac{14}{3}=14$"],
      ["$14/3$", "$\\frac{28}{6}$"],
      ["14", "4.67"],
    ],
    [
      "$3x=14$",
      "Find x to two decimal places.",
      ["$x=14/3$"],
      ["4.67"],
      ["4.66"],
    ],
    ["$f(x)=3x+1$", "Find $f(2)$.", ["$f(2)=3(2)+1=7$", "$x=2$"], ["7"], ["2"]],
    ["$f(x)=3x+1$", "Find $f(2)$.", ["$f(2)=8$"], [], ["8"]],
    [
      "$f(x)=3x+1$",
      "Solve $f(x)=7$ for x.",
      ["$x=2$", "$3(2)+1=7$"],
      ["2"],
      ["7"],
    ],
    ["$z=3+4i$", "Find $|z|$.", ["$|z|=5$", "$3^2+4^2=25$"], ["5"], ["25"]],
    [
      "$2z=6+4i$",
      "Find $z$.",
      ["$z=3+2i$", "$2(3+2i)=6+4i$"],
      ["3+2i"],
      ["6+4i"],
    ],
    [
      "$z=3-4i$",
      "Find the imaginary part of $z$.",
      ["$\\Im(z)=-4$", "$\\Re(z)=3$"],
      ["-4"],
      ["3"],
    ],
    [
      "$x+y=7$, $x-y=3$",
      "Find y.",
      ["$x=5$", "$y=2$", "$5+2=7$"],
      ["2"],
      ["7", "5"],
    ],
    ["$x=5$, $y=2$", "Calculate $x+y$.", ["$x+y=7$", "$y=2$"], ["7"], ["2"]],
    ["$x^2=25$", "Give one root.", ["$x=5$", "$x=-5$"], ["5", "-5"], []],
    ["$2x=10$", "Which choice is NOT a solution?", ["$x=5$"], ["4"], []],
  ])
    for (const [expected, answers] of [
      [true, yes],
      [false, no],
    ])
      for (const a of answers)
        assert.equal(
          check(
            a,
            steps.map((text) => ({ text })),
            ask,
            stem,
          ),
          expected,
          [ask, a].join(" "),
        );
  assert.equal(
    check("5", [{ text: "$x=5$" }], "Find x.", "$2x=10$", ["5", "x=10/2", "6"]),
    false,
  );
});

test("negated endorsement and solution instructions preserve the positive guards", () => {
  const proposed = {
    ...plan,
    unknown: "Based on a specimen rather than an official examination.",
    rules: ["No worked answer is required."],
  };
  validatePlan(proposed, "mock");
  for (const rule of [
    "No worked answer is required. The answer is B.",
    "Official examination rules.",
    "No worked answer is 3.",
  ])
    assert.throws(
      () => validatePlan({ ...proposed, rules: [rule] }, "mock"),
      unsafe,
    );
});
test("recompute intersections, equilibrium and shortage from stated data", () => {
  const q = (stem, ask, answer, work, options = []) => ({
    stem,
    options,
    refs: [ref],
    ...(options.length ? { correct: 1 } : {}),
    parts: [
      {
        ask,
        answer,
        marks: options.length ? 2 : 5,
        steps: [{ text: work, marks: options.length ? 2 : 5 }],
        review: "核对输入值。",
      },
    ],
  });
  const market = "Demand $P=20-2Q$ and supply $P=4+Q$.",
    goal = "Find the equilibrium (Q,P).";
  const check = (question) =>
    request(question.options.length ? 0 : 1).validate(one(question));
  for (const faulty of [
    q(market, goal, "$(5,10)$", "$(5,10)$"),
    q(
      market,
      goal + " At a price ceiling of 6, explain the shortage.",
      "$(16/3,28/3)$",
      "$(16/3,28/3)$",
    ),
    q(
      "Two tariffs have $A(x)=6x+14$ and $B(x)=8x+4$.",
      "Find the intersection.",
      "$(6,50)$",
      "$(5,44)$",
    ),
    q(
      "Demand $Q_d=50-2P$, supply $Q_s=8+P$. A price ceiling of 9 applies.",
      "Find the shortage.",
      "18",
      "$32-17=15$",
      ["18", "13", "8", "5"],
    ),
    q(
      "At this price, $Q_d=32$ and $Q_s=17$.",
      "Find the shortage.",
      "13",
      "$32-17=15$",
      ["13", "18", "8", "5"],
    ),
  ])
    assert.throws(() => check(faulty), unsafe, faulty.stem);
  check(q(market, goal, "$(16/3,28/3)$", "$(16/3,28/3)$"));
  const verified = check(
    q(
      "Demand $P=27-Q$ and supply $P=3+Q$.",
      "Find the equilibrium price.",
      "15 credits per unit",
      "$P=15$",
      ["15", "14", "8", "5"],
    ),
  );
  assert.equal(verified.questions[0].parts[0].answer, "15");
});
test("compact numerical questions produce paper, chart, choices and awards from the same inputs", () => {
  const compact = (type, values, targets, extra = {}) => ({
    topic: plan.topics[0],
    stem: "A village co-operative is planning its next delivery.",
    refs: [ref],
    model: { type, values, targets, ...extra },
  });
  const market = { type: "market", values: [20, 2, 4, 1] };
  const rows = [
    ["line", [0, 3, 8, 27], ["equation"], "$y=(3)x+(3)$"],
    ["line", [1, 0, 4, 14], ["slope"], "$14/3$"],
    ["market", [27, 1, 3, 1], ["price"], "$15$"],
    ["market", [27, 1, 3, 1], ["quantity"], "$12$"],
    ["market", [20, 2, 4, 1], ["shortage"], "$5$"],
    ["lines", [6, 14, 8, 4], ["intersection"], "$(5,44)$"],
    ["quadratic", [-2, 3, 10, 2], ["vertex"], "$(3,10)$"],
  ];
  for (const [type, values, targets, answer] of rows) {
    const item = compact(
      type,
      values,
      targets,
      type === "market" ? { cap: 6 } : {},
    );
    const v = request().validate(one(item)).questions[0];
    assert.doesNotMatch(
      v.parts[0].ask,
      /explain|identify the type|解释|判断极值/u,
    );
    assert.equal(v.eliminations.length, 4);
    for (const [i, proof] of v.eliminations.entries()) {
      assert.ok(proof.startsWith(v.options[i]));
      assert.match(proof.slice(v.options[i].length), /\$.+?\$/u);
      assert.match(proof, /\p{Script=Han}/u);
    }
    assert.equal(v.options[v.correct - 1], answer);
    assert.equal(v.parts[0].answer, answer);
    assert.equal(v.options.length, 4);
    assert.equal(new Set(v.options).size, 4);
    assert.equal(
      v.parts[0].steps.reduce((a, b) => a + b.marks, 0),
      2,
    );
  }
  // A line equation contains its slope. Both real planning variants
  // have a single verifiable answer without discarding either constraint.
  for (const targets of [
    ["slope", "equation"],
    ["equation", "slope"],
  ]) {
    const item = compact("line", [0, 14, 4, 30], targets);
    const q = request().validate(one(item)).questions[0];
    assert.equal(q.parts.length, 1);
    assert.equal(q.parts[0].marks, 2);
    assert.equal(q.options[q.correct - 1], "$y=(4)x+(14)$");
    assert.match(q.parts[0].ask, /slope/i);
    assert.match(q.parts[0].steps[0].text, /m=.*=4/);
    assert.equal(new Set(q.options).size, 4);
  }
  for (const targets of [
    ["slope", "slope"],
    ["slope", "price"],
    ["equation", "vertex"],
  ])
    assert.throws(
      () => request().validate(one(compact("line", [0, 14, 4, 30], targets))),
      unsafe,
    );
  const capped = compact("market", [42, 1, 0, 1], ["shortage"], { cap: 13 });
  const priceControl = request(0, [], {
    ...plan,
    language: "English",
  }).validate(one(capped)).questions[0];
  assert.doesNotMatch(JSON.stringify(priceControl), /\p{Script=Han}|1Q|0\+Q/u);
  for (const [i, option] of priceControl.options.entries()) {
    const quantity = 13 + Number(option.slice(1, -1));
    assert.ok(
      priceControl.eliminations[i].includes(
        "$" + quantity + "$. Demand is $29$.",
      ),
    );
    assert.equal(quantity === 29, i + 1 === priceControl.correct);
  }
  const selection = {
    ...plan,
    language: "English with bilingual explanations",
    sections: [{ ...written, marks: 8, partMarks: [4, 4] }],
  };
  for (const [item, expected] of [
    [
      compact("line", [0, 14, 4, 30], ["slope", "equation"]),
      ["$4$", "$y=(4)x+(14)$"],
    ],
    [
      compact(market.type, market.values, ["equilibrium", "shortage"], {
        cap: 6,
      }),
      ["$(16/3,28/3)$", "$5$"],
    ],
    [
      compact("quadratic", [-2, 3, 10, 2], ["vertex", "span"]),
      ["$(3,10)$", "$4$"],
    ],
  ]) {
    const doc = request(0, [], selection).validate(one(item));
    const q = doc.questions[0];
    assert.deepEqual(
      q.parts.map((p) => p.answer),
      expected,
    );
    assert.deepEqual(
      q.parts.map((p) => p.marks),
      [4, 4],
    );
    assert.ok(q.chart?.lines.length);
    assert.doesNotMatch(
      JSON.stringify(project([doc], "paper")),
      /"answer"|"steps"|"model"/,
    );
  }
});
test("compact originality follows the visible parameters and target across books, stories and languages", async (t) => {
  const { originality, compileQuestion } = await stage2Api(t, {
    additionalExports:
      'export {originality} from "./cloud/exams/originality.ts"; export {compileQuestion} from "./cloud/exams/numerical.ts";',
  });
  const recipe = (type, values, targets, cap, zh = false) =>
    compileQuestion(
      {
        topic: "Models",
        stem: zh
          ? "研究人员观察一座水库的变化。"
          : "An observation team plans an experiment at an isolated island weather station. "
              .repeat(2)
              .trim(),
        refs: [{ source: 1, page: 1, line: 1 }],
        model: { type, values, targets, cap },
      },
      { language: zh ? "中文" : "English" },
      undefined,
    );
  const prior = (q) => q.parts.map(({ ask }) => q.stem + " " + ask);
  const market = [42, 3, 6, 3],
    parabola = [-2, 3, 10, 2];
  for (const [type, values, goal, change, cap] of [
    ["line", [-2, 6, 5, -3], "slope", [0, 6, 5, -3]],
    ["line", [0, 3, 8, 27], "equation", [0, 3, 8, 24]],
    ["lines", [-2, 14, 8, 4], "intersection", [-2, 14, 8, 5]],
    ["quadratic", parabola, "vertex", [-2, 4, 10, 2]],
    ["quadratic", parabola, "span", [-2, 3, 10, 3]],
    ["market", market, "price", [42, 3, 7, 3]],
    ["market", market, "quantity", [42, 4, 6, 3]],
    ["market", [42, 1, 0, 1], "equilibrium", [42, 1, 0, 2]],
    ["market", market, "shortage", [44, 3, 6, 3], 12],
  ]) {
    const original = recipe(type, values, [goal], cap);
    const changed = recipe(type, change, [goal], cap);
    const renamed = recipe(type, values, [goal], cap, true);
    const history = prior(original);
    assert.ok(history[0].length > 120);
    for (const gate of [
      originality([], history),
      originality([{ role: "mock", text: history[0] }], []),
    ]) {
      assert.equal(gate(renamed), false, goal + " copied");
      assert.equal(gate(changed), true, goal + " distinct values");
    }
    const batch = originality([], []);
    assert.ok(batch(original));
    assert.equal(batch(renamed), false, goal + " same batch");
  }
  const history = prior(
    recipe("market", market, ["equilibrium", "shortage"], 12),
  );
  const gate = originality([], history);
  // The second part matches. A rejection must not remember its new first part.
  assert.equal(
    gate(recipe("market", market, ["price", "shortage"], 12, true)),
    false,
  );
  assert.ok(gate(recipe("market", market, ["price"])));
  assert.ok(gate(recipe("market", market, ["quantity"])));
  assert.ok(gate(recipe("market", market, ["shortage"], 13)));
  assert.equal(
    gate(recipe("market", market, ["equilibrium"], undefined, true)),
    false,
  );
  const bare = (q) => ({ ...q, stem: q.stem.slice(q.stem.indexOf("Demand")) });
  const empty = originality(
    [],
    prior(bare(recipe("market", market, ["price"]))),
  );
  assert.ok(empty(bare(recipe("market", [45, 3, 6, 3], ["price"]))));
  assert.equal(empty(recipe("market", market, ["price"])), false);
  const lines = originality(
    [],
    prior(recipe("lines", [2, 3, 4, 1], ["intersection"])),
  );
  assert.equal(
    lines(recipe("lines", [4, 1, 2, 3], ["intersection"], undefined, true)),
    false,
  );
});
test("decimal solutions, rounded answers and independent single-choice verification", async (t) => {
  const { checkWorkedAnswer: check, checkCalculations } = await stage2Api(t, {
    additionalExports:
      'export {checkWorkedAnswer, checkCalculations} from "./cloud/exams/calculation.ts";',
  });
  for (const [stem, ask, answer, steps, options, expected] of [
    ["2x=10", "Find x.", "4.0", ["x=4.0"], [], false],
    ["$x^2=25$, $x>0$.", "Find x.", "5", [], ["5", "-5", "2"], true],
    ["$x^2=25$, $x<0$.", "Find x.", "5", [], ["5", "-5", "2"], false],
    ["", "Solve for x in 2x=10.", "4.0", [], [], false],
    ["2x=10", "Find x.", "4.0 (1 d.p.)", [], [], false],
    ["7x=235", "Find x.", "33.57 kg (2 d.p.)", ["x=235/7"], [], true],
    ["7x=235", "Find x.", "33.6 kg (2 d.p.)", [], [], false],
    [
      "7x=235",
      "Find x to two decimal places.",
      "33.57",
      ["7(33.57) ≈ 235"],
      [],
      true,
    ],
    [
      "2x=10",
      "Which is the correct answer?",
      "4.0",
      [],
      ["4.0", "3", "2"],
      false,
    ],
    ["2x=10", "Find x.", "5", [], ["4.0", "3", "2"], false],
    ["2x=10", "Find x.", "5 kg", [], ["5 kg", "5000 g", "4 kg"], false],
    ["2x=10", "Find x.", "5", [], ["5", "5", "4"], false],
    ["2x=10", "What is the value of x^2?", "25", [], [], true],
    [
      "7x=235",
      "Find x to two decimal places.",
      "33.57 units",
      ["$x=\\frac{235}{7}\\approx 33.57$"],
      [],
      true,
    ],
    [
      "7x=235",
      "Find x to two decimal places.",
      "33.57",
      ["$x=33.571428$"],
      [],
      true,
    ],
    [
      "7x=235",
      "Find x to two decimal places.",
      "33.57",
      ["$x=235/7$"],
      ["33.57", "33.6", "33.51"],
      true,
    ],
    [
      "7x=235",
      "Find x to two decimal places.",
      "33.57",
      ["$x=235/7$"],
      ["33.57", "235/7", "33.51"],
      false,
    ],
    ["2x=10", "Find x.", "5.0", ["x=5.0"], [], true],
    ["2x=10", "Find x.", "≈4.0", [], [], false],
    ["2x=10", "Find x.", "x = 4.0 kg", [], [], false],
    ["2x=10", "Find x.", "$x = 5.0\\,\\mathrm{kg}$", [], [], true],
    ["2x=10", "Find x.", "$x = 4.0\\,\\mathrm{kg}$", [], [], false],
    ["2x=10", "Find x.", "5.0", ["x=4.0"], [], false],
    ["2x=10", "Find x.", "4.0", [], ["4.0", "3.0", "2.0"], false],
    [
      "2x=10",
      "Which value of x is correct?",
      "4.0",
      [],
      ["4.0", "5.0", "2.0"],
      false,
    ],
    ["2x=10", "Which is a solution?", "5.0", [], ["5.0", "x=10/2", "4"], false],
    ["x^2=25", "Which is a solution?", "5", [], ["5", "-5", "4"], false],
    [
      "x^2=25",
      "Which is a possible solution?",
      "5",
      [],
      ["5", "-5", "4"],
      false,
    ],
    [
      "x^2=25",
      "Which is a positive solution?",
      "5",
      [],
      ["5", "-5", "4"],
      true,
    ],
    ["x^2=25", "Give one root.", "5", ["x=-5"], [], true],
    ["x^2=25", "Which is NOT a solution?", "4", [], ["5", "-5", "4"], true],
    ["$3x=14$", "Find x to two decimal places.", "4.67", ["x=14/3"], [], true],
    ["$3x=14$", "Find x to two decimal places.", "4.7", [], [], false],
    ["$3x=14$", "Find x to two decimal places.", "4.66", [], [], false],
    ["$3x=14$", "Find x exactly.", "4.67", [], [], false],
    [
      "$3x=14$",
      "Find x to two decimal places.",
      "4.67",
      [],
      ["4.67", "4.7", "4.68"],
      true,
    ],
    ["7x=235", "Find x to 2 d.p.", "33.57", ["x=235/7"], [], true],
    ["7x=235", "Find x to 2 d.p.", "33.56", [], [], false],
    ["7x=235", "求 x，保留两位小数。", "33.57", [], [], true],
    ["7x=235", "求 x，保留两位小数。", "33.6", [], [], false],
    ["", "Solve 2x=10 for x.", "4.0", [], [], false],
    ["2x=10", "Find x+1.", "6", [], [], true],
    ["2x=10", "Find x.", "5", ["Check: 2(5)=10."], ["5", "6", "7"], true],
    ["5x=2", "Find x.", "40%", [], [], true],
    ["5x=2", "Find x.", "30.0%", [], [], false],
    [
      "x^2=2",
      "Find the positive root to two decimal places.",
      "1.41",
      [],
      [],
      true,
    ],
    ["2x=10", "Find x.", "5 kg", [], ["5 kg", "5 g", "6 kg"], true],
  ]) {
    assert.equal(
      check(
        answer,
        steps.map((text) => ({ text })),
        ask,
        stem,
        options,
      ),
      expected,
      JSON.stringify({ stem, ask, answer, options }),
    );
  }
  assert.equal(checkCalculations("7 × 4 = 28 kg."), true);
  assert.equal(checkCalculations("7 × 4 = 27 kg."), false);
});
test("intersections in prose use the original lines or a single explicit worked equality", async (t) => {
  const { checkRelations: check } = await stage2Api(t, {
    additionalExports:
      'export {checkRelations} from "./cloud/exams/linear.ts";',
  });
  const ask = "Find the intersection.";
  for (const stem of [
    "Compare 6x+14 and 8x+4.",
    "The plans charge $6x+14$ and $8x+4$ credits.",
    "两条直线为6x+14和8x+4。",
  ]) {
    for (const [answer, ok] of [
      ["(6,50)", false],
      ["The lines meet at x = 6, y = 50.", false],
      ["(5,44)", true],
      ["$x=5$, common cost 44 credits.", true],
    ])
      assert.equal(
        check(stem, { ask, answer, steps: [] }, []),
        ok,
        stem + answer,
      );
  }
  const tariff = (x, y) =>
    check(
      "Two lesson packages have different monthly fees.",
      {
        ask: "When do the two services cost the same? Compare the plans for one lesson.",
        answer:
          "Second model $y=8x+4$. Costs are equal at $x=" +
          x +
          "$ lessons, with common cost " +
          y +
          " credits. At $x=1$ compare both prices.",
        steps: [
          { text: "Equate costs: $6x+14=8x+4$." },
          { text: "Check $x=4$ and $x=6$." },
        ],
      },
      [],
    );
  assert.equal(tariff(6, 50), false);
  assert.equal(tariff(5, 50), false);
  assert.equal(tariff(5, 44), true);
  assert.equal(
    check("$6x+14$ and $8t+4$.", { ask, answer: "(6,50)", steps: [] }, []),
    true,
  );
  const rounded = (answer) =>
    check("Models $2x+1$ and $5x-3$.", { ask, answer, steps: [] }, []);
  assert.equal(rounded("Approximately (1.33,3.67)"), true);
  assert.equal(rounded("Approximately (1.32,3.67)"), false);
  assert.equal(rounded("(1.33,3.67)"), false);
});

test("ordinary market choices must identify a unique clearing value and the same market outcome", async (t) => {
  const { checkRelations, consistentDirection } = await stage2Api(t, {
    additionalExports:
      'export {checkRelations} from "./cloud/exams/linear.ts"; export {consistentDirection} from "./cloud/exams/direction.ts";',
  });
  const check = (stem, ask, answer, options = []) =>
    checkRelations(stem, { ask, answer, steps: [] }, options);
  for (const market of [
    "Demand $Q_d=100-2P$, supply $Q_s=20+2P$.",
    "Demand is 100-2P and supply is 20+2P.",
    "D(P)=100-2P, S(P)=20+2P.",
  ]) {
    const ask = "Find the equilibrium price.";
    for (const [options, ok] of [
      [["20", "19", "18"], true],
      [["The price is 18 credits.", "20", "19"], false],
      [["20", "The equilibrium price is 20 credits.", "18"], false],
      [["19", "18", "17"], false],
      [["P=20", "$40/2$", "19"], false],
    ])
      assert.equal(
        check(market, ask, options[0], options),
        ok,
        market + options,
      );
    assert.equal(check(market, "Find equilibrium (P,Q).", "(20,60)"), true);
    assert.equal(check(market, "Find equilibrium (Q,P).", "(20,60)"), false);
    assert.equal(
      check(market, "Find equilibrium (Q,P).", "(60,20)", [
        "(60,20)",
        "P=20, Q=60",
        "(60,22)",
      ]),
      false,
    );
    assert.equal(
      check(
        market,
        "At a price floor of 25, find the surplus.",
        "A surplus of 20 units.",
      ),
      true,
    );
    assert.equal(
      check(
        market,
        "At a price floor of 25, find the surplus.",
        "A surplus of 15 units.",
      ),
      false,
    );
  }
  const imbalance = "Demand $Q_d=100-2P$ and supply $Q_s=20+2P$.";
  // A nonbinding control is not an instruction to evaluate the curves
  // at the published limit. Separate an explicit evaluation from a cap.
  for (const [ask, answer, wrong] of [
    ["At a price ceiling of 25, find the surplus.", "0", "20"],
    ["At a price floor of 15, find the shortage.", "0", "20"],
    ["With a ceiling at P=25, find the surplus.", "0", "20"],
    ["With a ceiling at P=25, find the surplus at P=25.", "20", "0"],
    ["At the market price of 25, find the surplus.", "20", "0"],
    ["At a price of 10, what price clears the shortage?", "20", "40"],
    [
      "At a price of 10, what percentage of demand is the shortage?",
      "50%",
      "40%",
    ],
    [
      "At a price of 10, what percentage of supply is the shortage?",
      "100%",
      "50%",
    ],
    ["At a price of 30, what is the ratio of surplus to supply?", "1/2", "40"],
  ]) {
    assert.equal(check(imbalance, ask, answer), true, ask);
    assert.equal(check(imbalance, ask, wrong), false, ask);
  }
  assert.equal(
    check(
      imbalance,
      "At a price of 10, what price clears the shortage?",
      "20",
      ["20", "P=20", "40"],
    ),
    false,
  );
  assert.equal(
    check(
      imbalance,
      "At a price of 10, what percentage of demand is the shortage?",
      "50%",
      ["50%", "50", "40%"],
    ),
    false,
  );
  const options = [
    "A shortage of 20 units.",
    "A surplus of 20 units.",
    "Shortage of 15 units.",
  ];
  for (const answer of options)
    assert.equal(
      check(
        imbalance,
        "At P=15, what is the shortage or surplus?",
        answer,
        options,
      ),
      answer === options[0],
    );
  assert.equal(
    check(
      "Quantity demanded is 32 and quantity supplied is 17.",
      "Find the shortage.",
      "A shortage of 13 units.",
    ),
    false,
  );
  const facts = "Inverse demand $P=20-2Q$ and inverse supply $P=4+Q$.";
  assert.equal(
    check(
      facts,
      "Find the clearing quantity and price.",
      "$Q=5$ units and $P=10$ credits.",
    ),
    false,
  );
  assert.equal(
    check(
      facts,
      "Find the clearing quantity and price.",
      "$Q^*\\approx 5.33$ units and $P^*\\approx 9.33$ credits.",
    ),
    true,
  );
  const roundedMarket = "Demand $P=40-3Q$ and supply $P=25+4Q$.";
  const price = "Find the equilibrium price to two decimal places.";
  for (const [answer, valid] of [
    ["33.57", true],
    ["$P\\approx33.57$", true],
    ["$P=235/7\\approx33.57$", true],
    ["33.4", false],
    ["33.6", false],
    ["$P\\approx33.4$", false],
    ["$P=235/7\\approx33.4$", false],
  ])
    assert.equal(check(roundedMarket, price, answer), valid, answer);
  const verdict = (answer, ...steps) =>
    consistentDirection(
      answer,
      steps.map((text) => ({ text })),
    );
  assert.equal(
    verdict(
      "A 20-unit surplus.",
      "The ceiling is binding and creates a shortage.",
      "Check the units.",
    ),
    false,
  );
  assert.equal(
    verdict("市场过剩。", "价格上限有约束力，需求量大于供给量。"),
    false,
  );
  assert.equal(
    verdict(
      "There is a surplus.",
      "Quantity demanded exceeds quantity supplied.",
    ),
    false,
  );
  assert.equal(verdict("A shortage.", "Consumer surplus rises."), true);
  assert.equal(
    verdict(
      "There is a surplus.",
      "In the alternative case there is a shortage.",
    ),
    true,
  );
});

test("a disclaimer about the specimen cannot confer official status", () => {
  const advise = (unknown) =>
    proposal().validate({
      plan: { ...plan, unknown },
      evidence: [{ topic: 1, ref }],
    });
  for (const exam of ["exam", "examination"]) {
    const clause =
      "The supplied specimen does not establish official " + exam + " rules.";
    assert.ok(advise(clause).plan);
    assert.throws(
      () => advise("The specimen establishes official " + exam + " rules."),
      unsafe,
    );
    assert.throws(
      () => advise(clause + " Use this official exam paper."),
      unsafe,
    );
  }
});

test("numeric parameters supply the only givens, even if a scenario repeats or contradicts them", () => {
  const selection = {
    ...plan,
    sections: [{ ...choice, count: 2, optionCount: 4 }],
  };
  const first = {
    topic: "Rates",
    refs: [ref],
    stem: "A retailer has demand $P=100-4Q$ and supply $P=6+3Q$.",
    model: { type: "market", values: [42, 3, 6, 3], targets: ["equilibrium"] },
  };
  const second = {
    ...first,
    stem: "Another retailer uses $P=30-2Q$ and $P=6+2Q$.",
    model: {
      type: "market",
      values: [30, 2, 6, 2],
      targets: ["shortage"],
      cap: 10,
    },
  };
  const execute = (previous = []) =>
    request(0, previous, selection).validate(
      { questions: [first, second] },
      true,
    );
  const [a, b] = execute().questions;
  assert.doesNotMatch(a.stem, /100/);
  assert.equal((a.stem.match(/42-3Q/g) ?? []).length, 1);
  assert.equal(a.parts[0].answer, "$(6,24)$");
  assert.equal(b.parts[0].answer, "$8$");
  assert.deepEqual(
    execute([
      "A different story. " + a.stem + " " + a.parts[0].ask,
    ]).pending.slots.map(Boolean),
    [false, true],
  );
});

test("a completely determined market receives separate notes without losing a single award", () => {
  const data = structuredClone(handout);
  data.chapter.concepts[0].body += " 先求产量变化。";
  data.chapter.concepts[0].example += " 示例。";
  data.chapter.concepts[0].check += " 核对结果。";
  const q = data.questions[0];
  q.stem =
    "Inverse demand $P=38-2Q$ and inverse supply $P=5+3Q$ determine the posted price.";
  const part = (ask, answer, marks) => ({
    ask,
    answer,
    marks,
    steps: Array.from({ length: marks }, () => ({
      text: "Use the original schedule.",
      marks: 1,
    })),
    review: "核对单位。",
  });
  q.parts = [
    part(
      "Compute the clearing quantity and price.",
      "$Q^*=6.6$ units and $P^*=24.8$ credits.",
      4,
    ),
    part(
      "Compute quantity demanded and quantity supplied at a price of 14 and explain the imbalance.",
      "Compare demand and supply.",
      3,
    ),
  ];
  q.parts[0].steps = [
    "Equate the prices.",
    "Collect terms to obtain $Q=6.6$.",
    "Check inverse demand.",
    "Verify with supply.",
  ].map((text) => ({ text, marks: 1 }));
  q.parts[1].steps = [
    "Demand at the given price.",
    "Solve the supply equation.",
    "Find the gap.",
  ].map((text) => ({ text, marks: 1 }));
  const v = request(
    0,
    [],
    { ...notes, language: "Bilingual English and Chinese" },
    "notes",
  ).validate(data, true);
  assert.equal(v.pending, undefined);
  const [a, b] = v.questions[0].parts;
  assert.match(a.answerZh, /33\/5.*124\/5/);
  assert.match(b.answerZh, /Q_d=12.*Q_s=3.*超额需求.*9/su);
  for (const [i, p] of [a, b].entries()) {
    assert.equal(p.answer, q.parts[i].answer);
    assert.deepEqual(
      p.steps.map(({ text, marks }) => ({ text, marks })),
      q.parts[i].steps,
    );
    for (const step of p.steps) assert.match(step.textZh, /\p{Script=Han}/u);
  }
  // The same curves can be part of an unrelated task. Never infer that
  // equilibrium is the whole answer.
  q.stem = "Inverse demand $P=100-2Q$ and inverse supply $P=10+Q$.";
  q.parts = [
    part(
      "Find total revenue at the equilibrium price and quantity.",
      "Total revenue is 1200 credits.",
      1,
    ),
  ];
  q.parts[0].steps[0].text = "Multiply price by quantity: $40\\times30=1200$.";
  const draft = request(
    0,
    [],
    { ...notes, language: "English and Chinese" },
    "notes",
  ).validate(data, true).pending.language;
  const raw = draft.questions[0].parts[0];
  assert.deepEqual(raw, q.parts[0]);
  const translated = translationTask(draft).apply(
    { translations: ["总收入为 [[1]] 信用点。", "价格乘以数量，[[1]]。"] },
    () => {},
  );
  const partZh = translated.questions[0].parts[0];
  assert.equal(partZh.answer, raw.answer);
  assert.equal(partZh.answerZh, "总收入为 1200 信用点。");
  assert.equal(partZh.steps[0].text, raw.steps[0].text);
  assert.equal(partZh.steps[0].textZh, "价格乘以数量,$40\\times30=1200$。");
  assert.equal(
    JSON.stringify(project([translated], "paper")).includes("1200"),
    false,
  );
});

test("translation sends only missing prose and retains original English, math, awards and citations", () => {
  const data = structuredClone(handout);
  const batch = {
    input: { ...input, mode: "notes" },
    count: 1,
    progress: 0,
    plan: { ...notes, language: "English and Chinese" },
  };
  const p = data.questions[0].parts[0];
  p.steps[0].text = "Use the intercept at $t=0$ and slope 3.";
  const initial = generation(batch, pages, []).validate(data, true);
  assert.equal(initial.questions.length, 0);
  const checkpoint = JSON.stringify(initial.pending);
  const task = generation(batch, pages, [], JSON.parse(checkpoint));
  const { snippets } = JSON.parse(task.source);
  assert.equal(task.templateId, "exam-language-v1");
  assert.throws(
    () => task.validate({ translations: ["<script>bad</script>"] }),
    forbiddenText,
  );
  assert.doesNotMatch(
    task.source,
    /river level|Slope measures|V\(t\)|"refs"|"marks"|"plan"/u,
  );
  assert.ok(snippets.includes("Use the intercept at [[1]] and slope [[2]]."));
  const translations = snippets.map(
    (s) => "中文译文 " + (s.match(/\[\[\d+\]\]/gu) ?? []).join(" "),
  );
  for (const bad of [
    translations.slice(1),
    translations.map((s) => s + " 10"),
    translations.map((s) => s + " $x=5$"),
    translations.map((s) => s.replace("[[1]]", "")),
    translations.map((s) => s + " https://not-a-translation.invalid"),
  ])
    assert.throws(() => task.validate({ translations: bad }), unsafe);
  const final = task.validate({ translations });
  assert.equal(final.pending, undefined);
  assert.deepEqual(
    final.questions[0].refs,
    initial.pending.language.questions[0].refs,
  );
  assert.equal(final.questions[0].parts[0].steps[0].text, p.steps[0].text);
  assert.equal(final.questions[0].parts[0].steps[0].textZh, "中文译文 $t=0$ 3");
  assert.equal(final.questions[0].parts[0].marks, p.marks);
  assert.equal(JSON.stringify(initial.pending), checkpoint);
  assert.deepEqual(task.validate({ translations }), final);
});

test("restrict ordinary equation choices to the requested root and interval", async (t) => {
  const { checkWorkedAnswer: check } = await stage2Api(t, {
    additionalExports:
      'export {checkWorkedAnswer} from "./cloud/exams/calculation.ts";',
  });
  const eq = "$x^2-7x+10=0$";
  for (const [stem, ask, yes, no] of [
    [eq, "Which is the larger root?", "5", "2"],
    [eq, "Find the smaller of the two roots.", "2", "5"],
    ["$-2x^{2}+14x-20=0$", "求较大根。", "5", "2"],
    ["$(x-2)(x-5)=0$", "Choose the smaller solution.", "2", "5"],
    ["x²=25", "Which is the larger root?", "5", "-5"],
    [eq, "Find the root in [3,6].", "5", "2"],
    [eq, "Which root is in $(2,5]$?", "5", "2"],
    [eq, "求区间 $[2,5)$ 内的根。", "2", "5"],
    [eq + " with $2 < x \\leq 5$.", "Find x.", "5", "2"],
    [eq + ", $x\\in[2,4]$.", "Find x.", "2", "5"],
    [eq + ", x>=3.", "Find x.", "5", "2"],
    [eq + ", 5 > x >= 2.", "Find x.", "2", "5"],
    [eq, "Find the root in $(-\\infty,5)$.", "2", "5"],
    [eq, "Find the root in $[3,+\\infty)$.", "5", "2"],
    ["", "Find the larger root of $x^2-7x+10=0$.", "5", "2"],
    ["", "Find the larger root of x^2-7x+10=0.", "5", "2"],
    ["x^2=2", "Find the smaller root to two decimal places.", "-1.41", "1.41"],
  ]) {
    assert.equal(
      check(yes, [], ask, stem, [no, yes, "3"]),
      true,
      ask + " keeps the correct root",
    );
    assert.equal(
      check(no, [], ask, stem, [no, "3", "4"]),
      false,
      ask + " rejects the wrong branch even if the correct root is absent",
    );
    assert.equal(
      check(no, [], ask, stem, []),
      false,
      ask + " checks written answers",
    );
  }
  for (const ask of [
    "Which is a root?",
    "Find the root in [2,5].",
    "Find the root in (2,5).",
  ])
    assert.equal(check("5", [], ask, eq, ["5", "2", "9"]), false, ask);
  assert.equal(
    check("2", [], "Which is the smaller root?", eq, ["2", "x=4/2", "5"]),
    false,
  );
});

test("language choice takes precedence over incidental mentions of bilingual", () => {
  const raw = structuredClone(handout);
  raw.questions[0].parts[0].steps[0].text = "Find the 3 missing litres.";
  for (const language of [
    "只用英文，不要双语",
    "全英文",
    "English only, not bilingual",
    "只用英语，无需中英对照",
    "No bilingual translation. English only.",
    "不要双语",
    "不要中英双语，只用中文",
    "全中文",
  ]) {
    assert.notEqual(examLanguage(language), "bilingual", language);
    const answer = request(0, [], { ...notes, language }, "notes").validate(
      raw,
      true,
    );
    assert.equal(answer.pending, undefined, language);
  }
  for (const language of [
    "英文题目，中英双语解析与讲义",
    "English questions, bilingual explanations",
    "English and Chinese",
    "双语",
  ]) {
    assert.equal(examLanguage(language), "bilingual", language);
    assert.ok(
      request(0, [], { ...notes, language }, "notes").validate(raw, true)
        .pending.language,
    );
  }
  const q = {
    topic: "Rates",
    refs: [ref],
    model: { type: "market", values: [42, 3, 6, 3], targets: ["equilibrium"] },
  };
  const en = request(0, [], {
    ...plan,
    language: "只用英文，不要双语",
  }).validate(one(q), true);
  assert.doesNotMatch(JSON.stringify(en.questions[0].parts), /\p{Script=Han}/u);
});

test("translations preserve signed measures, original reviews, formulas and direction", () => {
  for (const [source, good, bad, number] of [
    [
      "Use −100 kPa as the pressure.",
      "压力取 [[1]]。",
      "压力取 [[1]] MPa。",
      "−100 kPa",
    ],
    ["Use −100kPa.", "采用 [[1]]。", "采用正 [[1]]。", "−100kPa"],
    ["Price falls by 3%.", "价格下降 [[1]]。", "价格上升 [[1]]。", "3%"],
    [
      "Measure the 2 kites forgone.",
      "计算放弃的 [[1]] 只风筝。",
      "计算获得的 [[1]] 只风筝。",
      "2",
    ],
    [
      "The gauge reads $-100$ kPa.",
      "仪表示数为 [[1]]。",
      "仪表示数为 [[1]] MPa。",
      "$-100$ kPa",
    ],
    ["The slope is negative.", "斜率为负。", "斜率为正。"],
    ["The market has a shortage.", "市场短缺。", "市场过剩。"],
    [
      "Demand rises while supply falls.",
      "需求上升，供给下降。",
      "需求下降，供给上升。",
    ],
    [
      "Compare the slope rather than the intercept.",
      "比较斜率而不是截距。",
      "不要比较斜率而不是截距。",
    ],
    ["Do not round the price.", "不要对价格取整。", "对价格取整。"],
    [
      "Use $x<5$ to determine the range.",
      "根据 [[1]] 求范围。",
      "根据 [[1]] ≥９ 求范围。",
      "$x<5$",
    ],
    ["Compare 2 and 3.", "比较 [[1]] 和 [[2]]。", "[[1]] ≥ [[2]]。", "3"],
    [
      "Determine the result from 10.",
      "根据 [[1]] 确定结果。",
      "根据 −[[1]] 确定结果。",
      "10",
    ],
  ]) {
    const src = {
      questions: [
        { options: [], parts: [{ answer: "$x=5$", review: source }] },
      ],
    };
    const task = translationTask(src);
    assert.ok(task, source);
    if (number) assert.ok(!task.snippets[0].includes(number), source);
    const apply = (s) =>
      translationTask(src).apply({ translations: [s] }, () => {}).questions[0]
        .parts[0];
    for (const t of [
      bad,
      good + "９９９",
      good + "٩٩٩",
      good + "＋ ⑨",
      good + "①",
    ])
      assert.throws(() => apply(t), unsafe, source + " " + t);
    const out = apply(good);
    assert.equal(out.review, source);
    if (number) assert.ok(out.reviewZh.includes(number));
    assert.equal(src.questions[0].parts[0].reviewZh, undefined);
  }
});
test("ordinary line models bind the marked answer and each explicit derivation to the givens", async (t) => {
  const { checkLinearChoice: choice, checkLinearAnswer: check } =
    await stage2Api(t, {
      additionalExports:
        'export {checkLinearAnswer, checkLinearChoice} from "./cloud/exams/linear.ts";',
    });
  const stem = "A line passes through $(1,6)$ and $(4,15)$.";
  const ask = "Write the equation of the line.";
  const steps = (...texts) => texts.map((text) => ({ text }));
  function verify(answer, working, source = stem, task = ask) {
    let verified = 0;
    const allowed = check(
      source,
      { ask: task, answer, steps: working },
      () => verified++,
    );
    return [allowed, verified];
  }
  const valid = steps("$m=(15-6)/(4-1)=3$.", "$b=6-3=3$.", "Hence $y=3x+3$.");
  for (const answer of [
    "$y=3x+4$",
    "The equation is $y=3(x-2)$.",
    "$y=2x+3$",
  ]) {
    assert.deepEqual(verify(answer, valid), [false, 0], answer);
  }
  for (const answer of [
    "$y=3x+3$",
    "$y-6=3(x-1)$",
    "The answer is $y=3(x+1)$.",
  ]) {
    assert.deepEqual(verify(answer, valid), [true, 1], answer);
  }
  for (const error of [
    "$m=4$",
    "$b=2$",
    "Hence $y=3x+2$.",
    "$y=3(x+1)=3x+4$.",
  ]) {
    assert.deepEqual(verify("$y=3x+3$", steps(error)), [false, 0], error);
  }
  const cost = (rate) =>
    verify(
      "The model is C(t)=14+6t.",
      steps("每小时费率为 b = " + rate + " 积分。", "C(t)=14+6t."),
      "The workshop charges a fixed fee and an hourly tariff.",
      "Write the cost function.",
    );
  assert.deepEqual(cost(6), [true, 0]);
  assert.deepEqual(cost(14), [false, 0]);
  const prose = "A laboratory records height at regular intervals.";
  assert.deepEqual(verify("$y=2x+3$", valid, prose), [false, 0]);
  assert.deepEqual(verify("$y=3x+3$", valid, prose), [true, 0]);
  assert.deepEqual(verify("$y=3x+3$", steps("Reject $y=3x+4$.")), [true, 1]);
  assert.deepEqual(
    verify("$y=3x+3$", valid, stem, "Find a perpendicular line."),
    [true, 0],
  );
  assert.deepEqual(verify("4", steps("$m=4$"), stem, "What is the slope?"), [
    false,
    0,
  ]);
  assert.deepEqual(verify("3", valid, stem, "What is the slope?"), [true, 1]);
  assert.deepEqual(
    verify("4", steps("斜率为4。"), "已知直线 $y=3x+1$。", "求斜率。"),
    [false, 0],
  );
  assert.deepEqual(
    verify("1", steps("$b=1$"), "Given $y=3x+1$.", "What is its y-intercept?"),
    [true, 1],
  );
  const opts = ["$y=3x+3$", "$y=2x+3$", "$y=3x+4$"];
  for (const [items, selected, ok, expected] of [
    [opts, 1, true, 1],
    [opts, 2, false, 0],
    [[...opts, "$y=3(x+1)$"], 1, false, 0],
    [[...opts, "Cannot be determined"], 1, true, 0],
  ]) {
    let verified = 0;
    assert.equal(
      choice(stem, ask, items, selected, valid, () => verified++),
      ok,
    );
    assert.equal(verified, expected);
  }
});
test("verify the short side of a controlled market independently of the marked answer and worked steps", async (t) => {
  const { checkRelations } = await stage2Api(t, {
    additionalExports:
      'export {checkRelations} from "./cloud/exams/linear.ts";',
  });
  const run = (stem, ask, answer, steps = [], options = []) => {
    let verified = 0;
    const ok = checkRelations(
      stem,
      { ask, answer, steps: steps.map((text) => ({ text })) },
      options,
      () => verified++,
    );
    return [ok, verified];
  };
  const eq = "Demand $Q_d=100-3P$ and supply $Q_s=30+2P$.";
  const ask = "What is the quantity actually traded?";
  const options = ["70 units", "50 units", "20 units"];
  for (const stem of [
    "At this price, $Q_d=70$ and $Q_s=50$.",
    "需求量为70，供给量为50。",
    eq + " The price ceiling is 10.",
    "Inverse demand $P=45-Q/2$ and inverse supply $P=Q/2-15$. At a price of 10.",
  ]) {
    const steps = ["$Q_d=70$, $Q_s=50$.", "The quantity traded is 50 units."];
    assert.deepEqual(
      run(stem, ask, "70 units", steps, options),
      [false, 0],
      stem,
    );
    assert.deepEqual(
      run(stem, ask, "50 units", steps, options),
      [true, 1],
      stem,
    );
    assert.deepEqual(run(stem, ask, "50", ["成交量为70。"]), [false, 0]);
    assert.deepEqual(run(stem, ask, "70", ["70 units are traded."]), [
      false,
      0,
    ]);
    assert.deepEqual(run(stem, "求成交量。", "成交量为50。"), [true, 1]);
    assert.deepEqual(run(stem, "Find quantity demanded.", "70"), [true, 1]);
    assert.deepEqual(run(stem, "Find quantity supplied.", "70"), [false, 0]);
    assert.deepEqual(run(stem, ask, "50", [], ["50", "50 units", "30"]), [
      false,
      0,
    ]);
    assert.deepEqual(run(stem, ask, "50", [], ["50", "Unknown", "30"]), [
      true,
      0,
    ]);
  }
  assert.deepEqual(run(eq + " The price floor is 20.", ask, "40"), [true, 1]);
  assert.deepEqual(run(eq + " The price ceiling is 20.", ask, "58"), [true, 1]);
  assert.deepEqual(run(eq + " The price ceiling is 20.", ask, "40"), [
    false,
    0,
  ]);
  assert.deepEqual(
    run(eq, "Find equilibrium price.", "14", [], ["14", "12", "9"]),
    [true, 1],
  );
  assert.deepEqual(
    run(eq, "At P=10 find the shortage.", "20", ["$Q_d-Q_s=20$"]),
    [true, 1],
  );
  assert.deepEqual(run(eq, ask, "The answer depends on price."), [true, 0]);
  assert.deepEqual(run(eq, "Discuss possible effects of a quota.", "70"), [
    true,
    0,
  ]);
  assert.deepEqual(
    run("Two separate pricing plans.", "Find the intersection.", "(5,44)", [
      "$6x+14=8x+4$",
    ]),
    [true, 0],
  );
  assert.deepEqual(
    run(eq + " The price ceiling is 20.", ask, "58", [
      "At the limit $Q_d=40$ and $Q_s=70$.",
      "It is non-binding. $Q^*=58$.",
    ]),
    [true, 1],
  );
  assert.deepEqual(
    run(eq, "How many units are traded at equilibrium?", "58", [
      "$P=14$",
      "$Q=58$",
    ]),
    [true, 1],
  );
  assert.deepEqual(
    run(eq, "Find the equilibrium price.", "14", [
      "$100-3P=30+2P$",
      "$P=14$",
      "$Q=58$",
    ]),
    [true, 1],
  );
  assert.deepEqual(
    run(
      "At this price.",
      "If Qd=70 and Qs=50, find the quantity traded.",
      "70",
    ),
    [false, 0],
  );
  assert.deepEqual(
    run(eq, "At a price of 10 what is the quantity traded?", "50", [
      "At the given price $Q_d=70$ and $Q_s=50$.",
      "$Q_t=50$.",
    ]),
    [true, 1],
  );
});
test("numerical choice results require a unique solution of the actual requested calculation", () => {
  const example = (
    options,
    ask = "Evaluate $2(3+4)$.",
    stem = "A lab tests a dimensionless calculation.",
  ) => ({
    stem,
    options,
    correct: 1,
    refs: [ref],
    parts: [
      {
        ask,
        marks: 2,
        answer: options[0],
        steps: [{ text: "Check the order of operations.", marks: 2 }],
        review: "核对运算顺序。",
      },
    ],
  });
  const verified = example(["14", "10", "24"]);
  const duplicate = example(["14", "$x=14$", "24"]);
  const none = example(["10", "11", "24"]);
  for (const bad of [
    duplicate,
    none,
    example(["21", "22", "27"], "Evaluate $x^2-1$.", "Given $x=5$."),
  ])
    assert.throws(() => request().validate(one(bad)), unsafe);
  for (const valid of [
    verified,
    example(["24", "23", "27"], "Evaluate $x^2-1$.", "Given $x=5$."),
  ])
    assert.equal(
      request().validate(one(valid)).questions[0].unverifiedParts,
      undefined,
    );
  const group = request(0, [], {
    ...plan,
    sections: [{ ...choice, count: 3 }],
  });
  const draft = group.validate(
    { questions: [verified, duplicate, none] },
    true,
  );
  assert.deepEqual(draft.pending.slots.map(Boolean), [true, false, false]);
  const unknown = example(
    ["13 boxes", "42 boxes", "61 boxes"],
    "How many boxes did they ship?",
    "A retailer checked its deliveries.",
  );
  const result = request().validate(one(unknown));
  assert.deepEqual(project([result], "key").questions[0].unverifiedParts, [0]);
  for (const part of ["paper", "sheet"])
    assert.equal(
      project([result], part).questions[0].unverifiedParts,
      undefined,
    );
  assert.throws(
    () => request().validate(one({ ...verified, unverifiedParts: [] })),
    unsafe,
  );
});
test("equilibrium checks read exact LaTeX starred price chains and reject contradictory awards", async (t) => {
  const { checkRelations } = await stage2Api(t, {
    additionalExports:
      'export {checkRelations} from "./cloud/exams/linear.ts";',
  });
  const stem =
    "A weekly market has inverse demand $P=30-3Q$ and inverse supply $P=6+2Q$.";
  const ask = "Find the market-clearing quantity and price.";
  const price = String.raw`$Q^{\ast}=\frac{24}{5}=4.8$ and $P^{\ast}=\frac{78}{5}=15.6$.`;
  const wrong = price.replace("78", "84").replace("15.6", "16.8");
  const check = (answer, step) =>
    checkRelations(stem, { ask, answer, steps: [{ text: step }] }, []);
  assert.equal(check(price, price), true);
  assert.equal(check(wrong, price), false);
  assert.equal(check(price, wrong), false);
  assert.equal(check(price + "\n" + wrong, price), false);
});
test("a single-choice market model can collapse nested goals without losing the assessed constraint", () => {
  const first = "Market equilibrium",
    second = "Price ceilings and shortages";
  const selected = {
    ...plan,
    topics: [first, second],
    sections: [{ ...choice, count: 2 }],
  };
  const work = generation(
    { input, progress: 0, count: 1, plan: selected },
    [
      pages[0],
      {
        ...pages[1],
        text: "At a binding ceiling Pc, a shortage equals Qd(Pc)-Qs(Pc).",
      },
    ],
    [],
  );
  const questions = [
    {
      topic: first,
      refs: [{ source: 2, page: 4, line: 1 }],
      model: {
        type: "market",
        values: [40, 3, 4, 2],
        targets: ["equilibrium", "price"],
      },
    },
    {
      topic: second,
      refs: [{ source: 2, page: 4, line: 1 }],
      model: {
        type: "market",
        values: [32, 2, 5, 1],
        targets: ["equilibrium", "shortage"],
        cap: 8,
      },
    },
  ];
  const result = work.validate({ questions }, true);
  assert.deepEqual(
    result.questions.map((q) => q.parts.map((p) => p.answer)),
    [["$(36/5,92/5)$"], ["$9$"]],
  );
  assert.equal(result.formulae.length, 1);
  assert.ok(result.formulae[0].refs[0].excerpt.includes("Qd(Pc)-Qs(Pc)"));
  const ambiguous = structuredClone(questions);
  ambiguous[1].topic = first;
  assert.deepEqual(
    work.validate({ questions: ambiguous }, true).pending.slots.map(Boolean),
    [true, false],
  );
  const roots = request(0, [], {
    ...selected,
    sections: [
      {
        ...choice,
        count: 2,
        instructions:
          "Ask for the larger root, then the unique root in a half-open interval.",
      },
    ],
  });
  assert.throws(
    () =>
      roots.validate(
        {
          questions: questions.map((q) => ({
            ...q,
            refs: [ref],
            model: {
              type: "quadratic",
              values: [-1, 3, 25, 1],
              targets: ["vertex"],
            },
          })),
        },
        true,
      ),
    unsafe,
  );
});
test("the requested polynomial derivative is independently evaluated at its named argument", async (t) => {
  const { checkWorkedAnswer } = await stage2Api(t, {
    additionalExports:
      'export {checkWorkedAnswer} from "./cloud/exams/calculation.ts";',
  });
  function check(
    answer,
    steps = [],
    options = [],
    stem = "Let $f(x)=x^3$.",
    ask = "Find $f'(2)$.",
  ) {
    let verified = 0;
    const ok = checkWorkedAnswer(
      answer,
      steps.map((text) => ({ text })),
      ask,
      stem,
      options,
      () => verified++,
    );
    return [ok, verified];
  }
  const work = ["$f'(x)=3x^2$.", "$f'(2)=3(2)^2=12$.", "As a check $f(2)=8$."];
  assert.deepEqual(check("11", work), [false, 0]);
  assert.deepEqual(check("11", ["$f'(2)=11$."]), [false, 0]);
  assert.deepEqual(check("12", ["$f'(2)=11$."]), [false, 0]);
  assert.deepEqual(check("12", work, ["10", "11", "12"]), [true, 1]);
  assert.deepEqual(check("12", work, ["12", "$24/2$", "11"]), [false, 0]);
  assert.deepEqual(check("12", work, ["12", "$f'(2)=12$", "11"]), [false, 0]);
  assert.deepEqual(check("12", work, ["12", "$\\sqrt{144}$", "11"]), [true, 0]);
  assert.deepEqual(check("$f^{\\prime}(2)=12$", work), [true, 1]);
  assert.deepEqual(
    check("$3/4$", [], [], "已知 $g(t)=t^3$。", "求 $g′(\\frac{1}{2})$。"),
    [true, 1],
  );
  assert.deepEqual(check("0", [], [], "$f(x)=x^2+7$", "Find $f'(0)$."), [
    true,
    1,
  ]);
  assert.deepEqual(check("7", [], [], "$f(x)=\\frac{(x+1)^2}{2}+4x$"), [
    true,
    1,
  ]);
  assert.deepEqual(
    check("8", ["$f(2)=8$"], [], "$f(x)=x^3$", "Evaluate $f(2)$."),
    [true, 1],
  );
  for (const stem of [
    "$f(x)=\\sin x$",
    "$f(x)=x^x$",
    "$f(x)=x^{-1}$",
    "$f(x)=x/(x-2)^2$",
    "$f(x)=x^2$ and $f(x)=x^3$",
    "$f(x)=2^x$",
    "$f(x)=3/x$",
  ]) {
    assert.deepEqual(check("11", [], [], stem), [true, 0], stem);
  }
  for (const ask of [
    "Find $f''(2)$.",
    "Determine $f'(2)+1$.",
    "Find $2f'(2)$.",
    "Which of these is NOT $f'(2)$?",
  ]) {
    assert.deepEqual(check("11", [], [], "$f(x)=x^3$", ask), [true, 0], ask);
  }
  assert.deepEqual(
    check("13", ["$f'(2)=12$"], [], "$f(x)=x^3$", "Find $f'(2)$ plus one."),
    [true, 0],
  );
  assert.deepEqual(check("7", [], [], "$f(x)=x^0$", "Find $f'(0)$."), [
    true,
    0,
  ]);
});
test("choice objectives distinguish root order and interval topology across languages", () => {
  const question = (ask, answer = "5", stem = "$x^2-7x+10=0$.") => ({
    stem,
    refs: [ref],
    options: ["2", "5", "3"],
    correct: answer === "5" ? 2 : 1,
    parts: [
      {
        ask,
        marks: 2,
        answer,
        steps: [{ text: "$x=" + answer + "$", marks: 2 }],
        review: "核对题目指定的根。",
      },
    ],
  });
  const run = (instructions, ...questions) =>
    request(0, [], {
      ...plan,
      sections: [{ ...choice, count: questions.length, instructions }],
    }).validate({ questions });
  for (const [instructions, ask, answer] of [
    ["Find the larger root.", "Which is the larger solution?", "5"],
    ["Find the smaller solution.", "求方程较小根。", "2"],
    ["求较小的实根。", "Find the smaller of the two roots.", "2"],
    [
      "Find the root in a half-open interval.",
      "Which root lies in $[2.5,5.5)$?",
      "5",
    ],
    ["求半开区间内的根。", "Which solution lies in $(1.5,3.5]$?", "2"],
    [
      "Find the root in a half-open interval.",
      "Find the solution where $5.5 > x \\geq 2.5$.",
      "5",
    ],
  ])
    assert.equal(
      run(instructions, question(ask, answer)).questions.length,
      1,
      ask,
    );
  for (const [instructions, ask, answer] of [
    ["Find the larger solution.", "Find the smaller root.", "2"],
    ["求较小根。", "Which is the larger solution?", "5"],
    [
      "Find the root in a half-open interval.",
      "Which root lies in $[2.5,5.5]$?",
      "5",
    ],
    [
      "Find the root in a half-open interval.",
      "Which root lies in $(2.5,5.5)$?",
      "5",
    ],
  ])
    assert.throws(() => run(instructions, question(ask, answer)), unsafe);
  const first = question("Which is the larger solution?");
  const second = question(
    "Which root lies in $1.5 \\leq x < 3.5$?",
    "2",
    "$(x-2)(x-5)=0$.",
  );
  const goals =
    "Ask for the larger root, then the unique root in a half-open interval.";
  assert.equal(run(goals, first, second).questions.length, 2);
  assert.throws(() => run(goals, second, first), unsafe);
  const unrelated = question(
    "Find the maximum value.",
    "5",
    "A downward parabola has a smaller root at 0.",
  );
  assert.throws(() => run("求较小根。", unrelated), unsafe);
  assert.throws(() => run("Find the smaller solution.", unrelated), unsafe);
});
test("formula sheets use cited definitions, never a reversed slope or a model-only identity", () => {
  const given =
    "For a straight line use the slope m=(y2-y1)/(x2-x1) in metres per second.";
  const work = generation(
    { input, progress: 0, count: 1, plan },
    [pages[0], { ...pages[1], text: given }],
    [],
  );
  const refs = [{ source: 2, page: 4, line: 1 }];
  const q = { ...select, refs };
  for (const detail of [
    "$m=\\frac{y_1-y_2}{x_2-x_1}$ in seconds per metre.",
    "$m=\\frac{y_2-y_1}{x_1-x_2}$.",
    "$m=\\frac{3-11}{4-0}=-2$.",
  ]) {
    const doc = work.validate(
      {
        questions: [q],
        formulae: [{ kind: "formula", name: "Slope", detail, refs }],
      },
      true,
    );
    const [entry] = project([doc], "formula").formulae;
    assert.ok(entry.detail.includes("m=\\frac{y_2-y_1}{x_2-x_1}"));
    assert.ok(
      !entry.detail.includes("-2") &&
        !entry.detail.includes("seconds per metre"),
    );
    assert.equal(entry.refs[0].excerpt, given);
    assert.equal(doc.questions[0].parts[0].answer, "2 L/s");
  }
  const data = work.validate({
    questions: [q],
    formulae: [
      { kind: "formula", name: "Model identity", detail: "$V=9Z$", refs },
    ],
  });
  assert.equal(data.formulae[0].detail, given);
  const missing = request().validate({
    questions: [select],
    formulae: [
      {
        kind: "formula",
        name: "Model identity",
        detail: "$V=9Z$",
        refs: [ref],
      },
    ],
  });
  assert.equal(project([missing], "formula").formulae.length, 0);
});
test("single-answer validation also follows a request placed entirely in the stem", () => {
  const q = (stem, options) => ({
    stem,
    options,
    correct: 1,
    refs: [ref],
    parts: [
      {
        ask: "Choose one answer.",
        answer: options[0],
        marks: 2,
        steps: [{ text: "Use the given equation.", marks: 2 }],
        review: "逐项代入。",
      },
    ],
  });
  const stem = "Given $f(x)=x^3$, find $f'(2)$.";
  const valid = q(stem, ["12", "11", "8"]);
  const duplicate = q(stem, ["12", "$f'(2)=12$", "11"]);
  const absent = q(stem, ["11", "8", "7"]);
  assert.equal(
    request().validate(one(valid)).questions[0].unverifiedParts,
    undefined,
  );
  for (const item of [
    duplicate,
    absent,
    q("$x^2=25$.", ["5", "-5", "3"]),
    q("$x^2=25$.", ["6", "8", "3"]),
  ])
    assert.throws(() => request().validate(one(item)), unsafe);
  const response = request(0, [], {
    ...plan,
    sections: [{ ...choice, count: 3 }],
  }).validate({ questions: [valid, duplicate, absent] }, true);
  assert.deepEqual(response.pending.slots.map(Boolean), [true, false, false]);
});

test("implicit line choices compare both sides up to scale and repair only the ambiguous slots", () => {
  const stem = "A straight line passes through $(1,6)$ and $(4,15)$.";
  const ask = "Which equation represents the line?";
  const line = (options, correct = 1) => ({
    stem,
    correct,
    options,
    refs: [ref],
    parts: [
      {
        ask,
        marks: 2,
        answer: options[correct - 1],
        steps: [
          {
            text: "Both points give $m=3$ and $b=3$. 代回两点检查。",
            marks: 2,
          },
        ],
        review: "检查点序和符号。",
      },
    ],
  });
  const good = line(["$3x-y=3$", "$6x-2y+6=0$", "$2y-6x=8$"], 2);
  const duplicate = line(["$y=3x+3$", "$3x-y+3=0$", "$2y=6x-6$"]);
  const absent = line(["$2y-6x=7$", "$3x-y=3$", "$y-2x=3$"]);
  for (const q of [
    line(["$y=3x+3$", "$3x-y+4=0$", "$3x+y=3$"]),
    line(["$3x-y=-3$", "$y=3x-3$", "$y-2x=3$"]),
    good,
  ]) {
    assert.equal(
      request().validate(one(q)).questions[0].unverifiedParts,
      undefined,
    );
  }
  for (const q of [
    duplicate,
    absent,
    line(["$3x+3-y=0$", "$-6x+2y=6$", "$3x-y=3$"]),
  ]) {
    assert.throws(() => request().validate(one(q)), unsafe);
  }
  const vertical = "A line passes through $(3,1)$ and $(3,8)$.";
  assert.equal(
    checkLinearChoice(vertical, ask, ["$2x=6$", "$x=4$", "$y=3$"], 1, []),
    true,
  );
  assert.equal(
    checkLinearChoice(vertical, ask, ["$x=3$", "$-2x+6=0$", "$y=3$"], 1, []),
    false,
  );
  assert.equal(
    checkLinearChoice(stem, ask, good.options, 2, [
      { text: "Hence $-6x+2y=8$." },
    ]),
    false,
  );
  const job = {
    input,
    progress: 0,
    count: 1,
    plan: { ...plan, sections: [{ ...choice, count: 2 }] },
  };
  for (const invalid of [duplicate, absent]) {
    const partial = generation(job, pages, []).validate(
      { questions: [select, invalid] },
      true,
    );
    assert.deepEqual(partial.pending.slots.map(Boolean), [true, false]);
    const repair = generation(job, pages, [], structuredClone(partial.pending));
    assert.deepEqual(repair.unit.indices, [1]);
    const result = repair.validate(one(good), true);
    assert.equal(result.pending, undefined);
    assert.deepEqual(
      result.questions.map((q) => q.stem),
      [select.stem, stem],
    );
  }
});
test("notes and index keep the full domain and sample the vertex and root of an explicit parabola", async (t) => {
  const { sampleCurve } = await stage2Api(t, {
    additionalExports: 'export { sampleCurve } from "./cloud/exams/curve.ts";',
  });
  const chart = {
    title: "Graph of $g(x)=-2(x-1)^2+8$",
    x: "x",
    y: "g(x)",
    lines: [
      {
        name: "g(x)",
        points: [
          [0, 6],
          [1, 8],
          [4, -10],
        ],
      },
    ],
  };
  const before = structuredClone(chart);
  sampleCurve("", chart);
  const steps = [
    {
      questions: [],
      chapter: { concepts: [{ chart, refs: [ref] }], index: [] },
    },
  ];
  const notes = project(steps, "notes").chapter.concepts[0].chart;
  const index = project(steps, "index").overview[0].figures[0].chart;
  assert.deepEqual(notes, index);
  const points = notes.lines[0].points;
  assert.ok(points.length > 3 && points.length <= 16);
  assert.deepEqual(points[0], [0, 6]);
  assert.deepEqual(points.at(-1), [4, -10]);
  assert.ok(points.some(([x, y]) => x === 1 && y === 8));
  assert.ok(points.some(([x, y]) => x === 3 && y === 0));
  for (const [i, [x, y]] of points.entries()) {
    assert.equal(y, -2 * (x - 1) ** 2 + 8);
    if (i) assert.ok(points[i - 1][0] < x);
  }
  for (const graph of [
    { ...before, caption: "Piecewise linear graph through observed data." },
    { ...before, title: "An unrelated series." },
    { ...before, title: "$g(x)=x^2$" },
  ]) {
    const copy = structuredClone(graph);
    sampleCurve("", copy);
    assert.deepEqual(copy, graph);
  }
});

test("translation permits moving anchored intervals and locations, preserving negation and endpoints", () => {
  const source =
    "The height is $12$ metres at $x=2$. Clearance is at least $4$ metres from $5$ to $9$ metres.";
  const apply = (answer, zh) =>
    translationTask({
      questions: [{ options: [], parts: [{ answer }] }],
    }).apply({ translations: [zh] }, () => {}).questions[0].parts[0].answerZh;
  const maximum = "The maximum depth is 10 metres at $x=3$ metres.";
  const depth = "最大深度是在[[2]]米处的[[1]]米。";
  assert.equal(apply(maximum, depth), "最大深度是在$x=3$米处的10米。");
  assert.throws(() => apply(maximum, depth.replace("米处", "秒处")), unsafe);
  assert.throws(() => apply(maximum, "最大深度是[[2]]米，即[[1]]米。"), unsafe);
  const bound =
    "The depth is at least 2 metres exactly when $x>3$. The range is $x>3$, i.e. beyond 3 metres.";
  const movedCondition =
    "当且仅当[[2]]时，深度至少为[[1]]米。范围是[[3]]，即超过[[4]]米。";
  assert.equal(
    apply(bound, movedCondition),
    "当且仅当$x>3$时,深度至少为2米。范围是$x>3$,即超过3米。",
  );
  for (const wrong of [
    movedCondition.replace("至少", "至多"),
    movedCondition.replace("当且仅当", "在"),
    movedCondition.replace("[[3]]", "[[1]]"),
    movedCondition.replace("[[3]]，即超过[[4]]", "[[4]]，即超过[[3]]"),
  ])
    assert.throws(() => apply(bound, wrong), unsafe);
  const bill = "A bill is 48 credits for 6 hours.";
  assert.equal(apply(bill, "[[2]]小时为[[1]]信用点。"), "6小时为48信用点。");
  assert.throws(() => apply(bill, "[[2]]信用点为[[1]]小时。"), unsafe);
  assert.throws(
    () => apply("A bill is 48 credits for 6 days.", "[[2]]小时为[[1]]信用点。"),
    unsafe,
  );
  assert.equal(
    apply("The cost is $20$ at $t=0$.", "[[2]]处的费用是[[1]]。"),
    "$t=0$处的费用是$20$。",
  );
  assert.equal(
    apply("Below the tariff? No: both are higher.", "低于费率吗？不：都更高。"),
    "低于费率吗?不:都更高。",
  );
  assert.throws(
    () =>
      apply(
        "Below the tariff? No: both are higher.",
        "低于费率吗？是：都更低。",
      ),
    unsafe,
  );
  const moved =
    "在[[2]]处的高度为[[1]]米。从[[4]]到[[5]]米的净空至少为[[3]]米。";
  assert.equal(
    apply(source, moved),
    "在$x=2$处的高度为$12$米。从$5$到$9$米的净空至少为$4$米。",
  );
  for (const wrong of [
    moved.replace("至少", "至多"),
    moved.replace("[[5]]", "[[4]]"),
    moved.replace("[[4]]到[[5]]", "[[5]]到[[4]]"),
    moved.replace("[[4]]", "[[6]]"),
    moved.replace("[[2]]", ""),
    moved + "９９９",
  ])
    assert.throws(() => apply(source, wrong), unsafe);
  assert.throws(
    () => apply("Price is $5$, sales are $7$.", "价格为[[2]]，销量为[[1]]。"),
    unsafe,
  );
  assert.equal(apply("at least 4 metres", "至少 [[1]] 米"), "至少 4 米");
  assert.throws(() => apply("at least 4 metres", "至多 [[1]] 米"), unsafe);
  const range = "At least 4 metres and at most 7 metres.";
  assert.equal(apply(range, "至少[[1]]米，至多[[2]]米。"), "至少4米,至多7米。");
  assert.throws(() => apply(range, "至多[[1]]米，至少[[2]]米。"), unsafe);
  const reminder = "不要忘记反转不等号。";
  assert.equal(
    apply("Do not forget to reverse the inequality.", reminder),
    reminder,
  );
  assert.equal(apply("Reverse the inequality.", reminder), reminder);
  assert.throws(
    () => apply("Do not reverse the inequality.", reminder),
    unsafe,
  );
  assert.throws(
    () => apply("Do not forget to reverse the inequality.", "不要反转不等号。"),
    unsafe,
  );
  const warning =
    "A mistake is dividing by $-2$ without reversing the inequality.";
  for (const phrase of ["不反转不等号", "不改变不等号方向"])
    assert.ok(
      apply(warning, "错误做法是除以[[1]]而" + phrase + "。").includes(phrase),
    );
  for (const wrong of [
    "错误做法是除以[[1]]并反转不等号。",
    "除以[[1]]时不得不改变不等号方向。",
  ])
    assert.throws(() => apply(warning, wrong), unsafe);
  assert.throws(
    () => apply("Reverse the inequality.", "不改变不等号方向。"),
    unsafe,
  );
});

test("teaching examples use equilibrium sales at a slack cap and reciprocal rates for inverted units", async (t) => {
  const {
    teachingMarket,
    slopeCheck,
    alignWorkedPrice,
    groundedFormula,
    originality,
    documentPlan,
  } = await stage2Api(t, {
    additionalExports:
      'export {teachingMarket} from "./cloud/exams/teaching-market.ts"; export {slopeCheck,alignWorkedPrice} from "./cloud/exams/teaching.ts";export {groundedFormula} from "./cloud/exams/formula.ts"; export {originality} from "./cloud/exams/originality.ts"; export {documentPlan} from "./app/exams/paper-plan.ts";',
  });
  const out = teachingMarket(
    "$Q_d=36-3P$, $Q_s=2P-6$. A ceiling of 10 limits actual sales to 6. Lower the ceiling to 6. 最高价为10，求成交量。",
  );
  for (const s of [
    "$P^*=8.4$",
    "actual sales are $10.8$",
    "实际成交量为 $10.8$",
    "18-6=12",
    "actual sales to $6$",
  ])
    assert.ok(out.includes(s), s);
  assert.equal(teachingMarket(out), out);
  const swap = slopeCheck(
    "The points are (0,9) and (4,21).",
    "If you obtained a slope of 4, you divided hours by credits. 若得到斜率为 4，可能把小时除以积分。",
  );
  assert.ok(
    swap.includes("$m=3$") && swap.includes("$1/3$") && !swap.includes("4"),
  );
  const item = (name, excerpt) =>
    groundedFormula(
      { kind: "formula", name, detail: "...", refs: [{ ...ref, excerpt }] },
      "English",
    );
  assert.match(
    item("Equation from slope and point", "y=mx+c and c=y1-mx1.").detail,
    /c=y_1-mx_1/u,
  );
  assert.match(
    item(
      "Completed-square form",
      "For f(x)=ax^2+bx+c, completing the square gives",
    ).detail,
    /a\(x-h\)\^2\+k/u,
  );
  const old =
    "A market has inverse demand $P=40-3Q$ and inverse supply $P=8+2Q$, with quantity in units per week and price in credits per unit.";
  const next =
    "A market has inverse demand $P=30-2Q$ and inverse supply $P=6+Q$, with quantity in units per week and price in credits per unit.";
  const ask =
    "Find the quantity demanded and the quantity supplied at the ceiling of 9 and the shortage.";
  const history = [
    old +
      " State the quantity demanded and the quantity supplied at a price of 12 and explain the imbalance.",
  ];
  const check = originality([], history);
  assert.ok(check({ stem: next, parts: [{ ask }] }));
  assert.equal(check({ stem: next, parts: [{ ask }] }), false);
  assert.equal(
    originality(
      [{ role: "mock", text: history[0] }],
      [],
    )({ stem: next, parts: [{ ask }] }),
    false,
  );
  const part = {
    answer: "Below the equilibrium price of 12 credits.",
    steps: [{ text: "$P=14$." }],
  };
  alignWorkedPrice(next, part);
  assert.equal(part.answer, "Below the equilibrium price of 14 credits.");
  const instructions =
    'Use the compact quadratic model with four integer parameters and targets "vertex" and "span". No custom scenario. Show working.';
  const batch = {
    input: { mode: "mock" },
    plan: {
      rules: [
        "Write English questions; provide explanations and notes in English and Chinese.",
        "Write your answers in English.",
      ],
      sections: [{ instructions }],
    },
  };
  const view = documentPlan(batch, "paper");
  assert.deepEqual(view.rules, ["Write your answers in English."]);
  assert.equal(view.sections[0].instructions, "Show working.");
  assert.equal(batch.plan.sections[0].instructions, instructions);
});

test("equivalent notes shapes, currency and inequalities still bind to approved source lines", () => {
  const data = structuredClone(handout);
  const q = data.questions[0];
  delete data.questions;
  data.exercises = q;
  delete q.options;
  q.correct = null;
  q.refs = { source: "2", page: "4", line: "1" };
  q.parts[0].marks = "2";
  q.parts[0].steps[0].marks = "2";
  delete data.chapter.gaps;
  const concept = data.chapter.concepts[0];
  concept.chart = null;
  concept.body = "For $x<y$ and $z>0$, compare $5 and $10.\\n比较两种价格。";
  const reading = validateNotes(data);
  assert.equal(reading.questions[0].parts[0].marks, 2);
  assert.equal(reading.questions[0].refs[0].page, 4);
  assert.equal(reading.chapter.gaps, "");
  assert.match(reading.chapter.concepts[0].body, /\n比较/u);
  assert.equal(q.parts[0].marks, "2");
});

test("malformed exercise boundaries never invent a reference or expose partial content", () => {
  const exercise = { topic: notes.topics[0], ...analysis };
  delete exercise.refs;
  const body = JSON.stringify({ questions: [exercise, exercise], chapter })
    .replace('}]},{"topic"', '},{"topic"')
    .replace('}]}],"chapter"', '}],"chapter"');
  assert.throws(() => JSON.parse(body));
  const parsed = parseIntakeModelJson(body, normalizeExamContent);
  assert.deepEqual(parsed, { questions: [exercise, exercise], chapter });
  const first = request(0, [], notes, "notes").validate(parsed, true);
  assert.equal(first.pending.issue, "exam_reference");
  assert.deepEqual(first.questions, []);
  assert.deepEqual(first.pending.slots, []);
  const work = generation(
    { input: { ...input, mode: "notes" }, progress: 0, count: 2, plan: notes },
    pages,
    [],
    first.pending,
  );
  assert.match(JSON.parse(work.source).repair.only, /only \{questions/u);
  assert.ok(!work.source.includes(chapter.concepts[0].body));
  const ready = work.validate(
    { questions: [{ ...analysis, refs: [] }, analysis] },
    true,
  );
  assert.deepEqual(ready.chapter, first.pending.chapter);
  assert.equal(ready.questions.length, 1);
  assert.throws(
    () =>
      parseIntakeModelJson(
        body.replace('"chapter":', '"chapter":null,"chapter":'),
        normalizeExamContent,
      ),
    unsafe,
  );
});

test("a complete exercise survives chapter repair and cannot be silently replaced", () => {
  const { pending } = request(0, [], notes, "notes").validate(
    one(analysis),
    true,
  );
  assert.equal(pending.issue, "exam_schema");
  assert.equal(pending.slots.length, 1);
  const work = generation(
    { input: { ...input, mode: "notes" }, progress: 0, count: 2, plan: notes },
    pages,
    [],
    pending,
  );
  assert.match(JSON.parse(work.source).repair.only, /only \{chapter/u);
  assert.ok(!work.source.includes(analysis.stem));
  const result = work.validate(
    { chapter, questions: [{ stem: "Replacement" }] },
    true,
  );
  assert.deepEqual(result.questions, pending.slots);
  assert.throws(
    () =>
      work.validate(
        { chapter, questions: [{ stem: "<script>bad</script>" }] },
        true,
      ),
    unsafe,
  );
});

test("exam diagnostics separate cited, mathematical, unsafe and incomplete output without course text", () => {
  for (const [change, reason] of [
    [(c) => (c.refs = [{ source: 2, page: 4, line: 999 }]), "exam_reference"],
    [(c) => (c.body = "Missing $x+1"), "exam_math"],
    [(c) => (c.body = "<a href='x'>Read</a>"), "forbidden_text"],
    [(c) => (c.body = "$x<y$ <img src=x onerror=alert(1)>"), "forbidden_text"],
    [(c) => (c.body = String.raw`$\href{mine}{x}$`), "forbidden_text"],
    [(c) => (c.unexpected = "unknown field"), "exam_schema"],
  ]) {
    const d = structuredClone(handout);
    change(d.chapter.concepts[0]);
    assert.throws(
      () => validateNotes(d),
      (e) => {
        assert.deepEqual(modelOutputDiagnostic(e), { reason });
        return true;
      },
    );
    if (reason === "forbidden_text")
      assert.throws(
        () => request(0, [], notes, "notes").validate(d, true),
        unsafe,
      );
  }
});

function forbiddenText(error) {
  assert.equal(error.code, "UNSAFE_OUTPUT");
  assert.deepEqual(modelOutputDiagnostic(error), { reason: "forbidden_text" });
  return true;
}

test("exam scheme checks respect label boundaries and preserve cost mathematics", () => {
  for (const label of [
    "Cost profile:",
    "Risk PROFILE ：",
    "销售额 Ｐｒｏｆｉｌｅ：",
    "microfile:",
    "metadata: text/html",
    "myJavaScript:",
    "myVBScript:",
  ]) {
    const d = structuredClone(handout);
    const body = label + " $C(q)=3q+2$.";
    d.chapter.concepts[0].body = body;
    assert.equal(validateNotes(d).chapter.concepts[0].body, body);
  }
});

test("academic file captions and bounded input variables preserve the exact reply", () => {
  for (const body of [
    "Data file:",
    "Data file: annual production figures.",
    "Data file: annual production figures. Assume $0 < input < 10$.",
    "Source ＦＩＬＥ： annual returns.",
    "Data file: Opportunity cost.docx.",
    "Source File: Opportunity cost.docx.",
    "File: Lecture_01 (v1.2).PDF",
    "Data file — Opportunity cost.docx.",
    'Input File: "Costs 2026.csv", followed by a table.',
    "Source file: ‘Week 2 – Cost.pptx’ (slide 4).",
    "Output file: costs.xlsx; Data file: 2026 Q1.csv.",
    "资料来源 Ｓｏｕｒｃｅ Ｆｉｌｅ： 机会成本（第二讲）.docx。比较 0 < input < 10。",
    "Data file: 机会成本.pdf，见第 1 页。",
    "0 < input < 10",
    "0 < input < 10, so output > 0.",
    "If 0<input<10, use the interior solution.",
    "−1.5 < INPUT ≤ N. Compare 2 < input <= upper_bound.",
    "Apply 0 < input < 10, then -1 < input < 2.5.",
    "Assume $0<input<10$.",
    "x < p > 1",
    "Compare $x < p > 1$ with $0 < input < 10$.",
    "Use \\(-1.5 < input < N\\) for the comparison.",
  ]) {
    const d = structuredClone(handout);
    d.chapter.concepts[0].body = body;
    assert.equal(validateNotes(d).chapter.concepts[0].body, body);
  }
});

test("unsafe syntax takes priority over missing fields, layout and partial repair", () => {
  const work = request(0, [], notes, "notes");
  const d = structuredClone(handout);
  delete d.chapter.concepts[0].check;
  assert.equal(work.validate(d, true).pending.issue, "exam_schema");
  for (const bad of [
    "<script>alert(1)</script>",
    "Data file: /private",
    "Data file:relative/path",
    "Data file: relative/path",
    "Source File: ../Opportunity cost.docx.",
    "Data File: C:\\private\\file.pdf",
    "Data file: %2Fprivate.pdf",
    "Data file: name.pdf/secret",
    "Source File: notes.pdf.exe",
    "Source File: notes.pdf%2fprivate",
    "Source File: notes.pdf?download=1",
    "Source File:" + " ".repeat(247) + "notes.pdf/private",
    "Source File: notes.pdf. file:relative.pdf",
    "Data file: notes.pdf. Source File: /private.pdf",
    "Data file: notes.pdf. javascript:alert(1)",
    "Source File: cost.docx. <script>alert(1)</script>",
    "[Open](file: notes.pdf)",
    "0 < input < 10. <input name=evil>",
    "0 < input < 10. file:///private",
    "0 <input> 10",
    "0 <input type=hidden> 10",
    "0 <input < 10 onfocus=alert(1)>",
    "0 < input onfocus=alert(1)>",
    "0 <input <script>alert(1)</script>",
    "0 < input < 10 <img src=x onerror=alert(1)>",
    "Data file: annual production figures. file:///private",
    "Data file: annual returns. <input type=text>",
    "x <p> 1",
    "x < p > 1 <script>alert(1)</script>",
    "Assume $0 < input < 10$. <input>",
    "$0 <input name=x> 10$",
    "Assume $0 < input < 10$. java\u200bscript:alert(1)",
    "Data ＦＩＬＥ： ///private",
    "file:///etc/passwd",
    "[link](FiLe :/private)",
    "附件ＦＩＬＥ：///private",
    "（javascript：alert(1)）",
    "VBscript:msgbox(1)",
    "java\u200bscript:alert(1)",
    "data:text/html,abc",
    "data:image/svg+xml,abc",
    "data:application/xhtml+xml,abc",
    "https://example.invalid",
  ]) {
    d.chapter.concepts[0].body = bad;
    assert.throws(() => work.validate(d, true), forbiddenText);
  }
  assert.throws(
    () => proposal().validate({ unexpected: { nested: ["file:///private"] } }),
    forbiddenText,
  );
  assert.throws(
    () => request().validate({ questions: [{}, { stem: "<script>" }] }, true),
    forbiddenText,
  );
  assert.throws(
    () => work.validate({ "<script>": 1, questions: "bad" }, true),
    forbiddenText,
  );
});

test("one unmatched closer between complete concepts can be repaired without losing a field", () => {
  const data = structuredClone(handout);
  data.chapter.concepts.push({
    ...data.chapter.concepts[0],
    heading: "Application",
  });
  const json = JSON.stringify(data);
  const extra = json.replace(
    '},{"heading":"Application"',
    '}},{"heading":"Application"',
  );
  assert.throws(() => JSON.parse(extra));
  assert.deepEqual(parseIntakeModelJson(extra, normalizeExamContent), data);
  assert.throws(
    () =>
      parseIntakeModelJson(
        extra.replace(
          '"heading":"Application"',
          '"heading":"Other","heading":"Application"',
        ),
        normalizeExamContent,
      ),
    unsafe,
  );
  assert.throws(
    () => parseIntakeModelJson(extra + "}", normalizeExamContent),
    unsafe,
  );
});
