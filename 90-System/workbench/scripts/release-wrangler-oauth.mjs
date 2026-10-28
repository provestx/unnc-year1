// Existing Wrangler OAuth stays inside the official CLI. No token extraction,
// login command, credential environment variable or application-account writes.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  accountId,
  databaseId,
  workerName,
  releaseConfig,
  ReleaseOperationError,
} from "./release-backup.mjs";
import {
  readActiveVersion,
  serializeRetained,
} from "./release-retained-upload.mjs";
import {
  bindingDeclarations,
  candidateConfiguration,
} from "./release-candidate-config.mjs";

const workerRoute = `/workers/scripts/${workerName}`;
const versionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const schemaQuery =
  "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('study_writer_lease','task_sync_state') ORDER BY name";
const allowedSql = new Set([
  schemaQuery,
  "SELECT owner,expires_at FROM study_writer_lease WHERE id=?",
  "CREATE TABLE IF NOT EXISTS study_writer_lease (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)",
  "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=? OR study_writer_lease.owner=excluded.owner",
  "UPDATE study_writer_lease SET expires_at=? WHERE id=? AND owner=? AND expires_at>?",
  "DELETE FROM study_writer_lease WHERE id=? AND owner=?",
  "SELECT payload FROM task_sync_state WHERE id=?",
  "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
  "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
]);

export function releaseSql(sql, params = []) {
  if (!allowedSql.has(sql) || sql.split("?").length !== params.length + 1)
    throw Error("Only existing release and lease queries are allowed");
  if (
    sql !== schemaQuery &&
    sql.includes("task_sync_state") &&
    !["site:maintenance", "release:emergency-1.0"].includes(params[0])
  )
    throw Error("Only existing release settings may be accessed");
  if (
    sql.includes("study_writer_lease") &&
    sql !== schemaQuery &&
    !sql.startsWith("CREATE TABLE") &&
    !params.includes("study")
  )
    throw Error("Only the existing shared study lease may be accessed");
  let index = 0;
  return sql.replace(/\?/g, () => {
    const value = params[index++];
    if (typeof value === "number" && Number.isSafeInteger(value))
      return String(value);
    if (typeof value === "string" && !value.includes("\0"))
      return "'" + value.replaceAll("'", "''") + "'";
    throw Error("Unsupported release SQL parameter");
  });
}

export function createWranglerOAuthTransport({
  source,
  directory,
  execute = promisify(execFile),
  wranglerPath = path.join(source, "node_modules/wrangler/bin/wrangler.js"),
}) {
  directory = path.resolve(directory);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077)
    throw Error("Wrangler release state must be a private real directory");
  const config = releaseConfig(directory);
  const env = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "USER",
      "LOGNAME",
      "TMPDIR",
      "TMP",
      "TEMP",
      "SYSTEMROOT",
      "WINDIR",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "NO_PROXY",
      "NODE_EXTRA_CA_CERTS",
      "NODE_USE_ENV_PROXY",
    ]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  Object.assign(env, {
    CI: "true",
    CLOUDFLARE_ACCOUNT_ID: accountId,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_SEND_ERROR_REPORTS: "false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
  });
  const run = async (args, _execute, extraEnv) => {
    const readOnly =
      (args[0] === "deployments" && args[1] === "status") ||
      (args[0] === "versions" && args[1] === "view") ||
      (args[0] === "d1" &&
        (args[1] === "info" ||
          (args[1] === "time-travel" && args[2] === "info") ||
          (args[1] === "execute" &&
            args.includes("--command") &&
            /^SELECT\s/i.test(args[args.indexOf("--command") + 1] ?? ""))));
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await execute(process.execPath, [wranglerPath, ...args], {
          cwd: source,
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
          timeout: 300000,
          env: { ...env, ...extraEnv },
        });
      } catch (error) {
        const transient =
          ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND"].includes(error.code) ||
          /fetch failed|\bEOF\b|TLS handshake timeout|ECONNRESET|ETIMEDOUT|socket.*disconnect/i.test(
            String(error.stderr ?? "") + String(error.stdout ?? ""),
          );
        if (readOnly && transient && attempt < 3) {
          await new Promise((resolve) =>
            setTimeout(resolve, 500 * (attempt + 1)),
          );
          continue;
        }
        // CLI diagnostics can contain private SQL or binding values.
        throw new ReleaseOperationError(
          `Wrangler ${args.slice(0, 2).join(" ")} failed (${typeof error.code === "number" ? `exit ${error.code}` : "command error"}); private output suppressed`,
        );
      }
    }
  };
  const json = async (args) => {
    const result = await run([
      ...args,
      "--config",
      config,
      "--env-file",
      "/dev/null",
      "--json",
    ]);
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw Error("Wrangler returned an unconfirmed JSON result");
    }
  };
  const read = async (route) => {
    if (route === `${workerRoute}/deployments`)
      return { deployments: [await json(["deployments", "status"])] };
    const id = route.startsWith(`${workerRoute}/versions/`)
      ? route.slice(`${workerRoute}/versions/`.length)
      : null;
    if (id && versionId.test(id)) return json(["versions", "view", id]);
    if (route === `/d1/database/${databaseId}/time_travel/bookmark`)
      return json(["d1", "time-travel", "info", "DB"]);
    throw Error("Unsupported Wrangler release read route");
  };
  let schemaConfirmed = false;
  const query = async (sql, params = []) => {
    const command = releaseSql(sql, params);
    if (!schemaConfirmed && sql !== schemaQuery && !sql.startsWith("SELECT "))
      throw Error("Existing release schema must be confirmed before any write");
    let result;
    try {
      result = await json([
        "d1",
        "execute",
        "DB",
        "--remote",
        "--command",
        command,
        "--yes",
      ]);
    } catch (error) {
      // A lost CLI reply is not a failed write. Read the exact operational
      // postcondition; never repeat a write, upload or traffic selection here.
      let confirmed = false;
      if (sql.startsWith("CREATE TABLE IF NOT EXISTS study_writer_lease")) {
        const r = await query(schemaQuery);
        confirmed = r.results.some((x) => x.name === "study_writer_lease");
      } else if (sql.startsWith("INSERT INTO task_sync_state")) {
        const r = await query(
          "SELECT payload FROM task_sync_state WHERE id=?",
          [params[0]],
        );
        confirmed = r.results?.[0]?.payload === params[1];
      } else if (
        !sql.startsWith("SELECT ") &&
        sql.includes("study_writer_lease")
      ) {
        const r = await query(
          "SELECT owner,expires_at FROM study_writer_lease WHERE id=?",
          ["study"],
        );
        const row = r.results?.[0];
        if (sql.startsWith("DELETE ")) confirmed = row?.owner !== params[1];
        if (sql.startsWith("UPDATE "))
          confirmed = row?.owner === params[2] && row.expires_at >= params[0];
        if (sql.startsWith("INSERT "))
          confirmed = row?.owner === params[1] && row.expires_at >= params[2];
      }
      if (confirmed)
        return { success: true, results: [], reconciledByRead: true };
      throw error;
    }
    if (
      !Array.isArray(result) ||
      result.length !== 1 ||
      result[0].success !== true
    )
      throw Error("Wrangler D1 result was not confirmed");
    return result[0];
  };
  const readCandidate = (id) => {
    if (!versionId.test(id)) throw Error("Invalid candidate version ID");
    return read(`${workerRoute}/versions/${id}`);
  };
  const readActive = () => readActiveVersion(read);
  const preflight = async () => {
    const db = await json(["d1", "info", "DB"]);
    if (db.uuid !== databaseId || db.name !== "unncstudy-personal")
      throw Error("Wrangler resolved a different production database");
    const tables = await query(schemaQuery);
    if (
      JSON.stringify(tables.results?.map((row) => row.name)) !==
      JSON.stringify(["study_writer_lease", "task_sync_state"])
    )
      throw Error("Existing release tables missing; no migration is permitted");
    const active = await readActive();
    const dbBinding = active.version.resources.bindings.find(
      (row) => row.name === "DB",
    );
    if (
      dbBinding?.type !== "d1" ||
      ![dbBinding.database_id, dbBinding.id].includes(databaseId)
    )
      throw Error(
        "Active Worker database binding differs from the fixed target",
      );
    schemaConfirmed = true;
    return {
      accountId,
      workerName,
      databaseId,
      versionId: active.id,
      sourceMessage: active.version.annotations?.["workers/message"] ?? null,
      authentication: "existing-wrangler-oauth",
      migrations: "not-run",
    };
  };
  const prepareUpload = async ({ active, sha }) => {
    // Reuse the existing offline serializer and all asset-retention checks.
    // The native CLI sends this exact metadata using its own OAuth session.
    const configPath = path.resolve(source, "dist/server/wrangler.json");
    const multipart = await serializeRetained({ active, sha, configPath });
    const form = await new Response(multipart.bytes, {
      headers: { "Content-Type": multipart.contentType },
    }).formData();
    const metadata = JSON.parse(form.get("metadata"));
    const local = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (
      local.assets ||
      local.migrations ||
      local.build ||
      local.containers ||
      metadata.migrations ||
      metadata.keep_assets !== true ||
      metadata.assets?.config?.run_worker_first !== true ||
      JSON.stringify(metadata.bindings) !==
        JSON.stringify(bindingDeclarations(active.version.resources.bindings))
    )
      throw Error("Native upload would change asset or binding retention");
    local.unsafe.metadata = metadata;
    fs.writeFileSync(configPath, JSON.stringify(local), { mode: 0o600 });
    // Confirm the native CLI serializes exactly the previously checked payload
    // before giving its authenticated invocation permission to upload anything.
    const dry = fs.mkdtempSync(path.join(directory, "serialize-"));
    try {
      const outfile = path.join(dry, "upload.multipart");
      const home = path.join(dry, "home");
      fs.mkdirSync(home, { mode: 0o700 });
      await run(
        [
          "versions",
          "upload",
          "--dry-run",
          "--config",
          configPath,
          "--env-file",
          "/dev/null",
          "--upload-source-maps=false",
          "--outdir",
          path.join(dry, "bundle"),
          "--outfile",
          outfile,
        ],
        undefined,
        {
          HOME: home,
          XDG_CONFIG_HOME: home,
          WRANGLER_REGISTRY_PATH: home,
          MINIFLARE_REGISTRY_PATH: home,
        },
      );
      const bytes = fs.readFileSync(outfile);
      const boundary = bytes
        .subarray(0, 160)
        .toString("latin1")
        .match(/^--([^\r\n]+)\r\n/)?.[1];
      if (!boundary) throw Error("Native dry-run multipart boundary missing");
      const actual = await new Response(bytes, {
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
        },
      }).formData();
      const fingerprint = async (data) => {
        const entries = [];
        for (const [name, value] of data)
          entries.push([
            name,
            typeof value === "string"
              ? value
              : createHash("sha256")
                  .update(Buffer.from(await value.arrayBuffer()))
                  .digest("hex"),
          ]);
        return JSON.stringify(entries.sort(([a], [b]) => a.localeCompare(b)));
      };
      if ((await fingerprint(form)) !== (await fingerprint(actual)))
        throw Error("Native upload differs from the checked retained payload");
    } finally {
      fs.rmSync(dry, { recursive: true, force: true });
    }
    return configPath;
  };
  const upload = async ({ active, sha, onUploadStarted, onUploaded }) => {
    const configPath = await prepareUpload({ active, sha });
    const output = path.join(directory, `upload-${randomUUID()}.ndjson`);
    fs.writeFileSync(output, "", { flag: "wx", mode: 0o600 });
    await onUploadStarted();
    // Never repeat this upload at application level after failure or a lost ID.
    await run(
      [
        "versions",
        "upload",
        "--config",
        configPath,
        "--env-file",
        "/dev/null",
        "--upload-source-maps=false",
        "--message",
        `UNNC Study 1.1 ${sha}`,
        "--tag",
        sha.slice(0, 12),
      ],
      undefined,
      { WRANGLER_OUTPUT_FILE_PATH: output },
    );
    const entries = fs
      .readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
    const record = entries.filter((entry) => entry.type === "version-upload");
    if (
      record.length !== 1 ||
      record[0].worker_name !== workerName ||
      record[0].worker_name_overridden !== false ||
      !versionId.test(record[0].version_id)
    )
      throw Error(
        "Native upload ID is unconfirmed; inspect saved upload state before retry",
      );
    const id = record[0].version_id;
    await onUploaded(id);
    const candidate = await readCandidate(id);
    if (
      candidate.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}` ||
      !candidateConfiguration(active.version, candidate).valid
    )
      throw Error(
        "Native candidate source or retained configuration did not read back",
      );
    return id;
  };
  const select = async (id, selectedConfig) => {
    if (!versionId.test(id)) throw Error("Invalid selected version ID");
    await run([
      "versions",
      "deploy",
      `${id}@100%`,
      "--config",
      selectedConfig,
      "--env-file",
      "/dev/null",
      "--yes",
    ]);
  };
  return {
    query,
    read,
    run,
    preflight,
    prepareUpload,
    publication: { query, readActive, readCandidate, upload, select },
  };
}
