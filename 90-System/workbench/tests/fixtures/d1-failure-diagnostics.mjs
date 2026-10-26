// Opt-in observations for disposable tests only. No values or SQL text leave
// this helper, and failed original operations retain the same rejection.
import { createHash } from "node:crypto";

// Automatic observation is confined to Node's test child on GitHub Actions.
const enabled = () =>
  process.env.TEST_D1_DIAGNOSTICS === "1" ||
  (Boolean(process.env.NODE_TEST_CONTEXT) &&
    process.env.GITHUB_ACTIONS === "true");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const code = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)
    ? value
    : undefined;
const message = (value) =>
  String(value ?? "")
    .replace(/\b(?:https?|wss?):\/\/[^\s<>"'`]+/gi, "[URL redacted]")
    .replace(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
      "[literal redacted]",
    )
    .replace(
      /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi,
      "[UUID redacted]",
    )
    .replace(
      /\b(?:Bearer\s+|(?:token|password|secret|authorization|cookie|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi,
      "[credential redacted]",
    )
    .replace(
      /\b(?:v2\.[a-f0-9]{16,}|sk-[A-Za-z0-9_-]{8,})\b/gi,
      "[token redacted]",
    )
    .replace(/\b[A-Za-z0-9_+/=-]{24,}\b/g, "[long value redacted]")
    .replace(
      /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|REPLACE)\b[\s\S]*/gi,
      "[SQL redacted]",
    )
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 400);

export function safeDiagnosticError(error, depth = 0) {
  return {
    name: code(error?.name) ?? "Error",
    message: message(error?.message),
    ...(code(error?.code) ? { code: code(error.code) } : {}),
    ...(depth < 2 && error?.cause
      ? { cause: safeDiagnosticError(error.cause, depth + 1) }
      : {}),
  };
}
const emit = (record) =>
  process.stderr.write("TEST_D1_DIAGNOSTIC " + JSON.stringify(record) + "\n");
const sqlInfo = (sql) => ({
  kind:
    String(sql)
      .replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, " ")
      .trim()
      .match(
        /^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|REPLACE)\b/i,
      )?.[1]
      .toUpperCase() ?? "OTHER",
  sha256: digest(String(sql)),
});

export function observeD1Failures(db, { inPlace = false } = {}) {
  if (!enabled()) return db;
  const original = Object.fromEntries(
    ["prepare", "batch", "exec"].map((key) => [key, db[key].bind(db)]),
  );
  const originals = new WeakMap();
  const statements = new WeakMap();
  const observe = (stage, sql, operation) => {
    const fail = (error) => {
      try {
        emit({ stage, sql, error: safeDiagnosticError(error) });
      } catch {
        // Diagnostic serialization/output must not replace the original error.
      }
      throw error;
    };
    let result;
    try {
      result = operation();
    } catch (error) {
      return fail(error);
    }
    return ["run", "all", "first", "raw", "batch", "exec"].includes(stage)
      ? Promise.resolve(result).catch(fail)
      : result;
  };
  const wrap = (statement, sql) => {
    const wrapped = new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...values) =>
            wrap(
              observe("bind", sql, () => target.bind(...values)),
              sql,
            );
        if (["run", "all", "first", "raw"].includes(key))
          return (...args) => observe(key, sql, () => target[key](...args));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    originals.set(wrapped, statement);
    statements.set(wrapped, sql);
    return wrapped;
  };
  const methods = {
    prepare(sql) {
      const info = sqlInfo(sql);
      return wrap(
        observe("prepare", info, () => original.prepare(sql)),
        info,
      );
    },
    batch(items) {
      const infos = items.map(
        (item) => statements.get(item) ?? { kind: "UNKNOWN" },
      );
      return observe(
        "batch",
        {
          count: infos.length,
          sha256: digest(JSON.stringify(infos)),
          statements: infos.slice(0, 16),
        },
        () => original.batch(items.map((item) => originals.get(item) ?? item)),
      );
    },
    exec(sql) {
      return observe("exec", sqlInfo(sql), () => original.exec(sql));
    },
  };
  if (inPlace) return Object.assign(db, methods);
  return new Proxy(db, {
    get(target, key) {
      if (Object.hasOwn(methods, key)) return methods[key];
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export async function recordD1Catalog(db, stage) {
  if (!enabled()) return;
  const rows = (
    await db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') ORDER BY type,name",
      )
      .all()
  ).results;
  const normalized = rows.map(({ type, name, tbl_name, sql }) => ({
    type,
    name,
    tbl_name,
    sql: sql === null ? null : sql.replace(/\s+/g, " ").trim(),
  }));
  emit({
    stage,
    catalogSha256: digest(JSON.stringify(normalized)),
    tables: rows.filter((row) => row.type === "table").length,
    indexes: rows.filter((row) => row.type === "index").length,
    views: rows.filter((row) => row.type === "view").length,
    triggers: rows.filter((row) => row.type === "trigger").length,
  });
}

export function settledUploadDiagnostic(results) {
  if (!enabled()) return undefined;
  return JSON.stringify({
    stage: "concurrent_upload_settled",
    rejections: results.flatMap((result, index) => {
      if (result.status !== "rejected") return [];
      const error = result.reason;
      return [
        {
          index,
          status: Number.isInteger(error?.status) ? error.status : undefined,
          code: code(error?.code),
          retryable:
            typeof error?.retryable === "boolean" ? error.retryable : undefined,
          diagnostic: {
            stage: code(error?.diagnostic?.stage),
            reason: code(error?.diagnostic?.reason),
          },
          error: safeDiagnosticError(error),
        },
      ];
    }),
  });
}

export async function recordUnexpectedNameResponse(response) {
  if (!enabled() || response.status !== 503) return;
  let envelope;
  try {
    const value = await response.clone().json();
    envelope = {
      contractVersion: code(value?.contractVersion),
      error: {
        code: code(value?.error?.code),
        retryable:
          typeof value?.error?.retryable === "boolean"
            ? value.error.retryable
            : undefined,
      },
    };
  } catch (error) {
    envelope = { parseError: safeDiagnosticError(error) };
  }
  emit({
    stage: "POST_materials_name_response",
    status: response.status,
    envelope,
  });
}
