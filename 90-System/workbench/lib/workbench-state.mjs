// Only reading/navigation state belongs in a location link. Answers and credentials
// stay in the editor; opaque history IDs are checked by the authenticated API.
// pcourse is the current recall-practice course filter, not a retired route.
export function isRetiredPracticeEntry(pathname, search) {
  const query = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  return (
    pathname === "/practice/mastery" || query.get("previous") === "practice"
  );
}
export const locationDefaults = {
  view: "today",
  mode: "recall",
  pentry: "",
  psid: "",
  // The last practice material stays paired with psid while another module
  // uses mid. It is retained in history state, never in another page's URL.
  pmid: "",
  mid: "",
  intake: "",
  rroute: "",
  crdate: "",
  crsid: "",
  craid: "",
  rop: "",
  raid: "",
  pbsid: "",
  pbaid: "",
  pbinvalid: false,
  course: "",
  week: "all",
  file: "",
  page: 1,
  fpage: 1,
  ctab: "materials",
  type: "all",
  q: "",
  pcourse: "all",
  tcourse: "",
  tq: "",
  tshow: "open",
  tview: "list",
  month: "",
  tpage: 1,
  tdetail: "",
  troute: "",
  hroute: "",
  hcourse: "",
  hstatus: "",
  hweek: "",
  hmode: "",
  hq: "",
  hfrom: "",
  hto: "",
  htab: "rounds",
  trash: false,
  hpage: 1,
  hsid: "",
  hquestion: "",
  hfull: false,
  htpage: 1,
};
const views = [
  "study",
  "exams",
  "monitor",
  "today",
  "tasks",
  "courses",
  "processing",
  "practice",
  "report",
  "history",
  "sync",
  "admin",
];
const paths = {
  exams: "/exams",
  monitor: "/courses/monitor",
  today: "/",
  tasks: "/tasks",
  courses: "/courses",
  processing: "/processing",
  practice: "/practice",
  report: "/practice/reports",
  history: "/history",
  sync: "/sync",
  admin: "/admin",
};
const dateValue = (v) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v || "") &&
  !isNaN(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
// An explicit sidebar visit starts at the module's public root. This is
// separate from ordinary links and Back/Forward, which retain their context.
export function moduleRootLocation(view, mode = "recall") {
  return readLocation(locationSearch({ ...locationDefaults, view, mode }));
}
export function readLocation(search, pathname = "") {
  const p = new URLSearchParams(search),
    state = { ...locationDefaults };
  if (views.includes(p.get("view"))) state.view = p.get("view");
  for (const key of ["mid", "intake", "pmid"]) {
    const value = p.get(key);
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value || "",
      )
    )
      state[key] = value;
  }
  // Local upload ids only locate a transient row; they never reach intake APIs.
  const localUpload = p.get("intake") || "";
  if (
    /^local:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      localUpload,
    )
  )
    state.intake = localUpload;
  const path = pathname.replace(/\/$/, "") || "/";
  const mapped = Object.entries(paths).find(
    ([key, value]) => key !== "today" && value === path,
  );
  if (mapped) state.view = mapped[0];
  if (/^\/practice\/(recall|mastery|drill)$/.test(path)) {
    state.view = "practice";
    state.mode = path.endsWith("/drill") ? "drill" : "recall";
  } else if (p.get("mode") === "drill") state.mode = "drill";
  const pentry = p.get("pentry");
  if (pentry && ["initial", "review", "recall"].includes(pentry)) {
    state.pentry = pentry;
  }
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      p.get("raid") || "",
    )
  )
    state.raid = p.get("raid");
  const reportId =
    /^\/practice\/reports\/([^/]+)$/.exec(path)?.[1] || p.get("rroute");
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      reportId || "",
    )
  ) {
    state.rroute = reportId;
    if (path.startsWith("/practice/reports/")) state.view = "report";
  }
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      p.get("psid") || "",
    )
  )
    state.psid = p.get("psid");
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      p.get("rop") || "",
    )
  )
    state.rop = p.get("rop");
  // A rejected reference keeps only an invalid marker, never its raw value.
  // This prevents a broken deep link from turning into another question.
  if (state.mode === "drill") {
    const invalid = p.get("pbinvalid") === "true" || p.get("pbinvalid") === "1";
    const requested = p.has("pbsid") || p.has("pbaid");
    const valid = ["pbsid", "pbaid"].every((key) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        p.get(key) || "",
      ),
    );
    if (!invalid && requested && valid) {
      state.pbsid = p.get("pbsid");
      state.pbaid = p.get("pbaid");
    } else if (invalid || requested) state.pbinvalid = true;
  }
  for (const key of ["course", "pcourse", "hcourse", "tcourse"]) {
    const value = p.get(key);
    if (
      value &&
      (/^(all|[A-Z0-9]{1,16})$/.test(value) ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          value,
        ))
    )
      state[key] = value;
  }
  if (/^[A-Z0-9]{1,16}$/.test(p.get("hroute") || ""))
    state.hroute = p.get("hroute");
  if (/^\/history\/course\/[A-Z0-9]{1,16}$/.test(path)) {
    state.view = "history";
    state.hroute = path.split("/").at(-1);
    state.hcourse = state.hroute;
  } else if (state.hroute) state.hcourse = state.hroute;
  const week = p.get("week");
  if (week && /^(all|Week\d{2}|长期资料)$/.test(week)) state.week = week;
  const file = p.get("file");
  if (
    file &&
    file.length <= 600 &&
    !file.split("/").includes("..") &&
    !/[\x00-\x1f]/.test(file)
  )
    state.file = file;
  for (const key of ["page", "fpage", "tpage", "hpage", "htpage"]) {
    const value = Number(p.get(key));
    if (Number.isSafeInteger(value) && value > 0 && value <= 10000)
      state[key] = value;
  }
  if (fileTypes.includes(p.get("type"))) state.type = p.get("type");
  for (const key of ["q", "tq", "hq"])
    state[key] = (p.get(key) || "").slice(0, key === "hq" ? 160 : 100);
  if (
    ["materials", "tasks", "feedback", "weakness", "practice"].includes(
      p.get("ctab"),
    )
  )
    state.ctab = p.get("ctab");
  if (["open", "done", "all"].includes(p.get("tshow")))
    state.tshow = p.get("tshow");
  if (["list", "board", "calendar"].includes(p.get("tview")))
    state.tview = p.get("tview");
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(p.get("month") || ""))
    state.month = p.get("month");
  if (/^[0-9a-f-]{32,36}$/i.test(p.get("tdetail") || ""))
    state.tdetail = p.get("tdetail");
  if (state.view === "tasks" && validTaskRoute(p.get("troute")))
    state.troute = p.get("troute");
  if (/^\/tasks\/[^/]+$/.test(path) && validTaskRoute(path.split("/").at(-1))) {
    state.view = "tasks";
    state.troute = path.split("/").at(-1);
  }
  if (
    [
      "draft",
      "pending",
      "grading",
      "failed",
      "unimported",
      "imported",
      "no-answer",
    ].includes(p.get("hstatus"))
  )
    state.hstatus = p.get("hstatus");
  if (/^(Week\d{2}|未标注)$/.test(p.get("hweek") || ""))
    state.hweek = p.get("hweek");
  if (p.get("hmode") === "mastery") state.hmode = "recall";
  if (["recall", "drill", "legacy", "understanding"].includes(p.get("hmode")))
    state.hmode = p.get("hmode");
  if (p.get("htab") === "questions") state.htab = "questions";
  for (const key of ["hfrom", "hto"])
    if (dateValue(p.get(key))) state[key] = p.get(key);
  if (dateValue(p.get("crdate"))) state.crdate = p.get("crdate");
  for (const key of ["crsid", "craid"])
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        p.get(key) || "",
      )
    )
      state[key] = p.get(key);
  for (const key of ["hsid", "hquestion"])
    if (/^[A-Za-z0-9_-]{1,120}$/.test(p.get(key) || ""))
      state[key] = p.get(key);
  state.trash = p.get("trash") === "true" || p.get("trash") === "1";
  state.hfull = p.get("hfull") === "true" || p.get("hfull") === "1";
  if (state.view === "practice") state.pmid = state.mid;
  return state;
}
export function locationSearch(state) {
  const p = new URLSearchParams();
  for (const key of Object.keys(locationDefaults))
    if (state[key] !== locationDefaults[key]) p.set(key, String(state[key]));
  return p.size ? "?" + p.toString() : "";
}
export function locationPath(state) {
  return state.view === "report" && state.rroute
    ? "/practice/reports/" + state.rroute
    : state.view === "practice"
      ? "/practice/" + (state.mode === "drill" ? "drill" : "recall")
      : state.view === "tasks" && state.troute
        ? "/tasks/" + state.troute
        : state.view === "history" && state.hroute
          ? "/history/course/" + state.hroute
          : paths[state.view] || "/";
}
const taskLocationKeys = [
  "tcourse",
  "tq",
  "tshow",
  "tview",
  "month",
  "tpage",
  "tdetail",
];
const pageLocationKeys = {
  study: ["view"],
  exams: ["course"],
  monitor: ["course", "mid"],
  today: ["crdate", "crsid", "craid"],
  sync: [],
  admin: [],
  tasks: ["troute", ...taskLocationKeys],
  courses: [
    "course",
    "mid",
    "week",
    "file",
    "page",
    "fpage",
    "ctab",
    "type",
    "q",
  ],
  processing: ["intake"],
  practice: [
    "mode",
    "pentry",
    "pcourse",
    "psid",
    "mid",
    "pbsid",
    "pbaid",
    "pbinvalid",
  ],
  report: ["rroute", "rop", "raid"],
  history: [
    "hroute",
    "hcourse",
    "hstatus",
    "hweek",
    "hmode",
    "hq",
    "hfrom",
    "hto",
    "htab",
    "trash",
    "hpage",
    "hsid",
    "hquestion",
    "hfull",
    "htpage",
  ],
};
function activeLocationKeys(state) {
  if (state.view === "tasks" && state.troute) return ["troute"];
  return [
    ...(pageLocationKeys[state.view] || []),
    ...(state.view === "courses" && state.ctab === "tasks"
      ? taskLocationKeys.filter((key) => key !== "tcourse")
      : []),
  ];
}
// Practice keeps its selected material in pmid. Courses uses mid only when a
// student explicitly opens that material's detail. A module change that does
// not name a material must not reuse the practice selection as an open detail.
export function applyLocationPatch(current, patch) {
  const changingView = patch.view !== undefined && patch.view !== current.view;
  const practiceMaterial =
    current.view === "practice" ? current.mid || current.pmid : current.pmid;
  return readLocation(
    locationSearch({
      ...current,
      ...(changingView && patch.mid === undefined
        ? { mid: patch.view === "practice" ? current.pmid : "" }
        : {}),
      ...(changingView &&
      current.view === "practice" &&
      patch.pmid === undefined
        ? { pmid: practiceMaterial }
        : {}),
      ...patch,
      ...(patch.mode !== undefined &&
      patch.mode !== current.mode &&
      patch.psid === undefined
        ? { psid: "" }
        : {}),
    }),
  );
}
// Keep inactive module filters in browser history state, not in another page's
// shareable link. Course task tabs still include their nested task controls.
export function locationHref(state) {
  const p = new URLSearchParams();
  for (const key of activeLocationKeys(state))
    if (
      key !== "mode" &&
      key !== "hroute" &&
      key !== "troute" &&
      key !== "rroute" &&
      !(state.view === "history" && state.hroute && key === "hcourse") &&
      state[key] !== locationDefaults[key]
    )
      p.set(key, String(state[key]));
  return locationPath(state) + (p.size ? "?" + p.toString() : "");
}
export function restoreLocation(search, pathname = "", saved) {
  const linked = readLocation(search, pathname);
  if (!saved || typeof saved !== "object") return linked;
  const restored = readLocation(
    locationSearch({ ...locationDefaults, ...saved }),
  );
  restored.view = linked.view;
  for (const key of activeLocationKeys(linked)) restored[key] = linked[key];
  if (restored.view === "practice") restored.pmid = restored.mid;
  return restored;
}
function validTaskRoute(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{1,120}$/.test(value) &&
    value !== "." &&
    value !== ".."
  );
}
export function taskRouteId(task) {
  const canonical = (value) =>
    typeof value === "string" &&
    /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
      value,
    )
      ? value.replaceAll("-", "").toLowerCase()
      : "";
  for (const value of [task?.pageId, task?.notionPageId]) {
    const id = canonical(value);
    if (id) return id;
  }
  try {
    const url = new URL(task?.notion || "");
    if (url.protocol === "https:" && !url.username && !url.password) {
      const last = url.pathname.split("/").filter(Boolean).at(-1) || "",
        id =
          canonical(last) ||
          last.match(/(?:^|[^a-f0-9])([a-f0-9]{32})$/i)?.[1].toLowerCase();
      if (id) return id;
    }
  } catch {}
  return validTaskRoute(task?.id) ? task.id : "";
}
export const fileTypes = [
  "lecture",
  "revision",
  "transcript",
  "seminar",
  "tutorial",
  "reading",
  "course-guide",
  "coursework-brief",
  "rubric",
  "my-notes",
  "recall",
  "quiz",
  "draft",
  "feedback",
  "exam",
  "formula-sheet",
  "other",
];
export function studyFileType(name) {
  const stem = name
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .replace(/^week\d+-/, "");
  return (
    fileTypes.find((type) => stem === type || stem.startsWith(type + "-")) ||
    "other"
  );
}
export function filterStudyFiles(
  files,
  { week = "all", type = "all", q = "" },
) {
  const words = q.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return files.filter(
    (f) =>
      (week === "all" || f.week === week) &&
      (type === "all" || studyFileType(f.name) === type) &&
      words.every((w) => f.name.toLocaleLowerCase().includes(w)),
  );
}
export function clampPage(page, count) {
  return Math.min(
    Math.max(Number.isSafeInteger(page) ? page : 1, 1),
    Math.max(count, 1),
  );
}
export const SYNC_TIMEOUT_MS = 20 * 60 * 1000;
export function convergeSync(server, optimistic) {
  if (!optimistic) return server || null;
  // Same run: its server completion and progress take precedence. Older reads
  // cannot erase a just-started run; a later server run always replaces it.
  return server?.firedAt && server.firedAt >= optimistic.firedAt
    ? server
    : optimistic;
}
export function syncState(sync, now = Date.now()) {
  const fired = Date.parse(sync?.firedAt || ""),
    finished = Date.parse(sync?.finishedAt || "");
  if (!Number.isFinite(fired)) return "idle";
  if (Number.isFinite(finished) && finished >= fired) return "done";
  return Math.max(0, now - fired) < SYNC_TIMEOUT_MS ? "running" : "timeout";
}
export function parseDue(due) {
  if (!due) return Infinity;
  const s = due.length === 10 ? `${due} 23:59` : due;
  const iso = s.includes("T") ? s : s.replace(" ", "T") + ":00+08:00";
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : Infinity;
}
export function deadlineFocus(tasks, end, now) {
  const mandatory = tasks
    .filter((t) => !t.completed && !t.optional && !t.webChecked)
    .slice()
    .sort((a, b) => parseDue(a.due) - parseDue(b.due));
  const nearest = mandatory[0],
    overdue = mandatory.find((t) => parseDue(t.due) < now);
  return {
    nearest,
    overdue,
    within48h:
      !!nearest &&
      parseDue(nearest.due) >= now &&
      parseDue(nearest.due) - now <= 48 * 60 * 60 * 1000,
    week: mandatory.filter((t) => t.due && t.due.slice(0, 10) <= end),
  };
}
// Drafts remain owned by their editor. Completed answers are immutable, while
// their separate review/import metadata can advance without a session timestamp.
export function convergeSessionReview(local, server) {
  if (
    !local?.id ||
    local.status !== "awaiting-review" ||
    server?.id !== local.id ||
    server.status !== "awaiting-review" ||
    !server.review
  )
    return local;
  const previous = local.review,
    next = server.review;
  if (previous?.importedAt && !next.importedAt) return local;
  const time = (r) =>
    Math.max(
      0,
      ...["startedAt", "gradedAt", "importedAt"].map(
        (k) => Date.parse(r?.[k] || "") || 0,
      ),
    );
  const oldTime = time(previous),
    newTime = time(next),
    phase = { grading: 1, failed: 2, graded: 3 };
  if (
    newTime < oldTime ||
    (newTime === oldTime &&
      (phase[next.status] || 0) < (phase[previous?.status] || 0))
  )
    return local;
  return JSON.stringify(previous) === JSON.stringify(next)
    ? local
    : { ...local, review: next };
}
