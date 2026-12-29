// Actual component operation functions + real queue/client, with gated local
// ports and state setters. No browser, provider, real identity or database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-learning-refresh-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const ts = require("typescript");
const { build, transform } = createRequire(
  require.resolve("wrangler/package.json"),
)("esbuild");
await build({
  stdin: {
    contents:
      'export * from "./lib/learning/client.ts";export {sameGuidedTarget} from "./lib/learning/guided-answers.ts";export * from "./lib/learning/history-status.ts";export {learningContinuation} from "./lib/learning/continuation.ts";export {isGuidedUnknownAnswer} from "./lib/learning/domain.ts";export {uuid} from "./lib/stage2-contracts.ts";export {reconcileRead} from "./lib/read-reconciliation.ts";export {writeDeviceResult,removeDeviceResult} from "./lib/device-result-cache.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  LearningMutationQueue,
  LearningClientError,
  ConfirmedUnsentGrade,
  RejectedUnsentGrade,
  isGuidedUnknownAnswer,
  sameGuidedTarget,
  learningAnswerCounts,
  learningHistoryStatus,
  learningContinuation,
  createLearningClient,
  practiceRemainingSchema,
  uuid,
  writeDeviceResult,
  removeDeviceResult,
  reconcileRead,
} = await import(pathToFileURL(path.join(temp, "client.mjs")));
async function operationFactory(file, component, names) {
  const source = fs.readFileSync(path.join(app, file), "utf8");
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const body = tree.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === component,
  ).body;
  const selected = [];
  for (const node of [...tree.statements, ...body.statements]) {
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations)
      if (names.includes(declaration.name.getText(tree)))
        selected.push(`const ${declaration.getText(tree)};`);
  }
  const found = names.filter((name) =>
    selected.some((text) => text.startsWith(`const ${name} `)),
  );
  const compiled = await transform(selected.join("\n"), {
    loader: "ts",
    target: "es2022",
  });
  return new Function(
    "context",
    `var sameAnswersAsUncertainJob=context.sameAnswersAsUncertainJob;var gradableAnswers=context.gradableAnswers;var setConflictSessionId=context.setConflictSessionId;with(context){${compiled.code};return {${found.join(",")}};}`,
  );
}
const privateNames = [
  "refreshHistory",
  "invalidateReads",
  "showSession",
  "mutate",
  "restoreHistory",
];
const privateFactory = await operationFactory(
  "app/learning/PrivateLearningPanel.tsx",
  "BoundPrivateLearningPanel",
  privateNames,
);
const panelSource = ts.createSourceFile(
  "panel.tsx",
  fs.readFileSync(
    path.join(app, "app/learning/PrivateLearningPanel.tsx"),
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const panelBody = panelSource.statements.find(
  (node) =>
    ts.isFunctionDeclaration(node) &&
    node.name?.text === "BoundPrivateLearningPanel",
).body;
const initialEffect = panelBody.statements.find(
  (node) =>
    ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(panelSource) === "useEffect" &&
    node.expression.arguments[0]
      .getText(panelSource)
      .includes("initialQuestionReader"),
).expression.arguments[0];
const initialCode = await transform(
  `const effect=${initialEffect.getText(panelSource)};`,
  { loader: "ts" },
);
const initialFactory = new Function(
  "context",
  `with(context){${initialCode.code};return effect;}`,
);
const followupFactory = await operationFactory(
  "app/learning/NativeFollowupPanel.tsx",
  "BoundFollowupPanel",
  [
    "uncertain",
    "grading",
    "draftKey",
    "gradeKey",
    "clearRetainedGrade",
    "retainDraft",
    "refresh",
    "accept",
    "run",
    "commit",
    "writable",
    "submittedAnswer",
    "matchesFailedVersion",
    "retryVerified",
    "canGrade",
    "saveDraft",
    "submit",
  ],
);
const quotaSource = fs.readFileSync(
  path.join(app, "hooks/use-temporary-learning-quota.ts"),
  "utf8",
);
const quotaTree = ts.createSourceFile(
  "quota.ts",
  quotaSource,
  ts.ScriptTarget.Latest,
  true,
);
const quotaFunction = quotaTree.statements.find((node) =>
  ts.isFunctionDeclaration(node),
);
const quotaCode = await transform(
  quotaFunction.getText(quotaTree).replace(/^export /, ""),
  { loader: "ts" },
);
const quotaFactory = new Function(
  "context",
  `with(context){${quotaCode.code};return useTemporaryLearningQuota;}`,
);
const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  material: "33333333-3333-4333-8333-333333333333",
  set: "44444444-4444-4444-8444-444444444444",
  session: "55555555-5555-4555-8555-555555555555",
  revision: "66666666-6666-4666-8666-666666666666",
};
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let n = 0; n < 16; n++) await Promise.resolve();
};
function fixture(factory = privateFactory, drill = false) {
  const calls = [];
  let current = {
    ownerId: ids.owner,
    sessionId: ids.session,
    revision: ids.revision,
    source: {
      selection: {
        materialVersionId: ids.material,
        setId: ids.set,
        setRevision: "v1",
        questionIds: ["SYN-Q1"],
      },
      questions: [
        {
          questionId: "SYN-Q1",
          prompt: "Synthetic source question?",
          sources: [{ page: 1, excerptHash: "a".repeat(64) }],
        },
      ],
      fingerprint: "b".repeat(64),
    },
    answers: [],
    job: null,
    state: "active",
    mode: drill ? "drill" : "recall",
    ...(drill
      ? {
          guided: {
            basis: { sessionId: ids.session, answerId: ids.revision },
            questionId: "SYN-Q1",
            prompt: "Which synthetic condition?",
            state: "answering",
          },
        }
      : {}),
  };
  const gate = (kind, value) => {
    const pending = deferred();
    calls.push({ kind, ...pending, value });
    return pending.promise.then(() => structuredClone(value));
  };
  const client = {
    async mutateWithSession(route, input) {
      return { receipt: await this.mutate(route, input) };
    },
    async mutate(route, input) {
      await gate("POST " + route, null);
      current = {
        ...current,
        revision: crypto.randomUUID(),
        ...(route === "answer" && drill
          ? {
              guidedDraft: {
                text: input.answer,
                target: input.guidedSubmission,
              },
            }
          : route === "grade" && drill
            ? {
                guidedDraft: undefined,
                answers: [
                  {
                    answerId: crypto.randomUUID(),
                    questionId: "SYN-Q1",
                    text: current.guidedDraft.text,
                    grade: null,
                  },
                ],
              }
            : route === "answer"
              ? {
                  answers: [
                    ...current.answers,
                    {
                      answerId: crypto.randomUUID(),
                      questionId: input.questionId,
                      text: input.answer,
                      grade: null,
                    },
                  ],
                }
              : {}),
      };
      return { sessionId: current.sessionId, revision: current.revision };
    },
    session: () => gate("session", current),
    history: () =>
      gate("history", [{ sessionId: ids.session, revision: current.revision }]),
    followups: () => gate("followups", [{ questionId: current.revision }]),
  };
  const scope = {
    controller: new AbortController(),
    client,
    queue: new LearningMutationQueue(client),
    historyRead: 0,
    read: 0,
    mode: "approved_live",
  };
  const draftStorage = new Map();
  const archiveReconciliations = [];
  const context = {
    accountId: ids.owner,
    materialVersionId: ids.material,
    gradeMarkerUnreadable: false,
    retainedGrade: { current: null },
    unreadableGradeMarker: { current: null },
    isGuidedUnknownAnswer,
    sameGuidedTarget,
    target: { mode: "full" },
    draftProtected: true,
    confirmed: false,
    staleTarget: false,
    checks: {},
    learningAnswerCounts,
    learningHistoryStatus,
    learningContinuation,
    RejectedUnsentGrade,
    csrfToken: "synthetic-refresh-token",
    refreshRequest: { current: null },
    createLearningClient: ({ accountId, csrfToken, signal }) => {
      assert.equal(accountId, ids.owner);
      assert.equal(csrfToken, "synthetic-refresh-token");
      const read = (load) => {
        if (signal.aborted)
          return Promise.reject(
            new DOMException("Read cancelled", "AbortError"),
          );
        return new Promise((resolve, reject) => {
          const cancel = () =>
            reject(new DOMException("Read cancelled", "AbortError"));
          signal.addEventListener("abort", cancel, { once: true });
          load()
            .then(resolve, reject)
            .finally(() => {
              signal.removeEventListener("abort", cancel);
            });
        });
      };
      return {
        history: () => read(client.history),
        followups: () => read(client.followups),
        followupsPage: () =>
          read(client.followups).then((candidates) => ({
            candidates,
            nextCursor: null,
          })),
        followupHistoryPage: () =>
          read(client.history).then((history) => ({
            history,
            nextCursor: null,
          })),
        session: (id) => read(() => client.session(id)),
        readFollowupContext: (sessionId, answerId) =>
          read(() =>
            client.session(sessionId).then((parent) => ({
              basis: { sessionId, answerId },
              question: parent.source.questions[0]?.prompt ?? "SYNTHETIC",
              answer: parent.answers[0]?.text ?? "",
              feedback: parent.answers[0]?.grade?.feedback ?? "SYNTHETIC",
              prompt: parent.guided?.prompt ?? "Which condition was missing?",
              candidate: null,
            })),
          ),
      };
    },
    mutationVersion: { current: 0 },
    cachedReadRef: { current: false },
    sessionRef: { current },
    restorePosition: { current: null },
    writeDeviceResult,
    removeDeviceResult,
    reconcileRead,
    sessionStorage: {
      getItem: (key) => draftStorage.get(key) ?? null,
      setItem: (key, value) => draftStorage.set(key, value),
      removeItem: (key) => draftStorage.delete(key),
    },
    window: { scrollY: 0, setTimeout, clearTimeout },
    scopeRef: { current: scope },
    inProgress: { current: false },
    interactedSincePracticeRequest: { current: false },
    reviewTaskPending: { current: false },
    interactedSinceSessionRead: { current: false },
    archives: {
      completed: () => new Map(),
      acceptHistory: (rows, started) => {
        assert.ok(started instanceof Map);
        assert.ok(Array.isArray(rows));
        archiveReconciliations.push(rows);
      },
    },
    archiveReconciliations,
    visiblePractice: { current: true },
    suspended: false,
    statusRead: { current: null },
    leavePrompts: { current: { shown: new Set() } },
    working: { current: false },
    preserveOperationDraft: { current: false },
    pendingRoute: { current: null },
    gradeUncertain: { current: false },
    presentation: "inline",
    mode: "approved_live",
    principal: { kind: "account", capabilities: ["own:learning:grade"] },
    session: current,
    answer: "original draft",
    questionId: "SYN-Q1",
    draft: drill ? "synthetic followup answer" : "",
    history: [],
    candidates: [],
    busy: false,
    writing: false,
    pending: false,
    pendingControl: null,
    conflict: false,
    error: "",
    historyError: "",
    refreshError: "",
    statusReadError: "",
    notice: "",
    loaded: false,
    allowReplacement: () => true,
    onSessionReady: undefined,
    LearningClientError,
    ConfirmedUnsentGrade,
    useCallback: (fn) => fn,
    beginPending: (fn) => fn(),
    sameAnswersAsUncertainJob: () => false,
    gradableAnswers: (value) => value?.answers ?? [],
    setConflictSessionId: (value) => {
      context.conflictSessionId = value;
    },
  };
  context.live = (value) =>
    !value.controller.signal.aborted && context.scopeRef.current === value;
  for (const name of [
    "Session",
    "SessionRead",
    "HistoryFeedbackSessionId",
    "Remaining",
    "Answer",
    "Draft",
    "TargetOverride",
    "Confirmed",
    "QuestionId",
    "History",
    "Candidates",
    "FollowupCursor",
    "HistoryCursor",
    "Busy",
    "Writing",
    "Pending",
    "PendingControl",
    "Conflict",
    "Error",
    "HistoryError",
    "RefreshError",
    "StatusReadError",
    "Notice",
    "Loaded",
    "HistoryState",
    "InitialState",
    "RefreshLoading",
    "OperationRoute",
    "GradeOperationId",
    "CachedRead",
    "LocalDraftSaved",
  ]) {
    const key = name[0].toLowerCase() + name.slice(1);
    context["set" + name] = (value) => {
      context[key] = typeof value === "function" ? value(context[key]) : value;
    };
  }
  context.beginHistoryRead = () => (value) => {
    context.setHistory(value);
    return true;
  };
  const operations = factory(context);
  return {
    calls,
    context,
    scope,
    operations,
    call(kind, index = 0) {
      const value = calls.filter((item) => item.kind === kind)[index];
      assert.ok(value, `${kind} request ${index} must have started`);
      return value;
    },
    input() {
      return {
        sessionId: ids.session,
        expectedRevision: context.session.revision,
        questionId: "SYN-Q1",
        answer: context.answer,
      };
    },
  };
}
async function releaseReadback(f) {
  f.call("POST answer").resolve();
  await tick();
  assert.equal(f.context.busy, true);
  assert.equal(f.scope.queue.hasPending, true);
  f.call("session").resolve();
  await tick();
}
test("restoring a round publishes confirmed read state, deduplicates clicks and performs no mutation", async () => {
  const f = fixture();
  f.context.answer = "";
  f.context.interactedSincePracticeRequest.current = true;
  const work = f.operations.restoreHistory(ids.session);
  assert.equal(f.context.interactedSincePracticeRequest.current, false);
  assert.deepEqual(f.context.sessionRead, {
    sessionId: ids.session,
    state: "loading",
  });
  assert.equal(f.context.busy, true);
  await f.operations.restoreHistory(ids.session);
  assert.deepEqual(
    f.calls.map((call) => call.kind),
    ["session"],
  );
  f.call("session").resolve();
  await work;
  assert.deepEqual(f.context.sessionRead, {
    sessionId: ids.session,
    state: "ready",
  });
  assert.equal(f.context.busy, false);
  assert.deepEqual(
    f.calls.map((call) => call.kind),
    ["session"],
  );
});
for (const code of ["UNAVAILABLE", "NOT_FOUND"])
  test(`restoring a round ${code} exposes the actual failure and can read again without opening another round`, async () => {
    const f = fixture();
    f.context.answer = "";
    const original = f.context.session;
    const work = f.operations.restoreHistory(ids.session);
    f.call("session").reject(new LearningClientError(code));
    await work;
    assert.equal(
      f.context.sessionRead.state,
      code === "NOT_FOUND" ? "unavailable" : "failed",
    );
    assert.equal(f.context.busy, false);
    assert.equal(f.context.session, original);
    const retry = f.operations.restoreHistory(ids.session);
    f.call("session", 1).resolve();
    await retry;
    assert.equal(f.context.sessionRead.state, "ready");
    assert.deepEqual(
      f.calls.map((call) => call.kind),
      ["session", "session"],
    );
  });
test("round restore releases its bounded read after timeout and an old scope cannot publish a late success", async () => {
  const f = fixture(),
    timeout = new AbortController();
  f.context.answer = "";
  f.context.AbortSignal = {
    any: AbortSignal.any.bind(AbortSignal),
    timeout: (ms) => {
      assert.equal(ms, 15000);
      return timeout.signal;
    },
  };
  const work = f.operations.restoreHistory(ids.session);
  timeout.abort();
  await work;
  assert.equal(f.context.sessionRead.state, "failed");
  assert.equal(f.context.busy, false);
  const other = fixture();
  other.context.answer = "";
  const original = other.context.session;
  const stale = other.operations.restoreHistory(ids.session);
  other.scope.controller.abort();
  other.call("session").resolve();
  await stale;
  assert.equal(other.context.session, original);
  assert.notEqual(other.context.sessionRead.state, "ready");
  assert.deepEqual(
    other.calls.map((call) => call.kind),
    ["session"],
  );
});
test("a confirmed autosave replaces a previous read failure for the same round without another restore", async () => {
  const f = fixture();
  f.context.sessionRead = { sessionId: ids.session, state: "failed" };
  const work = f.operations.mutate("answer", { ...f.input(), draft: true });
  f.call("POST answer").resolve();
  await tick();
  f.call("session").resolve();
  await work;
  assert.equal(f.context.sessionRead.state, "ready");
  assert.equal(f.context.sessionRead.sessionId, ids.session);
  assert.equal(f.context.session.answers.at(-1).text, "original draft");
  assert.deepEqual(
    f.calls.map((call) => call.kind),
    ["POST answer", "session"],
  );
});
test("a late grade receipt navigates only while the answering page is still visible", async () => {
  for (const visible of [false, true]) {
    const f = fixture();
    const { session, visiblePractice } = f.context;
    const queue = f.scope.queue;
    const reports = [];
    f.context.viewReport = (...args) => reports.push(args);
    const gate = deferred();
    f.scope.client.mutateWithSession = async (route, input) => {
      assert.equal(route, "grade");
      await gate.promise;
      const operationId = input.operationId;
      return {
        receipt: { sessionId: session.sessionId, operationId },
        session: { ...session, job: { operationId, state: "queued" } },
      };
    };
    const pending = f.operations.mutate("grade", {
      sessionId: session.sessionId,
      expectedRevision: session.revision,
    });
    visiblePractice.current = visible;
    const operationId = queue.pendingOperationId;
    assert.ok(operationId);
    assert.equal(f.context.session, session);
    assert.equal(f.scope.queue, queue);
    assert.deepEqual(reports, []);
    gate.resolve();
    await pending;
    assert.equal(f.context.session.job.operationId, operationId);
    assert.equal(queue.hasPending, false);
    assert.deepEqual(
      reports,
      visible ? [[session.sessionId, session, operationId]] : [],
    );
    f.call("history").resolve();
  }
});

test("mutation confirms readback and unlocks before background history", async () => {
  const after = fixture();
  const updated = after.operations.mutate("answer", after.input());
  await releaseReadback(after);
  await updated;
  assert.equal(after.context.busy, false);
  assert.equal(after.context.writing, false);
  assert.equal(after.scope.queue.hasPending, false);
  assert.deepEqual(
    after.calls.map((item) => item.kind),
    ["POST answer", "session", "history"],
  );
  after.context.answer = "fresh unsaved draft after confirmation";
  after.call("history").resolve();
  await tick();
  assert.equal(after.context.answer, "fresh unsaved draft after confirmation");
});
test("practice answer readback and background history cannot discard a fresh draft", async () => {
  const f = fixture();
  f.context.presentation = "practice";
  const pending = f.operations.mutate("answer", f.input());
  await releaseReadback(f);
  await pending;
  assert.equal(f.context.busy, false);
  assert.equal(f.scope.queue.hasPending, false);
  assert.deepEqual(
    f.calls.map((item) => item.kind),
    ["POST answer", "session", "history"],
  );
  f.context.answer = "fresh practice draft";
  f.call("history").reject(new Error("synthetic read unavailable"));
  await tick();
  assert.equal(f.context.answer, "fresh practice draft");
  assert.equal(f.context.error, "");
  assert.match(f.context.historyError, /已保存并核对/);
});

test("confirmed autosave retains trusted material summary and updates counts without a history request", async () => {
  const f = fixture();
  f.context.presentation = "practice";
  f.context.history = [
    {
      sessionId: ids.session,
      summary: {
        materialVersionId: ids.material,
        materialTitle: "Verified synthetic material",
        availableFollowups: 1,
        answeredQuestions: 0,
        totalQuestions: 1,
        hasFeedback: true,
        sourceAvailable: true,
        readOnly: false,
      },
    },
  ];
  const pending = f.operations.mutate("answer", { ...f.input(), draft: true });
  await releaseReadback(f);
  await pending;
  assert.deepEqual(
    f.calls.map((item) => item.kind),
    ["POST answer", "session"],
  );
  assert.deepEqual(f.context.history[0].summary, {
    materialVersionId: ids.material,
    materialTitle: "Verified synthetic material",
    availableFollowups: undefined,
    answeredQuestions: 1,
    dontKnowQuestions: 0,
    gradedQuestions: 0,
    incorrectQuestions: 0,
    status: "awaiting_grade",
    totalQuestions: 1,
    hasFeedback: false,
    sourceAvailable: true,
    readOnly: false,
  });
  assert.equal(f.context.history[0].revision, f.context.session.revision);
});

test("late old history cannot replace newer mutation state or errors", async () => {
  const f = fixture();
  const first = f.operations.mutate("answer", f.input());
  await releaseReadback(f);
  await first;
  f.context.answer = "second draft";
  const second = f.operations.mutate("answer", f.input());
  f.call("history").reject(new Error("late old read"));
  await tick();
  assert.equal(f.context.historyError, "");
  f.call("POST answer", 1).resolve();
  await tick();
  f.call("session", 1).resolve();
  await second;
  f.call("history", 1).resolve();
  await tick();
  assert.equal(f.context.history[0].revision, f.context.session.revision);
  assert.equal(f.context.archiveReconciliations.length, 1);
  assert.equal(
    f.context.archiveReconciliations[0][0].revision,
    f.context.session.revision,
  );
});
test("background failure is informational and cannot discard an independently edited draft", async () => {
  const f = fixture();
  const pending = f.operations.mutate("answer", f.input());
  await releaseReadback(f);
  await pending;
  f.context.answer = "keep this new draft";
  f.call("history").reject(new Error("synthetic read unavailable"));
  await tick();
  assert.equal(f.context.busy, false);
  assert.equal(f.context.pending, false);
  assert.equal(f.context.answer, "keep this new draft");
  assert.equal(f.context.error, "");
  assert.match(f.context.historyError, /已保存并核对/);
});
test("scope replacement and abort suppress old auxiliary callbacks", async () => {
  const f = fixture();
  const pending = f.operations.mutate("answer", f.input());
  await releaseReadback(f);
  await pending;
  f.scope.controller.abort();
  f.context.scopeRef.current = null;
  f.context.history = [{ sessionId: "new identity only" }];
  f.call("history").reject(new Error("old account"));
  await tick();
  assert.equal(f.context.history[0].sessionId, "new identity only");
  assert.equal(f.context.historyError, "");
});
test("shared initial-reader consumer aborts on effect replacement without changing drafts", async () => {
  const f = fixture(),
    pending = deferred();
  let signal;
  f.context.materialVersionId = ids.material;
  f.context.uuid = uuid;
  f.context.initial = null;
  f.context.setInitial = (value) => {
    f.context.initial = value;
  };
  f.context.setSelected = () => {
    throw new Error("late initial selection must not replace current work");
  };
  f.context.initialQuestionReader = (_id, current) => {
    signal = current;
    return pending.promise;
  };
  const cleanup = initialFactory(f.context)();
  assert.equal(signal.aborted, false);
  cleanup();
  assert.equal(signal.aborted, true);
  pending.resolve({ questions: [] });
  await tick();
  assert.equal(f.context.initial, null);
  assert.equal(f.context.answer, "original draft");
});
test("mutation/readback failure still preserves exact pending operation and original draft", async () => {
  const f = fixture();
  const pending = f.operations.mutate("answer", f.input());
  f.call("POST answer").resolve();
  await tick();
  f.call("session").reject(new Error("readback unavailable"));
  await pending;
  assert.equal(f.context.answer, "original draft");
  assert.equal(f.context.pending, true);
  assert.equal(f.scope.queue.hasPending, true);
  assert.equal(f.context.busy, false);
  assert.deepEqual(
    f.calls.map((item) => item.kind),
    ["POST answer", "session"],
  );
});
test("guided submit preserves answer/grade readbacks and unlocks before candidate/history refresh", async () => {
  const f = fixture(followupFactory, true);
  f.operations.submit(true);
  f.call("POST answer").resolve();
  await tick();
  f.call("session").resolve();
  await tick();
  assert.equal(f.context.busy, true);
  assert.equal(f.context.draft, "synthetic followup answer");
  assert.equal(f.context.session.answers.length, 0);
  f.call("POST grade").resolve();
  await tick();
  assert.equal(f.context.busy, true);
  assert.equal(f.scope.queue.hasPending, true);
  f.call("session", 1).resolve();
  await tick();
  assert.equal(f.context.busy, false);
  assert.equal(f.scope.queue.hasPending, false);
  assert.equal(f.context.mutationVersion.current, 2);
  assert.equal(f.context.cachedRead, false);
  assert.equal(
    f.context.sessionRef.current.revision,
    f.context.session.revision,
  );
  assert.equal(
    f.context.notice,
    "",
    "the rendered session status replaces duplicate mutation notices",
  );
  assert.equal(
    f.context.session.answers.at(-1).text,
    "synthetic followup answer",
  );
  assert.equal(
    f.context.session.answers.at(-1).grade,
    null,
    "an acknowledged grade operation alone must not invent checked feedback",
  );
  assert.deepEqual(
    f.calls.map((item) => item.kind),
    ["POST answer", "session", "POST grade", "session", "followups", "history"],
  );
  f.context.draft = "new independent correction";
  f.call("history").resolve();
  await tick();
  assert.equal(
    f.context.history.length,
    1,
    "fast history need not wait for candidates",
  );
  f.call("followups").reject(new Error("candidate read unavailable"));
  await tick();
  assert.equal(f.context.error, "");
  assert.match(f.context.refreshError, /尚未读取完整/);
  assert.equal(f.context.draft, "new independent correction");
});
test("new guided operation invalidates delayed candidate/history results", async () => {
  const f = fixture(followupFactory, true);
  const old = f.operations.refresh(f.scope);
  f.operations.submit(false);
  f.call("history").resolve();
  f.call("followups").reject(new Error("old failure"));
  await old;
  assert.deepEqual(f.context.history, []);
  assert.equal(f.context.refreshError, "");
  f.call("POST answer").resolve();
  await tick();
  f.call("session").resolve();
  await tick();
  assert.equal(f.context.busy, false);
  f.scope.controller.abort();
  f.call("history", 1).resolve();
  f.call("followups", 1).resolve();
  await tick();
  assert.deepEqual(f.context.candidates, []);
});
test("remaining callbacks ignore older responses and accept optional temporary expiry", async () => {
  const replies = [],
    seen = [];
  const client = createLearningClient({
    accountId: ids.owner,
    csrfToken: "synthetic",
    signal: new AbortController().signal,
    onRemaining: (remaining) => seen.push(remaining),
    fetch: async () => {
      const reply = deferred();
      replies.push(reply);
      return reply.promise;
    },
  });
  const remaining = {
    day: "2026-10-17",
    questions: 0,
    practiceCostMicros: 0,
    dailyCostMicros: 0,
    totalCostMicros: 0,
    temporaryUnlimitedUntil: "2026-10-18T00:00:00.000Z",
  };
  const first = client.history(),
    second = client.history();
  const response = (quota) =>
    new Response(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: [],
        remaining: quota,
      }),
      { headers: { "content-type": "application/json" } },
    );
  replies[1].resolve(response(remaining));
  await second;
  replies[0].resolve(response({ ...remaining, questions: 2 }));
  await first;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].questions, 0);
  assert.equal(
    seen[0].temporaryUnlimitedUntil,
    remaining.temporaryUnlimitedUntil,
  );
  const concurrentHistory = client.history(),
    initial = client.initial(ids.material);
  replies[2].resolve(response(remaining));
  await concurrentHistory;
  assert.equal(
    seen.length,
    2,
    "a material read cannot suppress a quota-bearing read",
  );
  replies[3].resolve(
    new Response(
      JSON.stringify({
        setId: ids.set,
        materialVersionId: ids.material,
        revision: "v1",
        provenance: "existing_verified",
        questions: [
          {
            questionId: "SYN-Q1",
            prompt: "Synthetic concept?",
            sources: [{ page: 1, excerptHash: "a".repeat(64) }],
          },
        ],
      }),
      { headers: { "content-type": "application/json" } },
    ),
  );
  await initial;
  assert.equal(
    practiceRemainingSchema.safeParse({
      ...remaining,
      dailyCostMicros: 10_000_001,
    }).success,
    false,
  );
});
test("temporary quota display expires locally and retains normal numeric quotas", () => {
  let now = Date.parse("2026-10-17T23:59:00Z"),
    state = now,
    callback,
    delay,
    effectDependency;
  const context = {
    Date: { now: () => now, parse: Date.parse },
    Intl,
    Number,
    Math,
    useState: () => [
      state,
      (value) => {
        state = value;
      },
    ],
    useEffect: (fn, deps) => {
      if (deps[0] !== effectDependency) {
        effectDependency = deps[0];
        fn();
      }
    },
    setTimeout: (fn, ms) => {
      callback = fn;
      delay = ms;
      return 1;
    },
    clearTimeout: () => {},
  };
  const hook = quotaFactory(context);
  assert.match(
    hook("2026-10-18T00:00:00.000Z"),
    /批改题数临时不限，至北京时间\s*10月18日\s*08:00/,
  );
  assert.equal(delay, 60_000);
  now += delay;
  callback();
  assert.equal(hook("2026-10-18T00:00:00.000Z"), "");
  assert.equal(hook(undefined), "");
});
