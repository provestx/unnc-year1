import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";
const {
  generation,
  project,
  studyGuide,
  chapterDisplay,
  examIssue,
  intervalExample,
  guideMarks,
  coordinate,
} = await stage2Api(
  { after },
  {
    additionalExports: [
      'export {generation,project} from "./cloud/exams/generate";',
      'export {examIssue} from "./cloud/exams/output";',
      'export {intervalExample} from "./cloud/exams/curve";',
      'export {guideMarks,coordinate} from "./app/exams/notes-figure";',
      'export {studyGuide,chapterDisplay} from "./app/exams/notes-display";',
    ].join("\n"),
  },
);
const pages = [
  {
    source: 1,
    page: 3,
    unit: "slide",
    role: "course",
    text: "The slope measures change in output per unit input. Subtract coordinates in the same order.",
  },
];
const refs = [{ source: 1, page: 3, line: 1 }];
const plan = {
  topics: ["Linear models"],
  sections: [],
  language: "English",
  difficulty: "Standard",
  minutes: 0,
  rules: [],
  excluded: "",
  unknown: "",
};
const batch = {
  input: { mode: "notes", sources: [{ role: "course" }] },
  sources: [{ title: "Lines.pptx" }],
  progress: 0,
  count: 1,
  plan,
  attempt: { guide: 2 },
};
const c = {
  heading: "Slope",
  body: "Slope gives the change in output per unit of input.",
  example: "A vertical change of 12 in 3 seconds gives a rate of 4 per second.",
  check: "Compare your result to the diagram.",
  refs,
};
const q = {
  topic: plan.topics[0],
  model: {
    type: "line",
    values: [2, 5, 4, 13],
    targets: ["slope", "equation"],
  },
  refs,
};
const question = {
  prompt: "Find the slope of $y=2x+3$.",
  answer: "2",
  reason: "The coefficient of $x$ is 2.",
};
const raw = (overrides = {}) => ({
  questions: [q],
  chapter: { concepts: [{ ...c, ...overrides }], index: [], gaps: "" },
});
const request = (b = batch) => generation(b, pages, []);
const ready = (input) => request().validate(raw(input), true);
test("old attempts retain the original envelope and partial result until a new attempt is created", () => {
  const old = request({ ...batch, attempt: { id: "old", since: 0 } });
  assert.equal(old.templateId, "exam-unit-v1");
  assert.equal(request().templateId, "exam-notes-v2");
  assert.deepEqual(old.validate(raw(), true), ready({}));
  for (const patch of [
    { example: ["One step.", "A second step."] },
    { check: question },
    { focus: "The rate of change." },
  ]) {
    const partial = old.validate(raw(patch), true);
    assert.equal(partial.pending.issue, "exam_schema");
    assert.equal(partial.pending.slots.length, 1);
    const v2 = ready(patch);
    assert.ok(v2.chapter && v2.questions.length === 1);
  }
});
test("answers, givens and citations stay with the right view; scalar quiz fields do not require another request", () => {
  const source = raw({
    focus: "Use both coordinates.",
    condition: "The inputs must differ.",
    example: ["The inputs differ by 3.", "The change in output is 12."],
    check: {
      question: question.prompt,
      answer: 2,
      explanation: question.reason,
    },
    recall: {
      prompt: "True or false? A vertical line has zero slope.",
      answer: false,
      reason: "The denominator is zero.",
    },
  });
  const before = structuredClone(source);
  const reading = request().validate(source, true);
  const study = project([reading], "notes", "English");
  assert.deepEqual(source, before);
  assert.deepEqual(study.questions, []);
  const guide = studyGuide(batch, study.chapter);
  assert.equal(guide.english, true);
  assert.deepEqual(guide.units[0].example, source.chapter.concepts[0].example);
  assert.equal(guide.checks.length, 2);
  assert.equal(guide.checks[0].answer, "false");
  assert.deepEqual(guide.checks[1], question);
  assert.equal(
    chapterDisplay(batch, study.chapter).references[0][0].location,
    "幻灯片 3",
  );
  assert.ok(
    !JSON.stringify(project([reading], "paper")).includes(question.reason),
  );
  assert.equal(project([reading], "key").questions.length, 1);
});
test("discard an incoherent self-check without discarding the validated handout or independent exercise", () => {
  for (const check of [
    { ...question, answer: "3", reason: "Read the last number." },
    {
      prompt: "Find the slope through $(1,2)$ and $(3,6)$.",
      answer: "4",
      reason: "The vertical difference is 4.",
    },
    { ...question, reason: "$6-2=3$" },
    { ...question, prompt: "Find the slope. The answer is 2." },
    { ...question, prompt: "Recheck the example above." },
    { ...question, reason: null },
  ]) {
    const reading = ready({ check });
    assert.equal(reading.questions.length, 1);
    assert.equal(reading.chapter.concepts[0].quiz, undefined);
    const guide = studyGuide(
      batch,
      project([reading], "notes", "English").chapter,
    );
    assert.ok(guide.checks.length);
    assert.ok(!guide.checks.some((q) => q.prompt === check.prompt));
  }
});
test("an invalid reference or hidden script must not be normalised away", () => {
  assert.equal(
    ready({ refs: [{ source: 1, page: 9, line: 1 }] }).pending.issue,
    "exam_reference",
  );
  for (const field of ["check", "recall"])
    assert.throws(
      () => ready({ [field]: { prompt: "<script>bad()</script>" } }),
      (e) => examIssue(e) === "blocked",
    );
});
test("old bilingual notes give a new standalone question; shortage can exceed actual sales", () => {
  const old = {
    chapter: {
      concepts: [
        {
          heading: "Ceiling · 价格上限",
          body: "A binding price ceiling creates a shortage.\n上限低于均衡价时，出现短缺。",
          example: "At a binding ceiling, $Q_d=40$, $Q_s=10$.",
          check: "若短缺大于实际销量需重查。",
          refs,
        },
      ],
      index: [],
      gaps: "",
    },
    questions: [],
  };
  const before = structuredClone(old);
  const study = project([old], "notes", "中英双语");
  const guide = studyGuide(
    { ...batch, plan: { language: "中英双语" } },
    study.chapter,
  );
  assert.deepEqual(old, before);
  assert.doesNotMatch(JSON.stringify(guide), /需重查|creates a shortage/);
  assert.match(guide.units[0].pitfall, /40-10=30/);
  assert.match(guide.checks[0].prompt, /Q_d=\d+/);
  assert.match(guide.checks[0].reason, /回算/);
});

test("proofs that cancel one identical slope are distinct from unsupported equalities", () => {
  const example = "令 $3x+2=3x+11$ 得 $2=11$，矛盾，故无交点。";
  const check = {
    prompt: "Do the lines $y=2x+5$ and $y=2x+17$ meet?",
    answer: "No.",
    reason: "$2x+5=2x+17$ gives $5=17$, a contradiction.",
  };
  const out = ready({ example, check }).chapter.concepts[0];
  assert.match(out.example, /2\\ne 11/);
  assert.match(out.quiz.reason, /5\\ne 17/);
  for (const invalid of [
    "$2=11$",
    "$4x+2=3x+11$ 得 $2=11$，矛盾。",
    example.replace("2=11", "2=12"),
  ])
    assert.equal(ready({ example: invalid }).pending.issue, "exam_answer");
});
test("closed extrema use feasible inputs, ties and exact vertex; no inference from mixed functions or open domains", () => {
  const prompt =
    "已知 $f(x)=16-(x-4)^2$ 定义在 $[2,7]$ 上，求该区间上的最大值与最小值。";
  const fixed = ready({
    check: { prompt, answer: "最小值 $-3$。", reason: "$f(7)=7$。" },
  }).chapter.concepts[0].quiz;
  assert.match(fixed.answer, /\$7\$.*x=7.*\$16\$.*x=4/);
  assert.match(fixed.reason, /f\(2\)=12.*f\(4\)=16.*f\(7\)=7/);
  const sample = intervalExample("$f(x)=9-(x-3)^2$ on $[1,5]$", true);
  assert.match(sample.answer, /x=1, 5/);
  assert.deepEqual(guideMarks(sample.chart), [{ name: "V", x: 3, y: 9 }]);
  for (const [x, y] of sample.chart.lines[0].points)
    assert.equal(y, 9 - (x - 3) ** 2);
  assert.doesNotMatch(
    intervalExample("$y=(x-2)^2+3$ on $[4,6]$", true).answer,
    /x=2/,
  );
  for (const input of [
    prompt.replace("[2,7]", "(2,7]"),
    prompt + " $g(x)=4x^2$",
    prompt.replace("$f", "$-f"),
    prompt + "仅限整数",
  ])
    assert.equal(intervalExample(input, false), undefined);
});
test("mark a visible intersection and a binding cap without extrapolation or long binary tails", () => {
  const c = {
    x: "Quantity",
    y: "Price",
    lines: [
      {
        name: "Demand",
        points: [
          [0, 20],
          [10, 0],
        ],
      },
      {
        name: "Supply",
        points: [
          [0, 2],
          [10, 12],
        ],
      },
      {
        name: "Ceiling",
        points: [
          [0, 5],
          [10, 5],
        ],
      },
    ],
  };
  assert.deepEqual(guideMarks(c), [
    { name: "E", x: 6, y: 8 },
    { name: "Qs", x: 3, y: 5 },
    { name: "Qd", x: 7.5, y: 5 },
  ]);
  c.lines[2].points[1][0] = 6;
  assert.equal(guideMarks(c).length, 1);
  c.lines[0].points.splice(1, 0, [3, 18]);
  assert.deepEqual(guideMarks(c), []);
  assert.equal(coordinate(16 / 3), "16/3");
  assert.equal(coordinate(28 / 3), coordinate(4 + 16 / 3));
});
test("fractional quiz scalars stay local and visibly wrong line comparisons are recomputed", () => {
  const check = {
    prompt: "What is the slope of $y=0.5x+2$?",
    answer: 0.5,
    reason: "The coefficient is 0.5.",
  };
  const example =
    "方案 A 为 $y=5x+10$，方案 B 为 $y=2x+40$。$x=20$ 时 $50<110$。";
  const result = project([ready({ example, check })], "notes", "English")
    .chapter.concepts[0];
  assert.equal(result.quiz.answer, "0.5");
  assert.match(result.example, /80<110/);
});
