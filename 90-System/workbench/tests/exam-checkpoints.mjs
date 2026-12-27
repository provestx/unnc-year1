// Synthetic model content only. No credential, application user or file.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const {
  generation,
  mayRetry,
  citations,
  normalizeExamContent,
  scopeNotes,
  readFile,
  packFiles,
  editions,
  renderStudyMath,
  splitStudyMath,
} = await stage2Api(
  { after },
  {
    additionalExports: [
      'export {generation} from "./cloud/exams/generate.ts";',
      'export {mayRetry} from "./cloud/exams/model.ts";',
      'export {citations} from "./cloud/exams/citations.ts";',
      'export {normalizeExamContent} from "./cloud/exams/fractions.ts";',
      'export {scopeNotes} from "./app/exams/notes.ts";',
      'export {readFile,packFiles,editions} from "./app/exams/files.ts";',
      'export {renderStudyMath,splitStudyMath} from "./lib/study-math.ts";',
    ].join("\n"),
  },
);

const plan = {
  language: "English",
  topics: ["Rates"],
  minutes: 15,
  rules: [],
  unknown: "No duration was given.",
  excluded: "Trade",
  sections: [
    {
      type: "Multiple choice",
      choice: true,
      marks: 2,
      count: 1,
      level: "foundation",
      instructions: "Select one.",
    },
  ],
};
const batch = {
  input: { mode: "mock", sources: [{ role: "mock" }] },
  plan,
  count: 1,
  progress: 0,
};
const pages = [
  {
    source: 1,
    page: 2,
    unit: "page",
    role: "mock",
    text: "Slope measures a rate of change in volume per unit time.",
  },
];
const refs = [{ source: 1, page: 2, line: 1 }];
const q = {
  topic: "Rates",
  stem: "A pump fills a vessel at a constant rate.",
  options: ["1 L/s", "2 L/s", "4 L/s"],
  correct: 2,
  parts: [
    {
      ask: "How fast is water entering the tank?",
      answer: "2 L/s",
      marks: 2,
      review: "Check the change in volume.",
      steps: [{ text: "The increase is 8 L over 4 s.", marks: 2 }],
    },
  ],
  refs,
};
const unsafe = { code: "UNSAFE_OUTPUT" };

test("PDF typography can match a whole selected quotation but never change sign, unit, precision, exponent or page", () => {
  const source =
    "The ﬁrm’s margin fell by − 12.50 ％ this week. Demand is measured in m².";
  const { bind } = citations([{ ...pages[0], text: source }]);
  const cite = (excerpt, page = 2) =>
    bind({ source: 1, page, excerpt }).excerpt;
  assert.equal(
    cite("The firm's margin fell by -12.50% this week."),
    "The ﬁrm’s margin fell by − 12.50 ％ this week.",
  );
  for (const quote of [
    "12.50% this week.",
    "-12.50",
    "-12.5% this week.",
    "+12.50% this week.",
    "margin rose by -12.50%",
    "measured in m2.",
    "irm's margin",
  ])
    assert.throws(() => cite(quote), unsafe, quote);
  assert.throws(() => cite("The firm's margin", 1), unsafe);
});

test("padded math and single JSON backslashes render with the same commands used in print", () => {
  const raw = String.raw`{"text":"$ 2 \times 3 = 6 $ and \(x \neq 0\) and $\frac{3}{4}$, $ 2 $","other":"Use $5 and $10."}`;
  const parsed = JSON.parse(normalizeExamContent(raw));
  assert.equal(parsed.other, "Use $5 and $10.");
  const input = structuredClone(q);
  input.parts[0].review = parsed.text;
  const checked = generation(batch, pages, []).validate(
    { questions: [input] },
    true,
  );
  const maths = splitStudyMath(checked.questions[0].parts[0].review).filter(
    (p) => p.expression,
  );
  assert.deepEqual(
    maths.map((p) => p.expression),
    [
      String.raw`2 \times 3 = 6`,
      String.raw`x \neq 0`,
      String.raw`\frac{3}{4}`,
      "2",
    ],
  );
  assert.ok(maths.every((p) => renderStudyMath(p.expression)));
  assert.equal(
    normalizeExamContent(JSON.stringify(parsed)),
    JSON.stringify(parsed),
  );
  for (const broken of [
    "$x + 1",
    "$ \\frac{1} $",
    "$ \\badcommand{x} $",
    "$\\href{https://unsafe.invalid/}{x}$",
  ])
    assert.throws(
      () =>
        generation(batch, pages, []).validate(
          { questions: [{ ...q, stem: broken }] },
          true,
        ),
      unsafe,
      broken,
    );
});

test("a failure is localised without placing the answer or provider text in a batch", () => {
  const issues = [];
  const broken = structuredClone(q);
  broken.parts[0].steps[0].text = "First $x=1$. Then $\\frac{2}$";
  assert.throws(
    () =>
      generation(batch, pages, [], undefined, (i) => issues.push(i)).validate(
        { questions: [broken] },
        true,
      ),
    unsafe,
  );
  assert.deepEqual(issues, [
    {
      slot: 0,
      issue: "exam_math",
      source: 1,
      page: 2,
      line: 1,
      span: [0, pages[0].text.length],
      part: 0,
      field: "steps",
      item: 0,
      formula: 1,
    },
  ]);
  const wrong = { ...q, refs: [{ source: 1, page: 2, line: 999 }] };
  assert.throws(
    () =>
      generation(batch, pages, [], undefined, (i) => issues.push(i)).validate(
        { questions: [wrong] },
        true,
      ),
    unsafe,
  );
  assert.deepEqual(issues[1], {
    slot: 0,
    issue: "exam_reference",
    field: "refs",
    source: 1,
    page: 2,
    line: 999,
  });
});

test("a bad formula sheet is repaired separately and cannot replace an accepted question", () => {
  const invalid = {
    kind: "formula",
    name: "Slope",
    detail: "$\\frac{1}$",
    refs,
  };
  const partial = generation(batch, pages, []).validate(
    { questions: [q], formulae: [invalid] },
    true,
  );
  assert.deepEqual(partial.questions, []);
  assert.equal(partial.pending.issue, "exam_math");
  const work = generation(
    { ...batch, repair: "exam_math" },
    pages,
    [],
    partial.pending,
  );
  assert.equal(work.unit.size, 0);
  assert.ok(!work.source.includes(q.parts[0].review));
  assert.match(JSON.parse(work.source).repair.only, /only \{formulae/);
  assert.throws(
    () => work.validate({ questions: [q], formulae: [] }, true),
    unsafe,
  );
  assert.throws(() => work.validate({}, true), unsafe);
  const ready = work.validate({ formulae: [] }, true);
  assert.deepEqual(ready.questions, partial.pending.slots);
  assert.throws(
    () =>
      generation(batch, pages, []).validate(
        { questions: [q], formulae: [{ ...invalid, detail: "<script>" }] },
        true,
      ),
    unsafe,
  );
});

test("practice and full manifests exclude the independently available sheet of formulas", () => {
  const files = editions({ ...batch, done: 1, formulaBooks: [1] });
  assert.ok(files.some((f) => f.part === "formula"));
  assert.deepEqual(
    packFiles(files, false).map((f) => f.part),
    ["paper", "sheet"],
  );
  assert.deepEqual(
    packFiles(files, true).map((f) => f.part),
    ["paper", "sheet", "key", "review"],
  );
  const chapter = editions({ ...batch, input: { mode: "notes" }, done: 1 });
  assert.deepEqual(
    packFiles(chapter, true).map((f) => f.part),
    ["notes", "paper", "key", "index"],
  );
  assert.equal(scopeNotes(plan, plan.unknown + " ").length, 2);
  assert.equal(scopeNotes(plan, "There is a different issue.").length, 3);
});

test("planning accepts quoted integers, rejects contradictory layouts and records only approved field paths", () => {
  const issues = [];
  const work = generation(
    { ...batch, plan: undefined },
    pages,
    [],
    undefined,
    (p) => issues.push(p),
  );
  const result = {
    plan: {
      ...plan,
      difficulty: "short",
      minutes: "15",
      sections: [
        {
          ...plan.sections[0],
          count: "1",
          marks: "2",
          optionCount: "4",
          partMarks: null,
        },
      ],
    },
    evidence: [{ topic: "1", ref: { source: "1", page: "2", line: "1" } }],
  };
  const good = work.validate(result, true);
  assert.equal(good.plan.minutes, 15);
  assert.equal(good.plan.sections[0].optionCount, 4);
  assert.equal(good.evidence[0].ref.excerpt, pages[0].text);
  result.plan.sections[0].optionCount = "99";
  assert.throws(() => work.validate(result, true), unsafe);
  assert.deepEqual(issues[0], {
    issue: "exam_schema",
    field: "optionCount",
    section: 0,
  });
  result.plan.sections[0].optionCount = "4";
  result.plan.sections[0].partMarks = ["1", "1"];
  assert.throws(() => work.validate(result, true), unsafe);
  result.plan.sections[0].partMarks = null;
  result.evidence[0].ref.line = "2";
  assert.throws(() => work.validate(result, true), unsafe);
  assert.deepEqual(issues.at(-1), {
    issue: "exam_reference",
    field: "refs",
    source: 1,
    page: 2,
    line: 2,
  });
});

test("editable plans preserve optional section instructions without weakening constraints", () => {
  const work = generation({ ...batch, plan: undefined }, pages, []);
  const base = { ...plan.sections[0] };
  delete base.instructions;
  const proposed = (fields) =>
    work.validate(
      {
        plan: {
          ...plan,
          difficulty: "standard",
          sections: [{ ...base, ...fields }],
        },
        evidence: [{ topic: 1, ref: { source: 1, page: 2, line: 1 } }],
      },
      true,
    ).plan.sections[0];
  assert.equal(proposed({}).instructions, "");
  assert.equal(proposed({ instructions: null }).instructions, "");
  assert.equal(proposed({ instructions: [] }).instructions, "");
  assert.equal(
    proposed({ instructions: ["Select one.", "Use 0 < input < 10."] })
      .instructions,
    "Select one.\nUse 0 < input < 10.",
  );
  for (const instructions of [
    5,
    {},
    [null],
    ["Select one", 3],
    ["x".repeat(301)],
    ["<script>unsafe()</script>"],
    ["file:///etc/passwd"],
  ])
    assert.throws(() => proposed({ instructions }), unsafe);
  assert.throws(() => proposed({ instructions: null, role: "owner" }), unsafe);
  assert.throws(
    () => proposed({ instructions: ["Select one."], marks: 0 }),
    unsafe,
  );
});

test("capture-only recovery cannot start another request on missing, stale or uncertain execution records", async () => {
  const attempt = { id: "attempt", operation: "op" };
  const work = { ...batch, id: "batch", state: "uncertain", attempt };
  let record = null;
  const db = {
    prepare(sql) {
      assert.match(sql, /workbench_snapshot/);
      return {
        bind(id) {
          assert.equal(id, "stage2-budget:execution.alice.op");
          return {
            first: async () =>
              record ? { payload: JSON.stringify(record) } : null,
          };
        },
      };
    },
  };
  const check = (state = "uncertain") =>
    mayRetry(db, "alice", { ...work, state }, new Error("unknown"), true);
  for (const status of [
    null,
    "unknown",
    "claimed",
    "reserved",
    "dispatch_intent",
    "returned",
    "captured",
    "complete",
  ]) {
    record = status ? { attemptId: attempt.id, state: status } : null;
    assert.equal(await check(), false);
    assert.equal(await check("running"), false);
  }
  record = { attemptId: "other", state: "not_sent" };
  assert.equal(await check(), false);
  record = { attemptId: attempt.id, state: "not_sent" };
  assert.equal(await check(), false);
  record.result = {
    attemptId: attempt.id,
    operationId: attempt.operation,
    intakeId: "other",
    billing: "not_sent",
  };
  assert.equal(await check(), false);
  record.result.intakeId = "batch";
  assert.equal(await check(), true);
});

test("every secured book projection requires the matching version, including direct PDF and preview reads", async () => {
  const b = {
    ...batch,
    state: "complete",
    id: "batch",
    revision: "r",
    done: 1,
    questionVersions: ["v1"],
  };
  const files = editions(b);
  const seen = [];
  const client = {
    get: async (request) => {
      seen.push(request);
      return { reading: { questions: [], questionVersion: "v1" } };
    },
  };
  const read = (b, file) =>
    readFile(client, b, file, new AbortController().signal);
  for (const file of files) {
    const reading = await read(b, file);
    assert.equal(reading.questionVersion, "v1");
    assert.deepEqual(seen.at(-1), {
      id: "batch",
      part: file.part,
      book: 1,
      revision: "r",
    });
    await assert.rejects(() => read({ ...b, questionVersions: ["v2"] }, file), {
      code: "REVISION_CONFLICT",
    });
  }
  const conflict = {
    ...b,
    questionIssues: [{ number: 2, book: 1, reason: "no_match" }],
  };
  assert.deepEqual(editions(conflict), []);
  const calls = seen.length;
  for (const file of files)
    await assert.rejects(() => read(conflict, file), { code: "UNSAFE_OUTPUT" });
  assert.equal(seen.length, calls);
});
