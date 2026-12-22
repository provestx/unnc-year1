import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyLocationPatch,
  isRetiredPracticeEntry,
  readLocation,
  restoreLocation,
  moduleRootLocation,
  locationDefaults,
  locationHref,
  locationSearch,
  studyFileType,
  filterStudyFiles,
  clampPage,
  convergeSync,
  syncState,
  deadlineFocus,
  SYNC_TIMEOUT_MS,
  convergeSessionReview,
} from "../lib/workbench-state.mjs";

test("a normal recall link with pcourse is not a retired practice entry", () => {
  assert.equal(
    isRetiredPracticeEntry("/practice", "?mode=recall&pcourse=CALC"),
    false,
  );
  assert.equal(
    isRetiredPracticeEntry("/practice/mastery", "?pcourse=CALC"),
    true,
  );
  assert.equal(isRetiredPracticeEntry("/practice", "?previous=practice"), true);
});
test("review target survives link and history restoration without answer contents", () => {
  const crsid = "44444444-4444-4444-8444-444444444444";
  const craid = "55555555-5555-4555-8555-555555555555";
  const target = {
    ...locationDefaults,
    view: "today",
    crdate: "2026-11-02",
    crsid,
    craid,
  };
  const href = locationHref(target);
  const url = new URL(href, "https://synthetic.invalid");
  assert.deepEqual(readLocation(url.search, url.pathname), target);
  assert.deepEqual(
    restoreLocation(url.search, url.pathname, {
      ...locationDefaults,
      view: "report",
    }),
    target,
  );
  assert.equal(
    readLocation("?crdate=2026-02-30&crsid=bad&craid=bad").crdate,
    "",
  );
});

test("explicit module roots reset all public and inactive navigation context", () => {
  for (const view of [
    "today",
    "courses",
    "tasks",
    "practice",
    "history",
    "processing",
    "monitor",
    "sync",
    "admin",
  ]) {
    const root = moduleRootLocation(view);
    assert.deepEqual(root, { ...locationDefaults, view });
    assert.equal(
      new URL(locationHref(root), "https://synthetic.test").search,
      "",
    );
  }
  assert.equal(
    locationHref(moduleRootLocation("practice", "drill")),
    "/practice/drill",
  );
  assert.equal(moduleRootLocation("practice", "drill").psid, "");
  assert.equal(moduleRootLocation("practice", "drill").pbsid, "");
});

test("pending upload links retain local ids only as queue display context", () => {
  const id = "local:44444444-4444-4444-8444-444444444444";
  const state = readLocation(
    `?intake=${encodeURIComponent(id)}`,
    "/processing",
  );
  assert.equal(state.intake, id);
  assert.equal(readLocation(locationSearch(state), "/processing").intake, id);
  assert.equal(
    readLocation(`?mid=${encodeURIComponent(id)}`, "/courses").mid,
    "",
  );
  assert.equal(readLocation("?intake=local:invalid", "/processing").intake, "");
});

test("mastery resume links retain only a valid session ID, never answer text", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const state = readLocation(`?psid=${id}&answer=private`, "/practice/recall");
  assert.equal(locationHref(state), `/practice/recall?psid=${id}`);
  assert.equal(readLocation("?psid=invalid", "/practice/recall").psid, "");
});

test("understanding record links keep the exact session without private question text", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const state = readLocation(
    `?hmode=understanding&hsid=${id}&question=private&answer=private`,
    "/history",
  );
  assert.equal(state.view, "history");
  assert.equal(state.hmode, "understanding");
  assert.equal(state.hsid, id);
  assert.equal(locationHref(state), `/history?hmode=understanding&hsid=${id}`);
  assert.deepEqual(readLocation(locationSearch(state)), state);
});

test("processing queue deep link restores its own route without private upload data", () => {
  const state = readLocation(
    "?view=processing&answer=private&filename=private&course=CALC",
    "/processing",
  );
  assert.equal(state.view, "processing");
  assert.equal(locationHref(state), "/processing");
  assert.equal(readLocation(locationSearch(state)).view, "processing");
});

test("URL round-trip restores only whitelisted navigation state", () => {
  const state = readLocation(
    "?view=courses&mode=drill&course=CALC&week=Week03&type=lecture&q=intro&file=synthetic%2FWeek03%2Fa.pdf&page=5&pcourse=ECON",
  );
  assert.deepEqual(readLocation(locationSearch(state)), state);
  const clean = locationSearch(
    readLocation(
      "?view=invalid&course=admin&week=Week99&file=..%2Fsecret&answer=private&password=private&token=private&owner=admin&page=-3",
    ),
  );
  assert.ok(!/answer|password|token|owner|secret|admin/.test(clean));
  assert.equal(readLocation(clean).view, "today");
  assert.equal(readLocation(clean).page, 1);
});
test("stable course UUID survives course/task URL round-trip without weakening legacy slug validation", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const state = readLocation(`?view=courses&course=${id}&tcourse=${id}`);
  assert.equal(state.course, id);
  assert.equal(state.tcourse, id);
  assert.deepEqual(readLocation(locationSearch(state)), state);
  assert.equal(readLocation("?course=admin").course, "");
  assert.equal(readLocation("?course=44444444-invalid").course, "");
});
test("finished review/import state advances independently of the immutable session timestamp", () => {
  const review = {
    status: "graded",
    startedAt: "2026-10-10T08:00:00Z",
    gradedAt: "2026-10-10T08:01:00Z",
    importedAt: null,
    items: [{ keyPoints: ["old"] }],
  };
  const local = {
    id: "finished",
    status: "awaiting-review",
    updatedAt: "2026-10-10T07:59:00Z",
    items: [{ answer: "original" }],
    review,
  };
  const server = {
    ...local,
    items: [{ answer: "different" }],
    review: {
      ...review,
      importedAt: "2026-10-10T08:05:00Z",
      items: [{ keyPoints: ["corrected"] }],
    },
  };
  const result = convergeSessionReview(local, server);
  assert.equal(result.review, server.review);
  assert.equal(result.items, local.items);
  assert.equal(result.updatedAt, local.updatedAt);
  assert.equal(convergeSessionReview(result, structuredClone(server)), result);
  assert.equal(convergeSessionReview(result, local), result);
  assert.equal(
    convergeSessionReview(local, { ...server, id: "another" }),
    local,
  );
  assert.equal(
    convergeSessionReview(local, { ...server, review: null }),
    local,
  );
});
test("snapshot reconciliation preserves drafts and never regresses grading or imported state", () => {
  const draft = { id: "draft", status: "draft", items: [{ answer: "local" }] },
    server = {
      ...draft,
      status: "awaiting-review",
      review: { status: "graded", gradedAt: "2026-10-10T08:01:00Z", items: [] },
    };
  assert.equal(convergeSessionReview(draft, server), draft);
  assert.equal(convergeSessionReview(null, server), null);
  const local = {
    ...server,
    review: { ...server.review, startedAt: "2026-10-10T08:00:00Z" },
  };
  assert.equal(
    convergeSessionReview(local, {
      ...server,
      review: { status: "grading", startedAt: "2026-10-10T08:00:00Z" },
    }),
    local,
  );
  const retry = {
    ...server,
    review: { status: "grading", startedAt: "2026-10-10T08:02:00Z" },
  };
  assert.equal(convergeSessionReview(local, retry).review, retry.review);
  const imported = {
    ...local,
    review: { ...local.review, importedAt: "2026-10-10T08:05:00Z" },
  };
  assert.equal(
    convergeSessionReview(imported, {
      ...retry,
      review: { ...retry.review, startedAt: "2026-10-10T08:06:00Z" },
    }),
    imported,
  );
});
test("filename types use existing naming conventions and filters compose", () => {
  const files = [
    "week03-lecture-01-intro.pdf",
    "revision.md",
    "week03-transcript-01-class.md",
    "coursework-brief-essay.pdf",
    "formula-sheet-main.pdf",
    "mystery.pdf",
  ].map((name, i) => ({
    name,
    path: String(i),
    week: i === 1 ? "Week04" : "Week03",
  }));
  assert.deepEqual(
    files.map((f) => studyFileType(f.name)),
    [
      "lecture",
      "revision",
      "transcript",
      "coursework-brief",
      "formula-sheet",
      "other",
    ],
  );
  assert.equal(
    filterStudyFiles(files, {
      week: "Week03",
      type: "lecture",
      q: "INTRO lecture",
    }).length,
    1,
  );
  assert.equal(
    filterStudyFiles(files, { week: "Week04", type: "lecture", q: "" }).length,
    0,
  );
  assert.equal(filterStudyFiles(files, { q: "  " }).length, 6);
});
test("PDF page clamping accepts links and rejects invalid/out-of-range page values", () => {
  assert.equal(clampPage(100, 3), 3);
  assert.equal(clampPage(-1, 3), 1);
  assert.equal(clampPage(NaN, 3), 1);
  assert.equal(clampPage(2.3, 4), 1);
  assert.equal(clampPage(2, 4), 2);
});
test("server completion/newer runs converge and stale reads do not erase a fresh trigger", () => {
  const run = { firedAt: "2026-10-10T01:00:00Z", url: null, finishedAt: null },
    done = { ...run, finishedAt: "2026-10-10T01:05:00Z" },
    older = { ...run, firedAt: "2026-10-09T01:00:00Z" },
    newer = { ...run, firedAt: "2026-10-10T02:00:00Z" };
  assert.equal(convergeSync(done, run), done);
  assert.equal(convergeSync(older, run), run);
  assert.equal(convergeSync(newer, run), newer);
  assert.equal(convergeSync(null, run), run);
  const start = Date.parse(run.firedAt);
  assert.equal(syncState(run, start + 100), "running");
  assert.equal(syncState(run, start + SYNC_TIMEOUT_MS), "timeout");
  assert.equal(syncState(done, start + SYNC_TIMEOUT_MS), "done");
  assert.equal(syncState({ firedAt: "invalid" }), "idle");
});
test("day 3–7 tasks produce the nearest deadline; optional/checked/completed do not", () => {
  const now = Date.parse("2026-10-10T00:00:00+08:00"),
    tasks = [
      { title: "day 6", due: "2026-10-15 12:00" },
      { title: "day 3", due: "2026-10-12 12:00" },
      { title: "optional", due: "2026-10-10", optional: true },
      { title: "checked", due: "2026-10-10", webChecked: true },
      { title: "done", due: "2026-10-10", completed: true },
    ];
  const result = deadlineFocus(tasks, "2026-10-16", now);
  assert.equal(result.nearest.title, "day 3");
  assert.equal(result.within48h, false);
  assert.equal(result.week.length, 2);
  assert.equal(result.overdue, undefined);
  const overdue = deadlineFocus(
    [{ title: "late", due: "2026-10-09 12:00" }, ...tasks],
    "2026-10-16",
    now,
  );
  assert.equal(overdue.overdue.title, "late");
  assert.equal(
    deadlineFocus([{ due: "2026-10-17" }], "2026-10-16", now).week.length,
    0,
  );
});

test("evidence links retain material scope and exact saved answer without answer text", () => {
  const material = "33333333-3333-4333-8333-333333333333";
  const answer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const monitor = readLocation("?mid=" + material, "/courses/monitor");
  assert.equal(locationHref(monitor), "/courses/monitor?mid=" + material);
  const report = readLocation(
    "?raid=" + answer,
    "/practice/reports/" + session,
  );
  assert.equal(report.raid, answer);
  assert.equal(
    locationHref(report),
    "/practice/reports/" + session + "?raid=" + answer,
  );
  assert.equal(
    readLocation("?raid=arbitrary-answer-text", "/courses/monitor").raid,
    "",
  );
});

test("practice material is retained separately from material browsing and only active context appears in links", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const sid = "33333333-3333-4333-8333-333333333333";
  const practice = readLocation(`?psid=${sid}&mid=${a}`, "/practice/recall");
  assert.equal(practice.pmid, a);
  const browser = readLocation(
    locationSearch({ ...practice, view: "courses", mid: b }),
  );
  assert.equal(browser.mid, b);
  assert.equal(browser.pmid, a);
  assert.equal(browser.psid, sid);
  assert.equal(locationHref(browser), `/courses?mid=${b}`);
  assert.equal(readLocation("?pmid=bad", "/courses").pmid, "");
});

test("processing URL may keep historical psid while the workspace launch uses the queued material", () => {
  const retained = "11111111-1111-4111-8111-111111111111";
  const queued = "22222222-2222-4222-8222-222222222222";
  const sid = "33333333-3333-4333-8333-333333333333";
  const processing = readLocation(
    locationSearch({
      ...locationDefaults,
      view: "processing",
      mid: retained,
      pmid: retained,
      psid: sid,
    }),
    "/processing",
  );
  assert.equal(processing.mid, retained);
  assert.equal(processing.psid, sid);
  const opened = readLocation(
    locationSearch({
      ...processing,
      view: "practice",
      mode: "recall",
      mid: queued,
      pmid: queued,
      psid: "",
    }),
    "/practice/recall",
  );
  assert.equal(opened.mid, queued);
  assert.equal(opened.pmid, queued);
  assert.equal(opened.psid, "");
});

test("opening practice from processing with an explicit material replaces the retained other material", () => {
  const retained = "11111111-1111-4111-8111-111111111111";
  const queued = "22222222-2222-4222-8222-222222222222";
  const processing = readLocation(
    locationSearch({
      ...locationDefaults,
      view: "processing",
      mid: retained,
      pmid: retained,
    }),
    "/processing",
  );
  assert.equal(processing.pmid, retained);
  const opened = readLocation(
    locationSearch({
      ...processing,
      view: "practice",
      mode: "recall",
      mid: queued,
    }),
    "/practice/recall",
  );
  assert.equal(opened.mid, queued);
  assert.equal(opened.pmid, queued);
});

test("a recall selection does not open a materials detail when the student leaves practice", () => {
  const selected = "11111111-1111-4111-8111-111111111111";
  const practice = readLocation(`?mid=${selected}`, "/practice/recall");
  assert.equal(practice.pmid, selected);
  const courses = applyLocationPatch(practice, { view: "courses" });
  assert.equal(courses.view, "courses");
  assert.equal(courses.mid, "");
  assert.equal(courses.pmid, selected);
  assert.equal(locationHref(courses), "/courses");
  const today = applyLocationPatch(practice, { view: "today" });
  assert.equal(applyLocationPatch(today, { view: "courses" }).mid, "");
  const returned = applyLocationPatch(courses, { view: "practice" });
  assert.equal(returned.view, "practice");
  assert.equal(returned.mid, selected);
  assert.equal(returned.pmid, selected);
});

test("an explicit materials open still addresses that material", () => {
  const selected = "11111111-1111-4111-8111-111111111111";
  const opened = "22222222-2222-4222-8222-222222222222";
  const practice = readLocation(`?mid=${selected}`, "/practice/recall");
  const courses = applyLocationPatch(practice, {
    view: "courses",
    ctab: "materials",
    mid: opened,
  });
  assert.equal(courses.mid, opened);
  assert.equal(courses.pmid, selected);
  assert.equal(locationHref(courses), `/courses?mid=${opened}`);
  const filtered = applyLocationPatch(courses, { course: opened });
  assert.equal(filtered.mid, opened);
});

test("leaving practice clears mid on every other view and returning restores it", () => {
  const selected = "11111111-1111-4111-8111-111111111111";
  const practice = readLocation(`?mid=${selected}`, "/practice/recall");
  for (const view of [
    "today",
    "courses",
    "tasks",
    "history",
    "monitor",
    "processing",
    "report",
    "sync",
    "admin",
  ]) {
    const next = applyLocationPatch(practice, { view });
    assert.equal(next.view, view);
    assert.equal(next.mid, "");
    assert.equal(next.pmid, selected);
    assert.equal(locationHref(next).includes("mid="), false);
    const returned = applyLocationPatch(next, { view: "practice" });
    assert.equal(returned.mid, selected);
    assert.equal(returned.pmid, selected);
  }
});

test("an explicit practice URL replaces the retained practice material on document restore", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const saved = readLocation(`?mid=${a}`, "/practice/recall");
  const restored = restoreLocation(`?mid=${b}`, "/practice/recall", saved);
  assert.equal(restored.mid, b);
  assert.equal(restored.pmid, b);
});

test("study keeps its own address and never shares inactive practice data", () => {
  const source = {
    ...locationDefaults,
    view: "practice",
    mid: "44444444-4444-4444-8444-444444444444",
  };
  const study = applyLocationPatch(source, { view: "study" });
  assert.equal(locationHref(study), "/?view=study");
  assert.equal(restoreLocation("?view=study", "/", source).view, "study");
  assert.equal(locationHref(moduleRootLocation("today")), "/");
  assert.equal(applyLocationPatch(study, { view: "practice" }).mid, source.mid);
});
