import assert from "node:assert/strict";
import test from "node:test";
import { PracticeLifecycle } from "../lib/practice-lifecycle.mjs";
import {
  practiceArchiveIntent,
  archivePracticeWithReadback,
} from "../lib/practice-archive.mjs";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  op = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const original = {
  id,
  updatedAt: "2026-10-10T10:00:00.000Z",
  archiveVersion: "",
  archivedAt: null,
};
const response = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });
function archiveFixture(write) {
  let state = { ...original };
  const requests = [];
  return {
    requests,
    get state() {
      return state;
    },
    set state(value) {
      state = value;
    },
    async fetcher(path, init = {}) {
      requests.push({ path, ...init });
      if (path.endsWith("/capabilities"))
        return response({ version: 1, state: "ready" });
      if (init.method === "POST")
        return write(JSON.parse(init.body), (value) => {
          state = value;
        });
      return response({ session: state });
    },
  };
}

test("archiving invalidates pending saves and grading replies in each mode, while unrelated drafts survive", async () => {
  const lifecycle = new PracticeLifecycle(),
    delayed = [];
  for (const mode of ["mastery", "drill", "legacy"]) {
    const ticket = lifecycle.capture(mode);
    delayed.push(() => lifecycle.current(ticket));
    lifecycle.invalidate(mode);
    assert.equal(lifecycle.current(lifecycle.capture(mode)), false);
  }
  const other = lifecycle.capture("other");
  assert.equal(lifecycle.current(other), true);
  assert.deepEqual(
    delayed.map((run) => run()),
    [false, false, false],
  );
  lifecycle.allow("mastery");
  assert.equal(lifecycle.current(lifecycle.capture("mastery")), true);
  assert.equal(delayed[0](), false);
});
test("a successful HTTP reply needs an archived detail readback before clearing the editor", async () => {
  const fixture = archiveFixture(async () =>
    response({ archived: true, version: "v1" }),
  );
  await assert.rejects(
    () => archivePracticeWithReadback(practiceArchiveIntent(id, op), fixture),
    /尚未回读确认/,
  );
  assert.equal(fixture.requests.filter((r) => r.method === "POST").length, 1);
  assert.equal(fixture.state.archivedAt, null);
});
test("a lost write reply is read back and confirmed without a second write", async () => {
  const fixture = archiveFixture(async (body, set) => {
    set({
      ...original,
      archivedAt: "2026-10-10T11:00:00.000Z",
      archiveVersion: "v1",
    });
    throw new TypeError("Lost reply");
  });
  const intent = practiceArchiveIntent(id, op);
  assert.ok((await archivePracticeWithReadback(intent, fixture)).archivedAt);
  assert.ok((await archivePracticeWithReadback(intent, fixture)).archivedAt);
  assert.equal(fixture.requests.filter((r) => r.method === "POST").length, 1);
});
test("temporary failure retries the original UUID and complete versioned body after first reading status", async () => {
  let attempts = 0;
  const fixture = archiveFixture(async (body, set) => {
    if (++attempts === 1) return response({ error: "Temporary failure" }, 503);
    set({
      ...original,
      archivedAt: "2026-10-10T11:00:00.000Z",
      archiveVersion: "v1",
    });
    return response({ archived: true });
  });
  const intent = practiceArchiveIntent(id, op);
  await assert.rejects(
    () => archivePracticeWithReadback(intent, fixture),
    /Temporary failure/,
  );
  await archivePracticeWithReadback(intent, fixture);
  const posts = fixture.requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body, posts[1].body);
  assert.equal(JSON.parse(posts[0].body).opId, op);
  const lastPost = fixture.requests.indexOf(posts[1]);
  assert.ok(
    fixture.requests[lastPost - 1].path.includes("/history/session?id="),
  );
});
test("restored records use the current archive version in a new archive intent", async () => {
  const fixture = archiveFixture(async (body, set) => {
    assert.equal(body.archiveVersion, "restored-v2");
    set({
      ...original,
      archivedAt: "2026-10-10T12:00:00.000Z",
      archiveVersion: "archived-v3",
    });
    return response({ archived: true });
  });
  fixture.state = { ...original, archiveVersion: "restored-v2" };
  await archivePracticeWithReadback(practiceArchiveIntent(id, op), fixture);
});
test("preview denial and incompatible capabilities never submit an archive write", async () => {
  for (const status of [403, 200]) {
    const requests = [];
    const fetcher = async (path, init = {}) => {
      requests.push({ path, ...init });
      return status === 403
        ? response({ error: "Forbidden" }, 403)
        : response({ version: 1, state: "migration-required" });
    };
    await assert.rejects(() =>
      archivePracticeWithReadback(practiceArchiveIntent(id, op), { fetcher }),
    );
    assert.equal(requests.filter((r) => r.method === "POST").length, 0);
  }
});
