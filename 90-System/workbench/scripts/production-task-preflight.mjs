// Production task compatibility and preservation proof. Only fixed SELECTs
// reach D1; private rows stay in memory and never appear in the returned proof.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

const queryUrl =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const selections = {
  personal: {
    sql: "SELECT id,payload FROM workbench_snapshot WHERE id=?",
    params: ["personal"],
  },
  task_cache: {
    sql: "SELECT page_id,version,observed_at,content_hash,payload FROM task_cache",
    params: [],
    optional: true,
  },
  task_operations: {
    sql: "SELECT op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at,next_attempt_at,attempts,error,conflict,result_page_id FROM task_operations",
    params: [],
    optional: true,
  },
  task_checks: {
    sql: "SELECT page_id,task_id,title,notion,checked_at,synced_at FROM task_checks",
    params: [],
    optional: true,
  },
  account_task_content: {
    sql: "SELECT owner_id,task_key,read_at,edited_at,payload FROM account_task_content",
    params: [],
    optional: true,
  },
  task_sync_state: {
    sql: "SELECT id,payload FROM task_sync_state",
    params: [],
    optional: true,
  },
  task_versions: {
    sql: "SELECT page_id,version,payload FROM task_versions",
    params: [],
    optional: true,
  },
  site_tasks: {
    sql: "SELECT id,payload FROM workbench_snapshot WHERE id LIKE ?",
    params: ["site-tasks:%"],
  },
  site_task_receipts: {
    sql: "SELECT id,payload FROM workbench_snapshot WHERE id LIKE ?",
    params: ["site-task-op:%"],
  },
};
const tableNames = Object.keys(selections);
const viewKeys = [
  "tasks",
  "completed",
  "saved",
  "legacyPending",
  "mapped",
  "unmapped",
];
const scope = { ownerId: "legacy:admin", source: "legacy-admin" };
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function stop(reason) {
  throw new Error("Production task check stopped: " + reason);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}
function fingerprint(rows) {
  return createHash("sha256")
    .update(
      JSON.stringify(rows.map((row) => JSON.stringify(canonical(row))).sort()),
    )
    .digest("hex");
}
function missingTable(data, table) {
  const errors =
    data?.success === false && Array.isArray(data.errors)
      ? data.errors
      : data?.success === true &&
          Array.isArray(data.result) &&
          data.result.length === 1 &&
          data.result[0]?.success === false
        ? [{ message: data.result[0]?.error }]
        : [];
  return (
    errors.length === 1 &&
    typeof errors[0]?.message === "string" &&
    new RegExp(
      "^(?:D1_ERROR:\\s*)?no such table:\\s*(?:main\\.)?" +
        table +
        "(?:\\s*:\\s*SQLITE_ERROR)?\\s*$",
      "i",
    ).test(errors[0].message)
  );
}
async function select(name, token, fetchImpl) {
  const selection = selections[name],
    controller = new AbortController();
  let timer;
  try {
    const { response, data } = await Promise.race([
      (async () => {
        const response = await fetchImpl(queryUrl, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            sql: selection.sql,
            params: selection.params,
          }),
        });
        return { response, data: await response.json() };
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("D1 read timeout"));
        }, 15000);
      }),
    ]);
    if (
      selection.optional &&
      [200, 400].includes(response.status) &&
      missingTable(data, name)
    )
      return { present: false, rows: [] };
    if (
      response.ok !== true ||
      !record(data) ||
      data.success !== true ||
      !Array.isArray(data.result) ||
      data.result.length !== 1 ||
      data.result[0]?.success !== true ||
      !Array.isArray(data.result[0]?.results) ||
      !data.result[0].results.every(record)
    )
      stop("D1 SELECT was not confirmed");
    return { present: true, rows: data.result[0].results };
  } catch {
    // Response bodies, database error text and credentials never enter errors.
    stop("D1 SELECT failed for " + name);
  } finally {
    clearTimeout(timer);
  }
}

// Exported for synthetic mutation-denial tests. The only adapter consumed by
// the real service has no writer, transaction, external fetch or fallback.
export function createProductionTaskReadOnlyDatabase(tables) {
  const denied = () => stop("read-only adapter rejected an operation");
  const queries = new Map([
    ["SELECT payload FROM workbench_snapshot WHERE id=?", "row"],
    ["SELECT payload FROM task_cache", "cache"],
    [
      "SELECT op_id,entity_id,kind,base,patch,result_page_id FROM task_operations WHERE status!='confirmed'",
      "operations",
    ],
    ["SELECT page_id FROM task_checks WHERE synced_at IS NULL", "checks"],
  ]);
  const copy = (rows) => structuredClone(rows);
  return {
    prepare(sql) {
      const kind = queries.get(sql);
      if (!kind) return denied();
      let values = [];
      const statement = {
        bind(...params) {
          if (
            kind !== "row" ||
            params.length !== 1 ||
            typeof params[0] !== "string"
          )
            return denied();
          values = params;
          return statement;
        },
        async first() {
          if (kind !== "row" || values.length !== 1) return denied();
          const rows = [
            ...tables.site_tasks,
            ...tables.site_task_receipts,
          ].filter((row) => row.id === values[0]);
          if (rows.length > 1) return denied();
          return rows.length ? copy(rows)[0] : null;
        },
        async all() {
          if (values.length || kind === "row") return denied();
          const rows =
            kind === "cache"
              ? tables.task_cache
              : kind === "operations"
                ? tables.task_operations.filter(
                    (row) => row.status !== "confirmed",
                  )
                : tables.task_checks.filter((row) => row.synced_at === null);
          return { success: true, results: copy(rows) };
        },
        run: denied,
        raw: denied,
      };
      return statement;
    },
    batch: denied,
    exec: denied,
  };
}
let servicePromise;
async function taskService() {
  servicePromise ??= (async () => {
    const { build } = await import("esbuild"),
      output = await build({
        stdin: {
          contents:
            'export { overlaySiteTasks } from "./cloud/site-tasks.ts"; export { taskKey } from "./cloud/task-details.ts";',
          resolveDir: fileURLToPath(new URL("../", import.meta.url)),
          loader: "ts",
        },
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        write: false,
        logLevel: "silent",
      });
    return import(
      "data:text/javascript;base64," +
        Buffer.from(output.outputFiles[0].contents).toString("base64")
    );
  })();
  return servicePromise;
}

export async function readProductionTaskState({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (
    typeof env?.CLOUDFLARE_API_TOKEN !== "string" ||
    !env.CLOUDFLARE_API_TOKEN.trim()
  )
    stop("existing Cloudflare token is unavailable");
  if (typeof fetchImpl !== "function") stop("D1 reader is unavailable");
  const rows = {},
    tables = {};
  for (const name of tableNames) {
    const selected = await select(name, env.CLOUDFLARE_API_TOKEN, fetchImpl);
    rows[name] = selected.rows;
    tables[name] = {
      present: selected.present,
      count: selected.rows.length,
      sha256: fingerprint(selected.rows),
    };
  }
  try {
    if (
      rows.personal.length !== 1 ||
      rows.personal[0].id !== "personal" ||
      typeof rows.personal[0].payload !== "string"
    )
      stop("personal task snapshot is unavailable");
    const data = JSON.parse(rows.personal[0].payload);
    if (
      !record(data) ||
      !Array.isArray(data.tasks) ||
      !Array.isArray(data.courses) ||
      !data.courses.every(
        (course) => record(course) && typeof course.id === "string",
      )
    )
      stop("personal task snapshot is invalid");
    const { overlaySiteTasks, taskKey } = await taskService();
    await overlaySiteTasks(
      { DB: createProductionTaskReadOnlyDatabase(rows) },
      data,
      scope,
    );
    const keys = data.tasks.map(taskKey),
      courseIds = new Set(data.courses.map((course) => course.id));
    if (
      data.taskSync?.authority !== "website" ||
      !Number.isSafeInteger(data.taskSync.legacyPending) ||
      keys.some((key) => !key) ||
      new Set(keys).size !== keys.length ||
      data.tasks.some(
        (task) =>
          typeof task.title !== "string" ||
          typeof task.completed !== "boolean" ||
          typeof task.version !== "string" ||
          !/^(?:site-legacy:[a-f0-9]{64}|site:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(
            task.version,
          ) ||
          !Array.isArray(task.courseIds) ||
          !task.courseIds.every((id) => typeof id === "string") ||
          !Array.isArray(task.courses) ||
          task.courses.some((id) => !courseIds.has(id)) ||
          !isDeepStrictEqual(
            task.courses,
            task.courseIds.filter((id) => courseIds.has(id)),
          ) ||
          task.courseMapping !==
            (task.courses.length === task.courseIds.length
              ? "website"
              : "unmapped") ||
          task.course !== (task.courses.length === 1 ? task.courses[0] : null),
      )
    )
      stop("website task compatibility was not confirmed");
    return {
      version: 1,
      tables,
      view: {
        tasks: data.tasks.length,
        completed: data.tasks.filter((task) => task.completed).length,
        saved: data.tasks.filter((task) => task.syncStatus === "saved").length,
        legacyPending: data.taskSync.legacyPending,
        mapped: data.tasks.filter((task) => task.courseMapping === "website")
          .length,
        unmapped: data.tasks.filter((task) => task.courseMapping === "unmapped")
          .length,
      },
    };
  } catch {
    stop("website task compatibility failed");
  }
}
function exactKeys(value, expected) {
  return (
    record(value) &&
    isDeepStrictEqual(Object.keys(value).sort(), [...expected].sort())
  );
}
function validateProof(proof) {
  if (
    !exactKeys(proof, ["version", "tables", "view"]) ||
    proof.version !== 1 ||
    !exactKeys(proof.tables, tableNames) ||
    !exactKeys(proof.view, viewKeys) ||
    viewKeys.some(
      (key) => !Number.isSafeInteger(proof.view[key]) || proof.view[key] < 0,
    ) ||
    proof.view.completed > proof.view.tasks ||
    proof.view.saved > proof.view.tasks ||
    proof.view.mapped + proof.view.unmapped !== proof.view.tasks ||
    tableNames.some((name) => {
      const table = proof.tables[name];
      return (
        !exactKeys(table, ["present", "count", "sha256"]) ||
        typeof table.present !== "boolean" ||
        (!selections[name].optional && !table.present) ||
        !Number.isSafeInteger(table.count) ||
        table.count < 0 ||
        (!table.present && table.count !== 0) ||
        !/^[a-f0-9]{64}$/.test(table.sha256 || "")
      );
    })
  )
    stop("saved task proof is incomplete or inconsistent");
}
export function assertProductionTaskStateUnchanged(before, after) {
  validateProof(before);
  validateProof(after);
  if (!isDeepStrictEqual(before, after))
    stop("production task sources changed");
  return true;
}
