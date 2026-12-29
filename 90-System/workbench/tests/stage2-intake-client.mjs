// Browser client/controller checks only; synthetic responses, no external calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { webcrypto } from "node:crypto";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-client-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/client.ts")],
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { createIntakeClient, IntakeSession, IntakeClientError, canUseIntake } =
  await import(pathToFileURL(path.join(temp, "client.mjs")));

const VERSION = "unnc-stage2-v1";
const ID = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  task: "33333333-3333-4333-8333-333333333333",
  operation: "44444444-4444-4444-8444-444444444444",
  intake: "55555555-5555-4555-8555-555555555555",
  otherIntake: "66666666-6666-4666-8666-666666666666",
  uploadReceipt: "77777777-7777-4777-8777-777777777777",
  original: "88888888-8888-4888-8888-888888888888",
  otherAccount: "99999999-9999-4999-8999-999999999999",
  material: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  otherOperation: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const courses = [
  {
    courseId: ID.course,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "Synthetic Economics",
    code: "SYNTH101",
    aliases: [{ source: "display", value: "Synthetic" }],
  },
];
const source = { page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" };

test("automatic upload binds course/exercise intent while legacy upload stays field-free", async () => {
  const forms = [];
  const client = createIntakeClient({
    accountId: ID.account,
    csrfToken: "synthetic",
    fetch: async (_url, init) => {
      forms.push(init.body);
      return Response.json(
        status({ state: "staged", receipt: null, draft: null, attempt: 0 }),
      );
    },
  });
  const file = new File(["synthetic"], "中文课件.docx", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  for (const generateExercises of [false, true]) {
    await client.upload({
      operationId: ID.operation,
      file,
      autoProcess: { courseId: ID.course, generateExercises },
    });
    const form = forms.at(-1);
    assert.equal(form.get("processingMode"), "automatic");
    assert.equal(form.get("courseId"), ID.course);
    assert.equal(form.get("generateExercises"), String(generateExercises));
  }
  await client.upload({ operationId: ID.otherOperation, file });
  for (const key of ["processingMode", "courseId", "generateExercises"])
    assert.equal(forms.at(-1).has(key), false);
  const sent = forms.length;
  await assert.rejects(
    client.upload({
      operationId: ID.operation,
      file,
      autoProcess: { courseId: "not-a-course", generateExercises: false },
    }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(forms.length, sent);
});

test("a stalled queue read stops waiting without starting any processing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let signal;
  const client = createIntakeClient({
    fetch: (_url, init) => {
      calls++;
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  const result = client.queue();
  t.mock.timers.tick(15_000);
  await assert.rejects(result, { code: "NETWORK_ERROR" });
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);

  const bodyClient = createIntakeClient({
    fetch: async () =>
      new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), {
        headers: { "Content-Type": "application/json" },
      }),
  });
  const bodyResult = bodyClient.queue();
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  await assert.rejects(bodyResult, { code: "NETWORK_ERROR" });
});

test("queue reads are bounded GETs and reject malformed or duplicate task states", async () => {
  const item = {
    intakeId: ID.intake,
    filename: "资料.pdf",
    courseId: ID.course,
    courseName: "Synthetic",
    uploadedAt: "2026-10-17T01:00:00.000Z",
    updatedAt: "2026-10-17T01:00:00.000Z",
    generateExercises: false,
    state: "archived",
    stage: null,
    errorCode: null,
    materialVersionId: ID.material,
    reviewRequired: true,
  };
  let value = {
    contractVersion: VERSION,
    items: [item],
    nextCursor: "safe/cursor+1",
  };
  const requests = [];
  const client = createIntakeClient({
    fetch: async (url, init) => {
      requests.push({ url, init });
      return Response.json(value);
    },
  });
  assert.equal(
    (await client.queue("safe/cursor+1")).items[0].reviewRequired,
    true,
  );
  assert.match(requests[0].url, /queue\?limit=20&cursor=safe%2Fcursor%2B1$/);
  assert.equal(requests[0].init.method, "GET");
  assert.equal(
    new Headers(requests[0].init.headers).get("X-Workbench-Queue-Summary"),
    "facts-v2",
  );
  assert.equal(
    new Headers(requests[0].init.headers).get("X-Workbench-Queue-Batches"),
    "1",
  );
  assert.equal(requests[0].init.body, undefined);
  const scoped = createIntakeClient({
    accountId: ID.account,
    includeUploadReceipts: true,
    fetch: async (_url, init) => {
      assert.equal(init.headers.get("X-Workbench-Queue-Receipts"), "1");
      return Response.json(value);
    },
  });
  assert.deepEqual((await scoped.queue()).items, [item]); // Older worker.
  const uploadReceipt = { accountId: ID.account, operationId: ID.operation };
  value.items = [{ ...item, uploadReceipt }];
  assert.deepEqual(
    (await scoped.queue()).items[0].uploadReceipt,
    uploadReceipt,
  );
  await assert.rejects(client.queue(), { code: "INVALID_RESPONSE" });
  uploadReceipt.accountId = ID.otherAccount;
  await assert.rejects(scoped.queue(), { code: "INVALID_RESPONSE" });
  value = {
    ...value,
    items: [
      {
        ...item,
        recognitionProgress: { kind: "text", completed: 3, total: 2 },
      },
    ],
  };
  await assert.rejects(client.queue(), { code: "INVALID_RESPONSE" });
  value = { ...value, items: [item, item] };
  await assert.rejects(client.queue(), { code: "INVALID_RESPONSE" });
  value = { ...value, items: [{ ...item, state: "pretend-complete" }] };
  await assert.rejects(client.queue(), { code: "INVALID_RESPONSE" });
  const sent = requests.length;
  await assert.rejects(client.queue("x".repeat(241)), {
    code: "INVALID_INPUT",
  });
  assert.equal(requests.length, sent);
});

function draft() {
  return {
    schemaVersion: VERSION,
    classification: {
      courseId: ID.course,
      academicYear: "2026-2027",
      term: "semester_1",
      officialWeek: 3,
      materialType: "lecture",
      title: "Synthetic source",
      confidence: "medium",
      evidence: [structuredClone(source)],
    },
    tasks: [
      {
        draftTaskId: ID.task,
        title: "Review synthetic source",
        kind: "preparation",
        deadline: { value: null, basis: "none" },
        body: "SYNTHETIC_TASK_ONLY",
        evidence: [structuredClone(source)],
      },
    ],
    warnings: [],
  };
}

function status(overrides = {}) {
  return {
    contractVersion: VERSION,
    intakeId: ID.intake,
    revision: "intake-2",
    state: "awaiting_confirmation",
    attempt: 1,
    receipt: {
      receiptId: ID.uploadReceipt,
      intakeId: ID.intake,
      accountId: ID.account,
      serverSha256: "d".repeat(64),
      byteLength: 32,
      originalId: ID.original,
      verifiedAt: "2026-10-12T09:00:00.000Z",
      materialVersionId: null,
      committedAt: null,
    },
    draft: { revision: "draft-1", value: draft() },
    failure: null,
    retentionUntil: "2026-10-19T09:00:00.000Z",
    ...overrides,
  };
}

test("manual-source generated questions are accepted only with matching completed operation", async () => {
  const saved = status({
    state: "committed",
    draft: null,
    receipt: {
      ...status().receipt,
      materialVersionId: ID.material,
      committedAt: "2026-10-12T09:01:00.000Z",
    },
    modelJob: {
      operationId: ID.operation,
      intent: "recall_questions",
      state: "complete",
      revision: "intake-2",
      attempt: 1,
    },
    generatedQuestions: {
      operationId: ID.operation,
      questions: [{ prompt: "What is the idea?", sources: [source] }],
    },
  });
  const api = createIntakeClient({
    accountId: ID.account,
    csrfToken: "synthetic",
    fetch: async () => Response.json(saved),
  });
  assert.equal(
    (await api.status(ID.intake)).generatedQuestions.questions.length,
    1,
  );
  saved.generatedQuestions.operationId = ID.otherOperation;
  await assert.rejects(api.status(ID.intake), { code: "INVALID_RESPONSE" });
});

function operation() {
  return {
    contractVersion: VERSION,
    operationId: ID.operation,
    expectedRevision: "intake-2",
    intakeId: ID.intake,
  };
}

function confirmation() {
  const value = draft();
  return {
    ...operation(),
    draftRevision: "draft-1",
    classification: value.classification,
    tasks: value.tasks,
  };
}

// Independent WebCrypto oracle: canonical keys sort recursively, array order stays.
async function hashRequest(value) {
  function sorted(item) {
    if (Array.isArray(item)) return item.map(sorted);
    if (item !== null && typeof item === "object") {
      const result = {};
      for (const key of Object.keys(item).sort())
        result[key] = sorted(item[key]);
      return result;
    }
    return item;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(sorted(value)));
  const digest = await webcrypto.subtle.digest("SHA-256", bytes);
  return Buffer.from(digest).toString("hex");
}

async function receipt(input, overrides = {}) {
  return {
    contractVersion: VERSION,
    saved: true,
    operationId: input.operationId,
    requestHash: await hashRequest(input),
    intakeId: input.intakeId,
    intakeRevision: "intake-3",
    materialVersionId: ID.material,
    uploadReceiptId: ID.uploadReceipt,
    taskIds: input.tasks.map(
      (_, index) =>
        "cccccccc-cccc-4ccc-8ccc-" + String(index + 1).padStart(12, "0"),
    ),
    savedAt: "2026-10-12T09:01:00.000Z",
    ...overrides,
  };
}

function json(value, responseStatus = 200) {
  return new Response(JSON.stringify(value), {
    status: responseStatus,
    headers: { "Content-Type": "application/json" },
  });
}

function contractError(code, responseStatus = 409) {
  return json(
    {
      contractVersion: VERSION,
      error: { code, retryable: false, requestId: "synthetic-request-1" },
    },
    responseStatus,
  );
}

function client(fetch) {
  return createIntakeClient({
    fetch,
    csrfToken: "synthetic-csrf",
    accountId: ID.account,
  });
}

function session(fetch) {
  const result = new IntakeSession(client(fetch), {
    courses,
    accountId: ID.account,
    newOperationId: () => ID.operation,
  });
  result.applyStatus(status());
  return result;
}

function rejectsCode(code) {
  return (error) => {
    assert.ok(error instanceof IntakeClientError);
    assert.equal(error.code, code);
    return true;
  };
}

test("multipart uploads use same-origin credentials, no-store and CSRF without a forced boundary", async () => {
  const calls = [];
  const api = client(async (url, init) => {
    calls.push({ url, init });
    return json(status());
  });
  const file = new File(["%PDF-1.7 synthetic fixture"], "synthetic.pdf", {
    type: "application/pdf",
  });
  assert.deepEqual(
    await api.upload({ operationId: ID.operation, file }),
    status(),
  );
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "/api/local/v2/intake/upload");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.cache, "no-store");
  assert.equal(init.redirect, "error");
  const headers = new Headers(init.headers);
  assert.equal(headers.get("X-Workbench-CSRF"), "synthetic-csrf");
  assert.equal(headers.get("Accept"), "application/json");
  assert.equal(headers.has("Content-Type"), false);
  assert.ok(init.body instanceof FormData);
  assert.deepEqual([...init.body.keys()].sort(), [
    "contractVersion",
    "file",
    "filename",
    "operationId",
  ]);
  assert.equal(init.body.get("contractVersion"), VERSION);
  assert.equal(init.body.get("operationId"), ID.operation);
  assert.equal(init.body.get("filename"), file.name);
  assert.equal(init.body.get("file").name, file.name);
  assert.equal(await init.body.get("file").text(), await file.text());
});

test("facts status with saved page images still lets cancel and continue reads parse", async () => {
  const payload = status({
    state: "failed",
    receipt: null,
    draft: null,
    failure: { code: "UNAVAILABLE", retryable: true },
    failureDiagnostic: "parser_engine",
    parseProgress: { parsedPages: 104, totalPages: 104, ready: true },
    visualProgress: { preparedPages: 18, totalPages: 104 },
    modelJob: {
      operationId: ID.operation,
      state: "unknown",
      revision: "intake-2",
      attempt: 1,
    },
  });
  const collecting = status({
    state: "parsing",
    receipt: null,
    draft: null,
    parseProgress: { parsedPages: 108, totalPages: 108, ready: false },
    visualProgress: { preparedPages: 99, totalPages: 108 },
  });
  let body = payload;
  const client = createIntakeClient({
    accountId: ID.account,
    csrfToken: "synthetic-csrf",
    fetch: async (url, init) => {
      if (String(url).includes("/status?")) return Response.json(body);
      assert.equal(init.method, "POST");
      return Response.json({ ...body, state: "cancelled", draft: null });
    },
  });
  assert.equal(
    (await client.status(ID.intake)).visualProgress?.preparedPages,
    18,
  );
  await client.cancel(operation());
  body = collecting;
  assert.equal(
    (await client.status(ID.intake)).visualProgress?.preparedPages,
    99,
  );
  await client.cancel(operation());
});

test("status and JSON mutations use the fixed routes and private fetch options", async () => {
  const calls = [];
  const api = client(async (url, init) => {
    calls.push({ url, init });
    return json(status());
  });
  await api.status(ID.intake);
  await api.draft(operation());
  await api.cancel(operation());
  await api.resume(operation());
  assert.equal(
    calls[0].url,
    `/api/local/v2/intake/status?intakeId=${ID.intake}`,
  );
  for (const [index, route] of ["draft", "cancel", "resume"].entries()) {
    assert.equal(calls[index + 1].url, `/api/local/v2/intake/${route}`);
    assert.deepEqual(JSON.parse(calls[index + 1].init.body), operation());
  }
  for (const { init } of calls) {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(new Headers(init.headers).get("Accept"), "application/json");
  }
  for (const { init } of calls.slice(1)) {
    assert.equal(init.method, "POST");
    assert.equal(
      new Headers(init.headers).get("Content-Type"),
      "application/json",
    );
    assert.equal(
      new Headers(init.headers).get("X-Workbench-CSRF"),
      "synthetic-csrf",
    );
  }
});

test("malformed outgoing operations fail before a network request", async () => {
  let calls = 0;
  const api = client(async () => {
    calls += 1;
    return json(status());
  });
  await assert.rejects(api.status("not-a-uuid"), rejectsCode("INVALID_INPUT"));
  await assert.rejects(
    api.draft({ ...operation(), ownerId: ID.otherAccount }),
    rejectsCode("INVALID_INPUT"),
  );
  await assert.rejects(
    api.confirm(
      { ...confirmation(), requestHash: "e".repeat(64) },
      ID.uploadReceipt,
    ),
    rejectsCode("INVALID_INPUT"),
  );
  assert.equal(calls, 0);
});

test("the UI capability helper rejects preview, legacy and forged account ownership", () => {
  const principal = {
    kind: "account",
    accountId: ID.account,
    dataOwner: ID.account,
    username: "Synthetic_1",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: "synthetic-grants-1",
  };
  assert.equal(canUseIntake(principal, "own:uploads:write"), true);
  assert.equal(canUseIntake(principal, "own:intake:confirm"), true);
  for (const candidate of [
    null,
    { ...principal, kind: "preview" },
    { ...principal, kind: "legacy_admin" },
    { ...principal, dataOwner: ID.otherAccount },
    { ...principal, accountId: "admin" },
    { ...principal, capabilities: [] },
  ]) {
    assert.equal(canUseIntake(candidate, "own:uploads:write"), false);
    assert.equal(canUseIntake(candidate, "own:intake:confirm"), false);
  }
});

test("upload limits and invalid file names fail before transport", async () => {
  let calls = 0;
  const api = client(async () => {
    calls += 1;
    return json(status());
  });
  const files = [
    new File([], "empty.pdf", { type: "application/pdf" }),
    new File(["synthetic"], "executable.exe", { type: "application/pdf" }),
    new File(["synthetic"], "../file.pdf", { type: "application/pdf" }),
    new File(["synthetic"], "x".repeat(201) + ".pdf", {
      type: "application/pdf",
    }),
    new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.pdf", {
      type: "application/pdf",
    }),
  ];
  for (const file of files) {
    await assert.rejects(
      api.upload({ operationId: ID.operation, file }),
      rejectsCode("INVALID_INPUT"),
    );
  }
  assert.equal(calls, 0);
});

test("unbounded, non-JSON and malformed responses expose only a stable error code", async () => {
  for (const response of [
    new Response(JSON.stringify(status()), {
      headers: { "Content-Type": "text/html" },
    }),
    new Response(JSON.stringify(status()), {
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(512 * 1024 + 1),
      },
    }),
    new Response(JSON.stringify(status()) + " ".repeat(512 * 1024), {
      headers: { "Content-Type": "application/json" },
    }),
    new Response("PRIVATE_SYNTHETIC_SOURCE invalid JSON", {
      headers: { "Content-Type": "application/json" },
    }),
    new Response(new Uint8Array([0xc3, 0x28]), {
      headers: { "Content-Type": "application/json" },
    }),
  ]) {
    await assert.rejects(
      client(async () => response).status(ID.intake),
      (error) => {
        rejectsCode("INVALID_RESPONSE")(error);
        assert.equal(error.message, "INVALID_RESPONSE");
        assert.equal(
          JSON.stringify(error).includes("PRIVATE_SYNTHETIC_SOURCE"),
          false,
        );
        return true;
      },
    );
  }
});

test("status cannot substitute another intake, nested receipt or account", async () => {
  const cases = [
    { ...status(), intakeId: ID.otherIntake },
    { ...status(), receipt: { ...status().receipt, intakeId: ID.otherIntake } },
    {
      ...status(),
      receipt: { ...status().receipt, accountId: ID.otherAccount },
    },
    { ...status(), privateStorageKey: "private/untrusted.pdf" },
  ];
  for (const value of cases) {
    await assert.rejects(
      client(async () => json(value)).status(ID.intake),
      rejectsCode("INVALID_RESPONSE"),
    );
  }
  const controller = session(async () => json(status()));
  const wrongOwner = status();
  wrongOwner.receipt.accountId = ID.otherAccount;
  assert.throws(
    () => controller.applyStatus(wrongOwner),
    rejectsCode("INVALID_RESPONSE"),
  );
  assert.equal(controller.current.receipt.accountId, ID.account);
});

test("malformed AI drafts and duplicate task IDs never enter the controller", async () => {
  const changes = [
    (value) => {
      value.ownerId = ID.otherAccount;
    },
    (value) => {
      value.classification.term = "Autumn";
    },
    (value) => {
      value.tasks[0].body = "x".repeat(4001);
    },
    (value) => {
      value.tasks.push(structuredClone(value.tasks[0]));
    },
  ];
  for (const change of changes) {
    const value = draft();
    change(value);
    const invalid = status({ draft: { revision: "draft-1", value } });
    await assert.rejects(
      client(async () => json(invalid)).status(ID.intake),
      rejectsCode("INVALID_RESPONSE"),
    );
    const controller = new IntakeSession(
      client(async () => json(invalid)),
      {
        courses,
      },
    );
    assert.throws(
      () => controller.applyStatus(invalid),
      rejectsCode("INVALID_RESPONSE"),
    );
    assert.equal(controller.current, null);
    assert.equal(controller.editedDraft, null);
  }
});

test("validated status initializes a private edit copy and refresh preserves edits", () => {
  const controller = session(async () => json(status()));
  const edit = draft();
  edit.classification.title = "User edited title";
  edit.tasks[0].body = "User edited body";
  controller.setEditedDraft(edit);
  edit.classification.title = "Mutation outside the controller";
  const refreshed = status({ revision: "intake-4" });
  refreshed.draft.value.classification.title = "Refreshed server suggestion";
  controller.applyStatus(refreshed);
  assert.equal(controller.current.revision, "intake-4");
  assert.equal(
    controller.editedDraft.classification.title,
    "User edited title",
  );
  assert.equal(controller.editedDraft.tasks[0].body, "User edited body");
  assert.equal(
    controller.current.draft.value.classification.title,
    "Refreshed server suggestion",
  );
});

test("the editor rejects invented evidence, unknown courses and duplicate task IDs", () => {
  const changes = [
    (value) => {
      value.classification.evidence[0].excerpt = "INVENTED_SOURCE";
    },
    (value) => {
      value.tasks[0].evidence[0].page = 2;
    },
    (value) => {
      value.classification.courseId = ID.otherIntake;
    },
    (value) => {
      value.classification.academicYear = "2026-2029";
    },
    (value) => {
      value.classification.academicYear = "2025-2026";
    },
    (value) => {
      value.classification.term = "semester_2";
    },
    (value) => {
      value.tasks.push(structuredClone(value.tasks[0]));
    },
    (value) => {
      value.role = "administrator";
    },
    (value) => {
      value.tasks[0].body = "x".repeat(4001);
    },
  ];
  for (const change of changes) {
    const controller = session(async () => json(status()));
    const before = structuredClone(controller.editedDraft);
    const value = draft();
    change(value);
    assert.throws(
      () => controller.setEditedDraft(value),
      rejectsCode("INVALID_INPUT"),
    );
    assert.deepEqual(controller.editedDraft, before);
  }
});

test("matching confirmation receipt is accepted only after operation/body hashing", async () => {
  let sent;
  const controller = session(async (url, init) => {
    assert.equal(url, "/api/local/v2/intake/confirm");
    assert.equal(
      new Headers(init.headers).get("X-Workbench-Material-Format"),
      "personal-v1",
    );
    sent = JSON.parse(init.body);
    return json(await receipt(sent));
  });
  controller.selectTask(ID.task, false);
  controller.selectTask(ID.task, true);
  const result = await controller.confirm();
  assert.deepEqual(sent, confirmation());
  assert.equal(result.requestHash, await hashRequest(sent));
  assert.equal(controller.receipt.saved, true);
  assert.equal(controller.pendingConfirmation, null);
  assert.equal(controller.error, null);
});

test("canonical receipt hashing sorts nested keys and preserves UTF-8 and array order", async () => {
  const input = confirmation();
  input.classification.title = "合成课件 — café";
  input.tasks[0].body = "用户确认的合成正文 α";
  const second = structuredClone(input.tasks[0]);
  second.draftTaskId = ID.otherOperation;
  second.title = "Second synthetic task";
  input.tasks.push(second);
  const reorder = (value) =>
    Array.isArray(value)
      ? value.map(reorder)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, entry]) => [key, reorder(entry)]),
          )
        : value;
  const expected = await receipt(input);
  assert.deepEqual(
    await client(async () => json(expected)).confirm(
      reorder(input),
      ID.uploadReceipt,
    ),
    expected,
  );
  const changedOrder = { ...input, tasks: [...input.tasks].reverse() };
  assert.notEqual(await hashRequest(changedOrder), expected.requestHash);
  await assert.rejects(
    client(async () => json(expected)).confirm(changedOrder, ID.uploadReceipt),
    rejectsCode("INVALID_RESPONSE"),
  );
});

test("receipt mismatches are rejected, including valid JSON with a false success shape", async () => {
  const input = confirmation();
  for (const overrides of [
    { operationId: ID.otherOperation },
    { requestHash: "0".repeat(64) },
    { intakeId: ID.otherIntake },
    { uploadReceiptId: ID.original },
    { saved: false },
    { taskIds: [] },
    { taskIds: [ID.task, ID.task] },
    { privateStorageKey: "private/source.pdf" },
  ]) {
    const invalid = await receipt(input, overrides);
    await assert.rejects(
      client(async () => json(invalid)).confirm(input, ID.uploadReceipt),
      rejectsCode("INVALID_RESPONSE"),
    );
  }
});

test("retired contributor metadata is rejected by the strict current confirmation client", async () => {
  const input = confirmation();
  const old = await receipt(input, {
    contributor: { accountId: ID.otherAccount, displayName: "Historical only" },
  });
  await assert.rejects(
    client(async () => json(old)).confirm(input, ID.uploadReceipt),
    rejectsCode("INVALID_RESPONSE"),
  );
});

test("a queued 202 acknowledgement never counts as a saved confirmation", async () => {
  const input = confirmation();
  await assert.rejects(
    client(async () => json(await receipt(input), 202)).confirm(
      input,
      ID.uploadReceipt,
    ),
    rejectsCode("INVALID_RESPONSE"),
  );
});

test("queued, running and uncertain jobs cannot confirm retained edits or create a POST", async () => {
  for (const state of ["queued", "running", "unknown"]) {
    let posts = 0;
    const controller = session(async () => {
      posts++;
      assert.fail("An unsettled model job must not submit a confirmation");
    });
    controller.applyStatus(
      status({
        modelJob: {
          operationId: ID.otherOperation,
          state,
          revision: "intake-2",
          attempt: 1,
        },
      }),
    );
    assert.ok(controller.editedDraft);
    await assert.rejects(controller.confirm(), rejectsCode("INVALID_INPUT"));
    assert.equal(controller.pendingConfirmation, null);
    assert.equal(posts, 0);
  }
});
test("an uncertain job cannot prevent replaying an already pending confirmation receipt", async () => {
  const bodies = [];
  const controller = session(async (_url, init) => {
    bodies.push(init.body);
    if (bodies.length === 1) throw new TypeError("Synthetic lost response");
    return json(await receipt(JSON.parse(init.body)));
  });
  await assert.rejects(controller.confirm(), rejectsCode("NETWORK_ERROR"));
  controller.applyStatus(
    status({
      modelJob: {
        operationId: ID.otherOperation,
        state: "unknown",
        revision: "intake-2",
        attempt: 1,
      },
    }),
  );
  await controller.confirm();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], bodies[0]);
  assert.equal(controller.pendingConfirmation, null);
  assert.ok(controller.receipt);
});
test("lost confirmation response retries the identical operation and body while edits stay locked", async () => {
  const bodies = [];
  const controller = session(async (_url, init) => {
    bodies.push(init.body);
    if (bodies.length === 1)
      throw new TypeError("Synthetic network lost response");
    return json(await receipt(JSON.parse(init.body)));
  });
  const edit = draft();
  edit.classification.title = "Edited before confirmation";
  controller.setEditedDraft(edit);
  await assert.rejects(controller.confirm(), rejectsCode("NETWORK_ERROR"));
  const pending = structuredClone(controller.pendingConfirmation);
  assert.equal(controller.receipt, null);
  assert.equal(controller.error.code, "NETWORK_ERROR");
  assert.equal(pending.operationId, ID.operation);
  assert.throws(() => controller.setEditedDraft(draft()));
  assert.throws(() => controller.selectTask(ID.task, false));
  assert.throws(() => controller.discardPendingConfirmation());
  await controller.confirm();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1], bodies[0]);
  assert.deepEqual(JSON.parse(bodies[1]), pending);
  assert.equal(controller.receipt.requestHash, await hashRequest(pending));
});

test("an invalid confirmation response keeps its request for an identical retry", async () => {
  const bodies = [];
  const controller = session(async (_url, init) => {
    bodies.push(init.body);
    const parsed = JSON.parse(init.body);
    return json(
      await receipt(
        parsed,
        bodies.length === 1 ? { requestHash: "0".repeat(64) } : {},
      ),
    );
  });
  await assert.rejects(controller.confirm(), rejectsCode("INVALID_RESPONSE"));
  assert.equal(controller.receipt, null);
  assert.ok(controller.pendingConfirmation);
  assert.throws(() => controller.discardPendingConfirmation());
  await controller.confirm();
  assert.equal(bodies[0], bodies[1]);
  assert.equal(controller.pendingConfirmation, null);
});

test("409 retains edited content and requires an explicit discard before a new revision", async () => {
  const controller = session(async () => contractError("REVISION_CONFLICT"));
  const edit = draft();
  edit.tasks[0].body = "Keep my unsaved edit";
  controller.setEditedDraft(edit);
  await assert.rejects(controller.confirm(), rejectsCode("REVISION_CONFLICT"));
  assert.deepEqual(controller.editedDraft, edit);
  assert.ok(controller.pendingConfirmation);
  assert.equal(controller.receipt, null);
  controller.discardPendingConfirmation();
  assert.equal(controller.pendingConfirmation, null);
  assert.deepEqual(controller.editedDraft, edit);
});

test("409 refresh and explicit discard creates a new operation while preserving the edit", async () => {
  const sent = [];
  const ids = [ID.operation, ID.otherOperation];
  const controller = new IntakeSession(
    client(async (_url, init) => {
      const input = JSON.parse(init.body);
      sent.push(input);
      return sent.length === 1
        ? contractError("REVISION_CONFLICT")
        : json(await receipt(input));
    }),
    { courses, accountId: ID.account, newOperationId: () => ids.shift() },
  );
  controller.applyStatus(status());
  const edit = draft();
  edit.classification.title = "Keep this edited title across conflict";
  controller.setEditedDraft(edit);
  await assert.rejects(controller.confirm(), rejectsCode("REVISION_CONFLICT"));
  assert.equal(controller.hasConflict, true);
  controller.applyStatus(
    status({
      revision: "intake-4",
      draft: { revision: "draft-2", value: draft() },
    }),
  );
  controller.discardPendingConfirmation();
  assert.equal(controller.hasConflict, false);
  await controller.confirm();
  assert.equal(sent[0].operationId, ID.operation);
  assert.equal(sent[1].operationId, ID.otherOperation);
  assert.equal(sent[1].expectedRevision, "intake-4");
  assert.equal(sent[1].draftRevision, "draft-2");
  assert.equal(sent[1].classification.title, edit.classification.title);
});

test("committed status is not a confirmation receipt and cannot unlock an uncertain request", async () => {
  const bodies = [];
  const controller = session(async (_url, init) => {
    bodies.push(init.body);
    if (bodies.length === 1) throw new TypeError("Synthetic lost response");
    return json(await receipt(JSON.parse(init.body)));
  });
  await assert.rejects(controller.confirm(), rejectsCode("NETWORK_ERROR"));
  const pending = structuredClone(controller.pendingConfirmation);
  const committed = status({ state: "committed", revision: "intake-3" });
  committed.receipt.materialVersionId = ID.material;
  committed.receipt.committedAt = "2026-10-12T09:01:00.000Z";
  controller.applyStatus(committed);
  assert.equal(controller.current.state, "committed");
  assert.equal(controller.receipt, null);
  assert.deepEqual(controller.pendingConfirmation, pending);
  assert.throws(() => controller.discardPendingConfirmation());
  await controller.confirm();
  assert.equal(bodies[0], bodies[1]);
  assert.equal(controller.receipt.operationId, pending.operationId);
});

test("MODEL_DISABLED permits manual classification with zero tasks and no invented evidence", async () => {
  const controller = new IntakeSession(
    client(async (_url, init) => json(await receipt(JSON.parse(init.body)))),
    {
      courses,
      newOperationId: () => ID.operation,
    },
  );
  controller.applyStatus(
    status({
      draft: null,
      failure: { code: "MODEL_DISABLED", retryable: false },
    }),
  );
  assert.equal(controller.current.draft, null);
  assert.deepEqual(controller.editedDraft.tasks, []);
  assert.deepEqual(controller.editedDraft.classification.evidence, []);
  const manual = draft();
  manual.classification.evidence = [];
  manual.tasks = [];
  controller.setEditedDraft(manual);
  const result = await controller.confirm();
  assert.equal(result.saved, true);
  assert.deepEqual(result.taskIds, []);
  const forged = structuredClone(manual);
  forged.classification.evidence = [source];
  const other = new IntakeSession(
    client(async () => json(status())),
    { courses },
  );
  other.applyStatus(
    status({
      draft: null,
      failure: { code: "MODEL_DISABLED", retryable: false },
    }),
  );
  assert.throws(
    () => other.setEditedDraft(forged),
    rejectsCode("INVALID_INPUT"),
  );
});

test("user selection can confirm zero AI tasks without persisting deselected work", async () => {
  let sent;
  const controller = session(async (_url, init) => {
    sent = JSON.parse(init.body);
    return json(await receipt(sent));
  });
  assert.equal(controller.isSelected(ID.task), false);
  await controller.confirm();
  assert.deepEqual(sent.tasks, []);
  assert.deepEqual(controller.receipt.taskIds, []);
});

test("an unresolved selected deadline is preserved as null in the submitted task", async () => {
  let calls = 0;
  const value = status();
  value.draft.value.tasks[0].deadline = {
    value: null,
    basis: "needs_confirmation",
  };
  const controller = new IntakeSession(
    client(async (_url, init) => {
      calls += 1;
      const sent = JSON.parse(init.body);
      assert.deepEqual(sent.tasks[0].deadline, {
        value: null,
        basis: "needs_confirmation",
      });
      return json(await receipt(sent));
    }),
    { courses },
  );
  controller.applyStatus(value);
  controller.selectTask(ID.task, true);
  const saved = await controller.confirm();
  assert.equal(saved.taskIds.length, 1);
  assert.equal(controller.pendingConfirmation, null);
  assert.equal(calls, 1);
});

test(
  "a second confirm cannot overlap the first call or duplicate the request",
  { timeout: 3000 },
  async () => {
    let release;
    let started;
    const requestStarted = new Promise((resolve) => {
      started = resolve;
    });
    let calls = 0;
    const controller = session(async (_url, init) => {
      calls += 1;
      await new Promise((resolve) => {
        release = resolve;
        started();
      });
      return json(await receipt(JSON.parse(init.body)));
    });
    const first = controller.confirm();
    // Hashing is asynchronous; wait until the synthetic request is held open.
    await Promise.race([requestStarted, first]);
    await assert.rejects(controller.confirm(), rejectsCode("UNAVAILABLE"));
    assert.equal(calls, 1);
    release();
    await first;
    await controller.confirm();
    assert.equal(calls, 1);
  },
);

test("load accepts a validated status and refuses an intake mismatch without replacing edits", async () => {
  let response = status();
  const controller = new IntakeSession(
    client(async () => json(response)),
    { courses },
  );
  await controller.load(ID.intake);
  assert.equal(controller.current.intakeId, ID.intake);
  const edit = draft();
  edit.classification.title = "Preserve this edit";
  controller.setEditedDraft(edit);
  response = status({ intakeId: ID.otherIntake });
  await assert.rejects(
    controller.load(ID.intake),
    rejectsCode("INVALID_RESPONSE"),
  );
  assert.equal(controller.current.intakeId, ID.intake);
  assert.deepEqual(controller.editedDraft, edit);
});

test("a late status poll cannot overwrite a newer cancellation revision", async () => {
  let release;
  const controller = session(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const edit = draft();
  edit.classification.title = "Keep edit across a late poll";
  controller.setEditedDraft(edit);
  const poll = controller.load(ID.intake);
  assert.equal(typeof release, "function");
  controller.applyStatus(
    status({ state: "cancelled", revision: "intake-3", attempt: 2 }),
  );
  release(json(status()));
  const result = await poll;
  assert.equal(result.state, "cancelled");
  assert.equal(result.revision, "intake-3");
  assert.equal(controller.current.state, "cancelled");
  assert.equal(controller.current.revision, "intake-3");
  assert.deepEqual(controller.retainedEdits, edit);
  assert.equal(controller.editedDraft, null);
});

test("late course and client inputs can confirm an existing private draft", async () => {
  let staleCalls = 0;
  let currentCalls = 0;
  const controller = new IntakeSession(
    client(async () => {
      staleCalls += 1;
      return contractError("UNAVAILABLE", 503);
    }),
    { courses: [], accountId: ID.account, newOperationId: () => ID.operation },
  );
  controller.applyStatus(status());
  await assert.rejects(controller.confirm(), rejectsCode("INVALID_INPUT"));
  assert.equal(controller.pendingConfirmation, null);
  controller.updateInputs(
    client(async (_url, init) => {
      currentCalls += 1;
      return json(await receipt(JSON.parse(init.body)));
    }),
    courses,
  );
  const result = await controller.confirm();
  assert.equal(result.saved, true);
  assert.equal(staleCalls, 0);
  assert.equal(currentCalls, 1);
  assert.equal(
    controller.editedDraft.classification.title,
    draft().classification.title,
  );
});

test("stored draft reads are clean while edits, task choices and retained changed drafts remain protected", () => {
  const controller = session(async () => {
    throw Error("No network expected");
  });
  assert.equal(controller.hasUnsavedEdits, false);
  controller.applyStatus(status());
  assert.equal(controller.hasUnsavedEdits, false);
  controller.selectTask(ID.task, true);
  assert.equal(controller.hasUnsavedEdits, true);
  controller.selectTask(ID.task, false);
  assert.equal(controller.hasUnsavedEdits, false);
  const original = structuredClone(controller.editedDraft);
  const changed = structuredClone(original);
  changed.classification.title = "User changed title";
  controller.setEditedDraft(changed);
  assert.equal(controller.hasUnsavedEdits, true);
  controller.setEditedDraft(original);
  assert.equal(controller.hasUnsavedEdits, false);
  controller.setEditedDraft(changed);
  controller.applyStatus(
    status({ state: "failed", revision: "failed-2", draft: null }),
  );
  assert.equal(controller.hasUnsavedEdits, true);
});

test("P2 cancel/resume/new draft rebuilds task IDs, evidence baseline, selections and revision while retaining old edits separately", async () => {
  const sent = [];
  const controller = session(async (_url, init) => {
    const input = JSON.parse(init.body);
    sent.push(input);
    return json(await receipt(input));
  });
  const old = structuredClone(controller.editedDraft);
  old.tasks[0].title = "Retain the prior user edit";
  controller.setEditedDraft(old);
  controller.applyStatus(
    status({
      state: "cancelled",
      revision: "cancel-2",
      attempt: 2,
      draft: null,
    }),
  );
  assert.equal(controller.editedDraft, null);
  assert.deepEqual(controller.retainedEdits, old);
  controller.applyStatus(
    status({
      state: "validating",
      revision: "resume-3",
      attempt: 3,
      draft: null,
      receipt: null,
    }),
  );
  const next = draft();
  next.tasks[0].draftTaskId = ID.otherOperation;
  next.tasks[0].evidence = [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }];
  controller.applyStatus(
    status({
      revision: "parsed-4",
      attempt: 4,
      draft: { revision: "new-draft-4", value: next },
    }),
  );
  assert.deepEqual(controller.editedDraft, next);
  assert.equal(controller.isSelected(ID.task), false);
  assert.equal(controller.isSelected(ID.otherOperation), false);
  controller.selectTask(ID.otherOperation, true);
  const edited = structuredClone(next);
  edited.tasks[0].title = "Freshly reviewed task";
  controller.setEditedDraft(edited);
  await controller.confirm();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].draftRevision, "new-draft-4");
  assert.equal(sent[0].expectedRevision, "parsed-4");
  assert.equal(sent[0].tasks[0].draftTaskId, ID.otherOperation);
  assert.deepEqual(controller.retainedEdits, old);
});

test("P2 conflict refresh with new task identities cannot carry the previous task selection into confirmation", async () => {
  let calls = 0;
  const sent = [];
  const controller = session(async (_url, init) => {
    const input = JSON.parse(init.body);
    sent.push(input);
    return ++calls === 1
      ? contractError("REVISION_CONFLICT")
      : json(await receipt(input));
  });
  const old = structuredClone(controller.editedDraft);
  old.tasks[0].title = "Old edited task";
  controller.setEditedDraft(old);
  await assert.rejects(controller.confirm(), rejectsCode("REVISION_CONFLICT"));
  const next = draft();
  next.tasks[0].draftTaskId = ID.otherOperation;
  controller.applyStatus(
    status({
      revision: "new-intake",
      attempt: 3,
      draft: { revision: "new-source", value: next },
    }),
  );
  controller.discardPendingConfirmation();
  assert.deepEqual(controller.retainedEdits, old);
  assert.deepEqual(controller.editedDraft, next);
  assert.equal(controller.isSelected(ID.task), false);
  controller.selectTask(ID.otherOperation, true);
  await controller.confirm();
  assert.equal(sent[1].tasks[0].draftTaskId, ID.otherOperation);
  assert.equal(sent[1].draftRevision, "new-source");
});

test("an unfinished deselected deadline does not block zero-task confirmation", async () => {
  let posted;
  const controller = session(async (_url, init) => {
    posted = JSON.parse(init.body);
    return json(await receipt(posted));
  });
  const edit = draft();
  controller.selectTask(ID.task, true);
  edit.tasks[0].deadline = { basis: "proposed", value: "2026-10" };
  controller.setEditedDraft(edit);
  await assert.rejects(controller.confirm(), rejectsCode("INVALID_INPUT"));
  assert.equal(controller.pendingConfirmation, null);
  controller.selectTask(ID.task, false);
  const result = await controller.confirm();
  assert.equal(result.saved, true);
  assert.deepEqual(posted.tasks, []);
  assert.deepEqual(result.taskIds, []);
  assert.equal(controller.editedDraft.tasks[0].deadline.value, "2026-10");
});

test("a first definite expiry rejection clears only the rejected confirmation", async () => {
  const controller = session(async () => contractError("RECLAIMED"));
  const edit = draft();
  edit.classification.title = "Saved in this editor";
  controller.setEditedDraft(edit);
  await assert.rejects(controller.confirm(), rejectsCode("RECLAIMED"));
  assert.equal(controller.pendingConfirmation, null);
  assert.equal(controller.current.retentionExpired, true);
  assert.deepEqual(controller.editedDraft, edit);
  controller.applyStatus(status());
  assert.equal(
    controller.current.retentionExpired,
    true,
    "old-format status cannot erase a definite rejection",
  );
  controller.applyStatus(status({ retentionExpired: false }));
  assert.equal(
    controller.current.retentionExpired,
    false,
    "new server facts supersede the retained observation",
  );
});

test("expiry rejection on recovery retains the original possibly committed operation", async () => {
  const bodies = [];
  const controller = session(async (_url, init) => {
    bodies.push(init.body);
    if (bodies.length === 1) throw new TypeError("Synthetic lost response");
    if (bodies.length === 2) return contractError("RECLAIMED");
    return json(await receipt(JSON.parse(init.body)));
  });
  await assert.rejects(controller.confirm(), rejectsCode("NETWORK_ERROR"));
  const original = structuredClone(controller.pendingConfirmation);
  await assert.rejects(controller.confirm(), rejectsCode("RECLAIMED"));
  assert.deepEqual(controller.pendingConfirmation, original);
  await controller.confirm();
  assert.equal(bodies.length, 3);
  assert.ok(bodies.every((body) => body === bodies[0]));
  assert.ok(controller.receipt);
});
