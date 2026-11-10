// Targeted frontend-owner contract tests. Upload HTTP replies are synthetic;
// no browser credentials, remote endpoint, or model request is used.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-background-upload-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const source = path.join(app, "hooks/use-background-intake-uploads.tsx");
await build({
  stdin: {
    contents:
      (process.env.BASELINE === "1"
        ? execFileSync(
            "git",
            [
              "show",
              "85a1b28:90-System/workbench/hooks/use-background-intake-uploads.tsx",
            ],
            { cwd: app, encoding: "utf8" },
          )
        : fs.readFileSync(source, "utf8")) +
      "\nexport { BackgroundIntakeStore, IntakeClientError };",
    resolveDir: path.dirname(source),
    sourcefile: source,
    loader: "tsx",
  },
  outfile: path.join(temp, "owner.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "no-pdf-rendering-in-docx-owner-tests",
      setup(builder) {
        builder.onResolve({ filter: /pdf-upload$/ }, () => ({
          path: "pdf-upload",
          namespace: "synthetic-docx",
        }));
        builder.onLoad({ filter: /.*/, namespace: "synthetic-docx" }, () => ({
          contents:
            "export async function preparePdfUploadOrOriginal(_file,originalOnly=false){if(globalThis.pdfGate)await globalThis.pdfGate;if(globalThis.pdfFailure)throw globalThis.pdfFailure;return {images:[],originalOnly}} export async function preparePdfUploadBatch(){return []}",
          loader: "js",
        }));
      },
    },
  ],
});
const { BackgroundIntakeStore, IntakeClientError } = await import(
  pathToFileURL(path.join(temp, "owner.mjs"))
);
const owner = "11111111-1111-4111-8111-111111111111",
  course = "22222222-2222-4222-8222-222222222222";
const intakeA = "33333333-3333-4333-8333-333333333333";
const status = (intakeId) => ({
  contractVersion: "unnc-stage2-v1",
  intakeId,
  revision: "revision-1",
  state: "staged",
  attempt: 0,
  receipt: null,
  draft: null,
  failure: null,
  retentionUntil: "2099-01-01T00:00:00Z",
});
const response = (id) => Response.json(status(id), { status: 202 });
const file = (name) =>
  new File(["SYNTHETIC_PRIVATE_BYTES_NOT_PERSISTED"], name, {
    lastModified: 7,
  });
const until = async (condition) => {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("Synthetic owner state did not settle");
};
function environment(t) {
  const original = {
    window: globalThis.window,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
    pdfGate: globalThis.pdfGate,
    pdfFailure: globalThis.pdfFailure,
  };
  const storage = new Map();
  globalThis.window = new EventTarget();
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return storage;
}

const rejection = (status) =>
  Response.json(
    {
      contractVersion: "unnc-stage2-v1",
      error: {
        code:
          status === 403
            ? "FORBIDDEN"
            : status === 429
              ? "USAGE_LIMIT"
              : "INVALID_INPUT",
        retryable: false,
        requestId: "synthetic-rejection",
      },
    },
    {
      status,
      headers:
        status === 429
          ? {
              "X-Workbench-Upload-Reason": "ACTIVE_INTAKES",
              "X-Workbench-Upload-Stage": "preflight",
            }
          : {},
    },
  );
for (const code of [403, 429, 415])
  test(`an unknown upload remains unknown after retry rejection ${code}`, async (t) => {
    environment(t);
    let calls = 0;
    const operations = [];
    globalThis.fetch = async (_url, init) => {
      operations.push(init.body.get("operationId"));
      if (++calls === 1)
        throw Error("synthetic accepted upload with lost response");
      return rejection(code);
    };
    const store = new BackgroundIntakeStore(owner, "synthetic", () => {});
    store.activate();
    t.after(() => store.deactivate());
    const id = store.start({
      file: file("unknown.docx"),
      courseId: course,
      generateExercises: false,
    });
    await until(() => store.get(id).phase === "unknown");
    store.retry(id);
    await until(
      () => !["preparing", "uploading"].includes(store.get(id).phase),
    );
    assert.equal(store.get(id).phase, "unknown");
    assert.equal(store.get(id).outcomeUnconfirmed, true);
    assert.match(store.get(id).message, /未确认/);
    assert.equal(calls, 2);
    assert.equal(operations[0], operations[1]);
  });
test("unknown outcome survives refresh, a denied original-file retry, and another refresh", async (t) => {
  environment(t);
  let calls = 0;
  const operations = [];
  globalThis.fetch = async (_url, init) => {
    operations.push(init.body.get("operationId"));
    if (++calls === 1) throw Error("lost response");
    return rejection(403);
  };
  const original = file("refresh.docx"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "unknown");
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  assert.equal(calls, 1, "reload must not resend");
  restored.retry(id, original);
  await until(
    () => !["preparing", "uploading"].includes(restored.get(id).phase),
  );
  assert.equal(restored.get(id).phase, "unknown");
  assert.equal(restored.get(id).outcomeUnconfirmed, true);
  assert.equal(operations[0], operations[1]);
  restored.deactivate();
  const second = new BackgroundIntakeStore(owner, "synthetic", () => {});
  second.activate();
  assert.equal(second.get(id).outcomeUnconfirmed, true);
  assert.match(second.get(id).message, /未确认/);
  assert.equal(calls, 2);
  second.deactivate();
});
test("a dispatched upload persists uncertainty before any response, and its late reply cannot settle the new scope", async (t) => {
  environment(t);
  let release,
    calls = 0;
  globalThis.fetch = () => {
    calls++;
    return new Promise((resolve) => (release = resolve));
  };
  const original = file("held.docx"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => release);
  assert.equal(first.get(id).outcomeUnconfirmed, true);
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  globalThis.fetch = async () => {
    calls++;
    return rejection(429);
  };
  restored.retry(id, original);
  await until(
    () => !["preparing", "uploading"].includes(restored.get(id).phase),
  );
  release(response(intakeA));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(restored.get(id).phase, "unknown");
  assert.equal(restored.get(id).intakeId, undefined);
  assert.equal(calls, 2);
  restored.deactivate();
});
test("a live pre-send failure is definite, while reload cannot prove its snapshot is current", async (t) => {
  environment(t);
  let calls = 0;
  globalThis.pdfFailure = new IntakeClientError(
    "INVALID_INPUT",
    false,
    null,
    "pdf_read",
  );
  globalThis.fetch = async () => {
    calls++;
    return rejection(403);
  };
  const original = file("invalid.pdf"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "failed");
  assert.equal(calls, 0);
  assert.equal(first.get(id).outcomeUnconfirmed, false);
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  assert.equal(restored.get(id).outcomeUnconfirmed, true);
  assert.equal(restored.get(id).phase, "interrupted");
  globalThis.pdfFailure = null;
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "unknown");
  assert.equal(restored.get(id).outcomeUnconfirmed, true);
  assert.equal(calls, 1);
  restored.deactivate();
});
test("live preparation interruption stays unsent after reload and can retry", async (t) => {
  environment(t);
  let release,
    calls = 0;
  globalThis.pdfGate = new Promise((resolve) => (release = resolve));
  globalThis.fetch = async () => {
    calls++;
    return calls === 1 ? rejection(403) : response(intakeA);
  };
  const original = file("preparing.pdf"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  assert.equal(first.get(id).phase, "preparing");
  first.deactivate();
  assert.equal(first.get(id).outcomeUnconfirmed, false);
  assert.match(first.get(id).message, /尚未发送/);
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.match(restored.get(id).message, /重新选择原文件|尚未发送/);
  assert.doesNotMatch(restored.get(id).message, /上次上传结果仍未确认/);
  assert.equal(calls, 0);
  globalThis.pdfGate = null;
  release();
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "failed");
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.equal(calls, 1);
  assert.match(restored.get(id).message, /不能上传|未被接收|重新登录/);
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "accepted");
  assert.equal(calls, 2);
  restored.deactivate();
});
test("live upload interrupt after dispatch stays unconfirmed and is not a safe unsent retry", async (t) => {
  environment(t);
  let release,
    calls = 0;
  globalThis.fetch = () => {
    calls++;
    return new Promise((resolve) => (release = resolve));
  };
  const original = file("dispatch.docx"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => calls === 1);
  assert.equal(first.get(id).phase, "uploading");
  first.deactivate();
  assert.equal(first.get(id).outcomeUnconfirmed, true);
  assert.match(first.get(id).message, /仍未确认/);
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  assert.equal(restored.get(id).outcomeUnconfirmed, true);
  assert.equal(restored.get(id).phase, "interrupted");
  assert.match(restored.get(id).message, /仍未确认/);
  assert.doesNotMatch(restored.get(id).message, /尚未发送/);
  restored.deactivate();
  release(response(intakeA));
});

test("reselect after unsent prepare reload uploads and names the definite failure", async (t) => {
  environment(t);
  let release,
    calls = 0;
  globalThis.pdfGate = new Promise((resolve) => (release = resolve));
  globalThis.fetch = async () => {
    calls++;
    return rejection(415);
  };
  const original = file("preparing.pdf"),
    first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: true,
  });
  assert.equal(first.get(id).phase, "preparing");
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.match(restored.get(id).message, /尚未发送|重新选择原文件继续/);
  assert.doesNotMatch(restored.get(id).message, /上次上传结果仍未确认/);
  globalThis.pdfGate = null;
  release();
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "failed");
  assert.equal(calls, 1);
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.match(restored.get(id).message, /格式未被接收|格式未被接受/);
  assert.doesNotMatch(restored.get(id).message, /仍未确认/);
  restored.deactivate();
});

test("storage refusing the dispatch marker cannot restore a false not-sent claim", async (t) => {
  environment(t);
  const write = globalThis.sessionStorage.setItem;
  globalThis.sessionStorage.setItem = (key, value) => {
    if (
      JSON.parse(value).entries?.some(
        (entry) => entry.outcomeUnconfirmed === true,
      )
    )
      throw Error("synthetic storage quota");
    return write(key, value);
  };
  let release,
    calls = 0;
  globalThis.fetch = () => {
    calls++;
    return new Promise((resolve) => (release = resolve));
  };
  const first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: file("storage.docx"),
    courseId: course,
    generateExercises: false,
  });
  await until(() => calls === 1);
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  try {
    assert.equal(first.get(id).outcomeUnconfirmed, true);
    assert.equal(restored.get(id).outcomeUnconfirmed, true);
    assert.equal(restored.get(id).phase, "interrupted");
    assert.match(restored.get(id).message, /未确认/);
    assert.doesNotMatch(restored.get(id).message, /尚未发送|明确失败/);
    assert.equal(
      calls,
      1,
      "storage failure must not block the user's upload or retry automatically",
    );
  } finally {
    first.deactivate();
    restored.deactivate();
    release(response(intakeA));
  }
});
test("a stale failed snapshot cannot hide a later dispatched retry when all storage writes fail", async (t) => {
  const storage = environment(t);
  let release,
    calls = 0;
  const operations = [];
  globalThis.fetch = (_url, init) => {
    operations.push(init.body.get("operationId"));
    calls++;
    return calls === 1
      ? Promise.resolve(rejection(403))
      : new Promise((resolve) => (release = resolve));
  };
  const first = new BackgroundIntakeStore(owner, "synthetic", () => {});
  first.activate();
  const id = first.start({
    file: file("retry-storage.docx"),
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "failed");
  assert.equal(first.get(id).outcomeUnconfirmed, false);
  const disk = JSON.parse(storage.get("background-intake:" + owner));
  assert.equal(disk.entries[0].phase, "failed");
  assert.equal(disk.entries[0].outcomeUnconfirmed, false);
  globalThis.sessionStorage.setItem = () => {
    throw Error("synthetic quota on every retry snapshot");
  };
  first.retry(id);
  await until(() => calls === 2);
  const restored = new BackgroundIntakeStore(owner, "synthetic", () => {});
  restored.activate();
  try {
    assert.equal(first.get(id).outcomeUnconfirmed, true);
    assert.equal(restored.get(id).phase, "interrupted");
    assert.equal(restored.get(id).outcomeUnconfirmed, true);
    assert.doesNotMatch(restored.get(id).message, /尚未发送|明确失败/);
    assert.match(restored.get(id).message, /未确认/);
    assert.equal(calls, 2);
    assert.equal(operations[0], operations[1]);
  } finally {
    first.deactivate();
    restored.deactivate();
    release(response(intakeA));
  }
});
