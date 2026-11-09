import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readLocation,
  restoreLocation,
  locationSearch,
  locationHref,
  locationDefaults,
  clampPage,
} from "../lib/workbench-state.mjs";

test("independent page paths preserve legacy query links and canonicalize practice modes", () => {
  for (const [path, view, mode] of [
    ["/tasks", "tasks", "recall"],
    ["/courses", "courses", "recall"],
    ["/history", "history", "recall"],
    ["/sync", "sync", "recall"],
    ["/admin", "admin", "recall"],
    ["/practice/recall", "practice", "recall"],
    ["/practice/drill", "practice", "drill"],
  ]) {
    const state = readLocation("?view=today", path);
    assert.equal(state.view, view);
    assert.equal(state.mode, mode);
    assert.equal(locationHref(state), path);
  }
  assert.equal(
    locationHref(readLocation("?view=practice&mode=drill")),
    "/practice/drill",
  );
  assert.equal(readLocation("?view=history").view, "history");
});
test("each list retains its own pagination while PDF links keep page independently", () => {
  const state = readLocation(
    "?course=CALC&ctab=materials&week=Week03&type=lecture&q=intro&fpage=2&page=7&tpage=3&hpage=4&file=synthetic%2Fintro.pdf",
    "/courses",
  );
  assert.equal(state.page, 7);
  assert.equal(state.fpage, 2);
  assert.equal(state.tpage, 3);
  assert.equal(state.hpage, 4);
  assert.deepEqual(readLocation(locationSearch(state)), state);
  const [path, query] = locationHref(state).split("?");
  assert.deepEqual(readLocation(query, path), { ...state, tpage: 1, hpage: 1 });
  assert.deepEqual(restoreLocation(query, path, state), state);
  assert.equal(clampPage(state.fpage, 1), 1);
  assert.equal(state.page, 7);
});
test("task and history reading state survives a shareable link without retaining sensitive inputs", () => {
  const query =
    "?tcourse=ECON&tq=seminar&tshow=done&tview=calendar&month=2026-10&tpage=2&hcourse=CALC&hweek=Week03&hmode=mastery&hstatus=no-answer&hq=concept&hfrom=2026-10-01&hto=2026-10-10&htab=questions&trash=1&hpage=3&hsid=synthetic-round-123&hquestion=CALC-W03-RQ01&hfull=1&htpage=2&answer=PRIVATE&token=PRIVATE&password=PRIVATE";
  const state = readLocation(query, "/history"),
    link = locationHref(state);
  assert.equal(state.tshow, "done");
  assert.equal(state.month, "2026-10");
  assert.equal(state.hstatus, "no-answer");
  assert.equal(state.htab, "questions");
  assert.equal(state.trash, true);
  assert.equal(state.hpage, 3);
  assert.equal(state.hsid, "synthetic-round-123");
  assert.equal(state.htpage, 2);
  assert.ok(
    !/PRIVATE|[?&](answer|token|password|tcourse|tshow|tview|month|tpage)=/.test(
      link,
    ),
  );
  assert.deepEqual(
    restoreLocation(link.slice(link.indexOf("?")), "/history", state),
    state,
  );
});
test("module links are independent while same-browser history preserves inactive filters", () => {
  const saved = readLocation(
    "?view=history&mode=drill&course=CALC&fpage=3&page=7&tcourse=ECON&tq=seminar&tshow=done&tpage=2&hcourse=CALC&hpage=4&hsid=old-round&trash=true",
  );
  assert.equal(
    locationHref(saved),
    "/history?hcourse=CALC&trash=true&hpage=4&hsid=old-round",
  );
  const taskLink = locationHref({ ...saved, view: "tasks" });
  assert.equal(taskLink, "/tasks?tcourse=ECON&tq=seminar&tshow=done&tpage=2");
  const sameBrowser = restoreLocation(
    "?tcourse=CALC&tshow=all&tpage=3",
    "/tasks",
    { ...saved, answer: "PRIVATE", token: "PRIVATE" },
  );
  assert.equal(sameBrowser.tcourse, "CALC");
  assert.equal(sameBrowser.tshow, "all");
  assert.equal(sameBrowser.tq, "");
  assert.equal(sameBrowser.tpage, 3);
  assert.equal(sameBrowser.fpage, 3);
  assert.equal(sameBrowser.hpage, 4);
  assert.equal(sameBrowser.mode, "drill");
  assert.ok(!("answer" in sameBrowser));
  assert.ok(!("token" in sameBrowser));
  const newBrowser = restoreLocation(
    "?tcourse=CALC&tshow=all&tpage=3",
    "/tasks",
  );
  assert.equal(newBrowser.fpage, 1);
  assert.equal(newBrowser.hsid, "");
  assert.equal(locationHref({ ...saved, view: "sync" }), "/sync");
  assert.equal(locationHref({ ...saved, view: "today" }), "/");
  assert.equal(locationHref({ ...saved, view: "practice" }), "/practice/drill");
});
test("course task links include nested controls and avoid unrelated global course selection", () => {
  const state = readLocation(
    "?course=CALC&ctab=tasks&tcourse=ECON&tq=seminar&tshow=all&tview=calendar&month=2026-11&tpage=2&hsid=old-round",
    "/courses",
  );
  assert.equal(
    locationHref(state),
    "/courses?course=CALC&ctab=tasks&tq=seminar&tshow=all&tview=calendar&month=2026-11&tpage=2",
  );
  const restored = restoreLocation(
    "?course=CALC&ctab=tasks&tview=calendar&month=2026-12",
    "/courses",
    state,
  );
  assert.equal(restored.month, "2026-12");
  assert.equal(restored.tq, "");
  assert.equal(restored.tcourse, "ECON");
  assert.equal(restored.hsid, "old-round");
  assert.ok(!locationHref({ ...state, ctab: "feedback" }).includes("tview="));
});
test("untrusted URL values cannot activate an invalid mode, date, detail or page", () => {
  const state = readLocation(
    "?tshow=evil&tview=evil&ctab=evil&month=2026-13&hfrom=2026-02-30&hsid=%3Cscript%3E&hquestion=bad%2Fid&tdetail=secret&fpage=-1&tpage=Infinity&hpage=1.2&htpage=10001",
  );
  for (const key of [
    "tshow",
    "tview",
    "ctab",
    "month",
    "hfrom",
    "hsid",
    "hquestion",
    "tdetail",
    "fpage",
    "tpage",
    "hpage",
    "htpage",
  ])
    assert.equal(state[key], locationDefaults[key]);
});
