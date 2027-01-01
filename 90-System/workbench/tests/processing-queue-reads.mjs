// Execute the component's actual read/poll callbacks with gated read-only ports.
// This is a local component-function check, not a browser or production test.
import test from "node:test";
import { queueItemIsBackgroundWork } from "../lib/intake/queue-presentation.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json")),
  ts = require("typescript"),
  { transform } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  source = fs.readFileSync(
    path.join(app, "app/intake/ProcessingQueue.tsx"),
    "utf8",
  ),
  tree = ts.createSourceFile(
    "queue.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  ),
  body = tree.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) && node.name?.text === "ProcessingQueue",
  ).body,
  statements = [];
for (const node of body.statements) {
  if (ts.isVariableStatement(node)) {
    for (const declaration of node.declarationList.declarations)
      if (
        ["invalidateReads", "refresh", "isPolling", "hasRunningItems"].includes(
          declaration.name.getText(tree),
        )
      )
        statements.push(`const ${declaration.getText(tree)};`);
  } else if (
    ts.isExpressionStatement(node) &&
    node.expression.expression?.getText(tree) === "useEffect" &&
    // Select mount/visibility and polling effects by their read responsibilities.
    // Other queue event effects can appear between them without changing this port.
    (node.getText(tree).includes("mounted.current = true") ||
      node.getText(tree).includes("!hasRunningItems"))
  )
    statements.push(node.getText(tree));
  if (
    statements.filter((statement) => statement.startsWith("useEffect"))
      .length === 2
  )
    break;
}
const compiled = await transform(statements.join("\n"), {
    loader: "ts",
    target: "es2022",
  }),
  factory = new Function(
    "context",
    `with(context){${compiled.code};return {refresh,hasRunningItems,invalidateReads};}`,
  );
const tick = async () => {
  for (let n = 0; n < 10; n++) await Promise.resolve();
};
function fixture(states = []) {
  const effects = [],
    requests = [],
    intervals = new Map(),
    listeners = new Map();
  const context = {
    page: {
      items: states.map((state, index) => ({ state, intakeId: String(index) })),
    },
    error: "",
    busy: false,
    mounted: { current: true },
    reading: { current: null },
    pendingVisibleRefresh: { current: false },
    moreRequested: { current: false },
    moreState: "idle",
    verifiedUploads: [],
    refreshRequested: { current: false },
    active: queueItemIsBackgroundWork,
    revision: { current: 0 },
    queueWindow: { current: { pages: 1, oldestId: null } },
    useCallback: (fn) => fn,
    useEffect: (fn) => effects.push(fn),
    beginPending: (fn) => fn(),
    onProtectionChange: () => {},
    subscribeForegroundResume: (fn) => {
      listeners.set("resume", fn);
      return () => listeners.delete("resume");
    },
    subscribeForegroundPause: (fn) => {
      listeners.set("pause", fn);
      return () => listeners.delete("pause");
    },
    window: {
      setInterval(fn, delay) {
        intervals.set(1, { fn, delay });
        return 1;
      },
      clearInterval(id) {
        intervals.delete(id);
      },
    },
    document: {
      visibilityState: "visible",
      addEventListener: (kind, fn) => listeners.set(kind, fn),
      removeEventListener: (kind, fn) => {
        if (listeners.get(kind) === fn) listeners.delete(kind);
      },
    },
    client: {
      queue(cursor, limit) {
        let resolve, reject;
        const promise = new Promise((yes, no) => {
          resolve = yes;
          reject = no;
        });
        requests.push({ cursor, limit, resolve, reject });
        return promise;
      },
    },
  };
  for (const name of [
    "Page",
    "Busy",
    "Error",
    "RefreshResult",
    "MoreState",
    "VerifiedUploads",
  ]) {
    const key = name[0].toLowerCase() + name.slice(1);
    context[`set${name}`] = (value) => {
      context[key] = typeof value === "function" ? value(context[key]) : value;
    };
  }
  context.beginPageRead = () => (value) => {
    context.setPage(value);
    return true;
  };
  const operations = factory(context);
  return { context, operations, effects, requests, intervals, listeners };
}

test("polling runs every six seconds only for queued or processing items, and cleanup stops it", async () => {
  for (const state of [
    "queued",
    "processing",
    "archived",
    "deleted",
    "cancelled",
    "needs_review",
    "failed",
    "unknown",
    "paused",
  ]) {
    const f = fixture([state]),
      cleanup = f.effects[1]();
    assert.equal(
      f.intervals.size,
      ["queued", "processing"].includes(state) ? 1 : 0,
      state,
    );
    if (["queued", "processing"].includes(state)) {
      const interval = f.intervals.get(1);
      assert.equal(interval.delay, 6000);
      f.context.document.visibilityState = "hidden";
      f.listeners.get("pause")();
      assert.equal(f.requests.length, 0);
      const hidden = [...f.intervals.values()].at(-1);
      assert.equal(hidden.delay, 30000);
      hidden.fn();
      assert.equal(
        f.requests.length,
        1,
        "hidden pages still poll at a lower rate",
      );
      f.context.document.visibilityState = "visible";
      f.listeners.get("resume")();
      hidden.fn();
      assert.equal(f.requests.length, 1, "in-flight reads are coalesced");
      f.requests[0].resolve({ items: [{ state: "archived", intakeId: "0" }] });
      await tick();
      cleanup();
      assert.equal(f.intervals.size, 0);
      const terminal = fixture(f.context.page.items.map((item) => item.state));
      terminal.effects[1]();
      assert.equal(terminal.intervals.size, 0);
    } else if (cleanup) cleanup();
  }
});

test("terminal queues refresh on mount, visibility, and explicit user refresh", async () => {
  const f = fixture(["archived"]),
    cleanup = f.effects[0]();
  await tick();
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve(f.context.page);
  await tick();
  const pollCleanup = f.effects[1]();
  assert.equal(f.listeners.has("resume"), true);
  f.context.document.visibilityState = "visible";
  f.listeners.get("resume")({ reason: "focus" });
  assert.equal(f.requests.length, 1, "focus does not start another queue GET");
  f.listeners.get("resume")({ reason: "visible" });
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve(f.context.page);
  await tick();
  assert.equal(
    f.context.refreshResult,
    null,
    "silent reads do not announce success",
  );
  f.context.refreshRequested.current = true;
  const manual = f.operations.refresh();
  assert.equal(f.requests.length, 3);
  f.requests[2].resolve(f.context.page);
  await manual;
  assert.equal(f.context.refreshResult.tone, "status");
  pollCleanup();
  cleanup();
  assert.equal(f.listeners.size, 0);
});

test("effect cleanup invalidates late reads and old finally cannot release a newer read lock", async () => {
  const f = fixture(["processing"]),
    cleanup = f.effects[0]();
  await tick();
  cleanup();
  f.context.mounted.current = true;
  const fresh = f.operations.refresh();
  const newLock = f.context.reading.current;
  assert.equal(f.requests.length, 2);
  f.requests[0].resolve({
    items: [{ state: "unknown", intakeId: "old-scope" }],
  });
  await tick();
  assert.equal(f.context.reading.current, newLock);
  assert.equal(f.context.page.items[0].intakeId, "0");
  assert.equal(f.context.busy, true);
  await f.operations.refresh();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve({
    items: [{ state: "archived", intakeId: "new-scope" }],
  });
  await fresh;
  await tick();
  assert.equal(f.requests.length, 3);
  f.requests[2].resolve({
    items: [{ state: "archived", intakeId: "new-scope" }],
  });
  await tick();
  assert.equal(f.context.page.items[0].intakeId, "new-scope");
  assert.equal(f.context.busy, false);
  assert.equal(f.context.reading.current, null);
});

test("failed queue GET retains confirmed data and never dispatches recognition", async () => {
  const f = fixture(["needs_review"]),
    saved = f.context.page;
  const pending = f.operations.refresh();
  f.requests[0].reject(new Error("local synthetic read unavailable"));
  await pending;
  assert.equal(f.context.page, saved);
  assert.equal(f.context.busy, false);
  assert.match(f.context.error, /请稍后刷新，不会重复识别/);
  assert.match(
    fs.readFileSync(path.join(app, "app/intake/IntakePanel.tsx"), "utf8"),
    /保存到课程时才会添加勾选的待办/,
  );
  assert.match(source, /查看结果/);
  assert.match(source, /保存到课程/);
  assert.match(source, /继续读取/);
  assert.match(source, /重新处理/);
  assert.match(source, /queueFailedParseNote/);
  assert.match(source, /describeIntakeFailure/);
  assert.match(
    fs.readFileSync(path.join(app, "lib/intake/queue-presentation.ts"), "utf8"),
    /已读 0 页/,
  );
  assert.match(source, /暂时无法核对已上传的原件/);
  assert.match(source, /仍有一次读取在进行/);
  assert.match(source, /后台仍在处理这份资料，请稍候/);
  assert.match(source, /状态已变，请刷新后查看最新进度/);
  assert.match(source, /正在保存到课程 \$\{index \+ 1\}\/\$\{targets.length\}/);
  assert.match(source, /refresh\(undefined, true\)/);
  assert.match(source, /pendingVisibleRefresh/);
  assert.match(source, /for \(const \[index, entry\] of targets.entries\(\)\)/);
});

test("explicit refresh while a silent poll holds the lock shows 正在读取", async () => {
  const f = fixture(["processing"]);
  f.context.reading.current = 9;
  f.context.busy = false;
  f.operations.refresh();
  assert.equal(f.context.busy, true);
  assert.equal(f.context.pendingVisibleRefresh.current, true);
  assert.equal(f.requests.length, 0);
});

test("visible refresh queued during a silent poll runs after the lock releases", async () => {
  const f = fixture(["processing"]);
  const silent = f.operations.refresh(undefined, true);
  assert.equal(f.requests.length, 1);
  f.operations.refresh();
  assert.equal(f.context.busy, true);
  assert.equal(f.context.pendingVisibleRefresh.current, true);
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve({ items: [{ state: "processing", intakeId: "0" }] });
  await silent;
  await tick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.context.pendingVisibleRefresh.current, false);
  f.requests[1].resolve({ items: [{ state: "processing", intakeId: "0" }] });
  await tick();
  assert.equal(f.context.busy, false);
});

test("one request for more during a poll follows the new cursor and deduplicates the boundary", async () => {
  const f = fixture(["processing"]);
  const first = f.context.page.items[0];
  const poll = f.operations.refresh(undefined, true);
  f.operations.refresh("old");
  f.operations.refresh("old");
  assert.equal(f.context.busy, true);
  assert.equal(f.context.moreState, "loading");
  assert.equal(f.requests.length, 1);
  f.requests[0].resolve({ items: [first], nextCursor: "new" });
  await poll;
  await tick();
  assert.equal(f.requests[1].cursor, "new");
  f.operations.refresh("new");
  const tail = { state: "archived", intakeId: "1" };
  f.requests[1].resolve({ items: [first, tail], nextCursor: "last" });
  await tick();
  assert.deepEqual(f.context.page.items, [first, tail]);
  assert.equal(f.context.page.nextCursor, "last");
  assert.equal(f.requests.length, 2);
  assert.equal(f.context.busy, false);
  assert.equal(f.context.moreState, "idle");
});

test("a poll that reaches the end satisfies a pending request without a redundant read", async () => {
  const f = fixture(["processing"]);
  const poll = f.operations.refresh(undefined, true);
  f.operations.refresh("old");
  f.requests[0].resolve({ items: f.context.page.items, nextCursor: null });
  await poll;
  await tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.context.busy, false);
  assert.equal(f.context.moreState, "idle");
});

test("failed load-more keeps the last confirmed cursor and allows a retry", async () => {
  const f = fixture(["processing"]);
  const saved = f.context.page;
  saved.nextCursor = "older";
  const read = f.operations.refresh("older");
  f.requests[0].reject(new Error("offline"));
  await read;
  assert.equal(f.context.moreState, "error");
  assert.equal(f.context.busy, false);
  assert.equal(f.context.page, saved);
  const retry = f.operations.refresh(f.context.page.nextCursor);
  assert.equal(f.requests[1].cursor, "older");
  f.requests[1].resolve({
    items: [{ state: "archived", intakeId: "1" }],
    nextCursor: null,
  });
  await retry;
  assert.equal(f.context.moreState, "idle");
  assert.equal(f.context.page.items.length, 2);
});

test("refresh reads the loaded window and retains the older active item and polling", async () => {
  const f = fixture();
  const first = Array.from({ length: 20 }, (_, n) => ({
    intakeId: String(n),
    state: "archived",
  }));
  let read = f.operations.refresh();
  f.requests.at(-1).resolve({ items: first, nextCursor: "older" });
  await read;
  read = f.operations.refresh("older");
  f.requests.at(-1).resolve({
    items: [{ intakeId: "20", state: "queued" }],
    nextCursor: null,
  });
  await read;
  assert.equal(f.context.page.items.length, 21);
  read = f.operations.refresh();
  f.requests.at(-1).resolve({ items: first, nextCursor: "older" });
  await tick();
  assert.equal(f.requests.length, 4);
  assert.equal(f.requests.at(-1).cursor, "older");
  f.requests.at(-1).resolve({
    items: [first[19], { intakeId: "20", state: "processing" }],
    nextCursor: null,
  });
  await read;
  assert.equal(f.context.page.items.length, 21);
  assert.equal(f.context.page.items.at(-1).state, "processing");
  assert.equal(factory(f.context).hasRunningItems, true);
  assert.equal(f.context.page.nextCursor, null);
});

test("failed older-page refresh preserves the whole confirmed window and never stops active polling", async () => {
  const f = fixture(["archived", "queued"]);
  f.context.queueWindow.current = { pages: 2, oldestId: "1" };
  const saved = f.context.page;
  const read = f.operations.refresh();
  f.requests[0].resolve({
    items: [{ intakeId: "0", state: "archived" }],
    nextCursor: "older",
  });
  await tick();
  assert.equal(f.requests.length, 2);
  f.requests[1].reject(Error("synthetic second page failure"));
  await read;
  assert.equal(f.context.page, saved);
  assert.equal(factory(f.context).hasRunningItems, true);
  assert.match(f.context.error, /列表仍显示上次的结果/);
});

test("new head rows can shift the oldest visible item to a third page without dropping it", async () => {
  const f = fixture(["queued"]);
  f.context.queueWindow.current = { pages: 2, oldestId: "0" };
  const read = f.operations.refresh();
  f.requests[0].resolve({
    items: [{ intakeId: "new", state: "archived" }],
    nextCursor: "middle",
  });
  await tick();
  f.requests[1].resolve({
    items: [{ intakeId: "middle", state: "archived" }],
    nextCursor: "tail",
  });
  await tick();
  f.requests[2].resolve({
    items: [{ intakeId: "0", state: "archived" }],
    nextCursor: "more",
  });
  await read;
  assert.equal(f.context.page.items.length, 3);
  assert.equal(f.context.page.nextCursor, "more");
  assert.equal(factory(f.context).hasRunningItems, false);
  assert.equal(f.context.queueWindow.current.pages, 3);
});

test("cyclic cursors and invalidated tail reads cannot replace the previous window", async () => {
  for (const cancelled of [false, true]) {
    const f = fixture(["queued"]),
      saved = f.context.page;
    f.context.queueWindow.current = { pages: 2, oldestId: "0" };
    const read = f.operations.refresh();
    f.requests[0].resolve({ items: [], nextCursor: "same" });
    await tick();
    if (cancelled) f.operations.invalidateReads();
    f.requests[1].resolve({ items: [], nextCursor: "same" });
    await read;
    assert.equal(f.context.page, saved);
    assert.equal(f.requests.length, 2);
  }
});

test("course materials do not mount a hidden processing queue", () => {
  // The former legacy-only queue was removed with the upload quota panel.
  // Recovery operations have their own legacy-intake-recovery coverage.
  const directory = fs.readFileSync(
    path.join(app, "app/stage2-workspace.tsx"),
    "utf8",
  );
  const shell = fs.readFileSync(path.join(app, "app/page.tsx"), "utf8");
  assert.doesNotMatch(directory, /\bProcessingQueue\b/);
  assert.match(
    shell,
    /view === "processing"\s*&&\s*stage2\?\.principal\.kind === "account"\s*&&\s*accountSession\?\.csrfToken\s*&&\s*\(\s*<ProcessingQueue/s,
  );
});

test("a five-page poll covers the same 100 items in two bounded reads", async () => {
  const f = fixture();
  const items = Array.from({ length: 100 }, (_, index) => ({
    intakeId: String(index),
    state: index === 99 ? "processing" : "archived",
  }));
  f.context.queueWindow.current = { pages: 5, oldestId: "99" };
  for (let i = 0; i < 2; i++) {
    const read = f.operations.refresh(undefined, true);
    assert.equal(f.requests.at(-1).limit, 50);
    f.requests
      .at(-1)
      .resolve({ items: items.slice(0, 50), nextCursor: "tail" });
    await tick();
    assert.equal(f.requests.at(-1).cursor, "tail");
    assert.equal(f.requests.at(-1).limit, 50);
    f.requests.at(-1).resolve({ items: items.slice(50), nextCursor: "more" });
    await read;
    assert.deepEqual(f.context.page.items, items);
    assert.equal(f.context.queueWindow.current.pages, 5);
    assert.equal(f.requests.length, (i + 1) * 2);
  }
});

test("a three-page poll requests only the ten remaining records after the first fifty", async () => {
  const f = fixture();
  f.context.queueWindow.current = { pages: 3, oldestId: "59" };
  const items = Array.from({ length: 60 }, (_, i) => ({
    intakeId: String(i),
    state: "archived",
  }));
  const read = f.operations.refresh(undefined, true);
  assert.equal(f.requests[0].limit, 50);
  f.requests[0].resolve({ items: items.slice(0, 50), nextCursor: "tail" });
  await tick();
  assert.equal(f.requests[1].limit, 10);
  f.requests[1].resolve({ items: items.slice(50), nextCursor: "more" });
  await read;
  assert.deepEqual(f.context.page.items, items);
  assert.equal(f.context.queueWindow.current.pages, 3);
});
