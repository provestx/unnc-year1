// Registers only the one reviewed command. All content mutation is performed
// by the existing Worker with the documented native D1 batch transaction API.
import { pathToFileURL } from "node:url";
import {
  fixedErasure,
  fixedErasureSetup,
  fixedErasureSchemaQuery,
  fixedErasureCommandQuery,
  fixedErasureCommandInsert,
  verifyFixedErasureSetup,
} from "../cloud/learning/fixed-erasure.ts";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query";
const setup = fixedErasureSetup.map((sql) =>
  sql.replace(/^CREATE (TABLE|TRIGGER) /, "CREATE $1 IF NOT EXISTS "),
);
const allowed = new Set([
  fixedErasureSchemaQuery,
  fixedErasureCommandQuery,
  fixedErasureCommandInsert,
  ...setup,
]);
const fail = (code) => {
  throw Object.assign(new Error(code), { safeCode: code });
};
export async function fixedErasureCommand({
  env = process.env,
  request = fetch,
  now = () => new Date().toISOString(),
} = {}) {
  if (
    env.FIXED_ERASURE_APPLY !== "true" &&
    env.FIXED_ERASURE_VERIFY_ONLY !== "true"
  )
    return {
      status: "prepared",
      manifestSha256: fixedErasure.manifestSha256,
      mutationsRun: false,
    };
  try {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_REF !== "refs/heads/main" ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") ||
      env.EXPECTED_SHA !== env.GITHUB_SHA ||
      env.ERASURE_MANIFEST_SHA !== fixedErasure.manifestSha256 ||
      !env.CLOUDFLARE_API_TOKEN
    )
      fail("ERASURE_RUNNER_CONTEXT_REQUIRED");
    async function bounded(response) {
      if (
        !(response instanceof Response) ||
        !response.ok ||
        response.redirected ||
        !/^application\/json(?:\s*;|$)/i.test(
          response.headers.get("content-type") ?? "",
        )
      )
        fail("ERASURE_TRANSPORT_UNAVAILABLE");
      const reader = response.body?.getReader();
      if (!reader) fail("ERASURE_TRANSPORT_UNAVAILABLE");
      let size = 0;
      const chunks = [];
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 131072) fail("ERASURE_RESPONSE_TOO_LARGE");
          chunks.push(part.value);
        }
        return JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(chunks, size),
          ),
        );
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    const version = await bounded(
      await request("https://unncstudy.online/api/public/app-version", {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      }),
    );
    if (version.commit !== env.GITHUB_SHA) fail("ERASURE_SUPPORT_NOT_DEPLOYED");
    async function query(sql, params = []) {
      if (!allowed.has(sql)) fail("ERASURE_QUERY_NOT_FIXED");
      const body = await bounded(
        await request(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: {
            Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ sql, params }),
        }),
      );
      if (
        body?.success !== true ||
        !Array.isArray(body.result) ||
        body.result.length !== 1 ||
        body.result[0]?.success !== true ||
        !Array.isArray(body.result[0].results)
      )
        fail("ERASURE_QUERY_UNCONFIRMED");
      if (
        sql.startsWith("SELECT ") &&
        (body.result[0].meta?.rows_written !== 0 ||
          body.result[0].meta?.changed_db !== false)
      )
        fail("ERASURE_READ_ONLY_UNCONFIRMED");
      return body.result[0];
    }
    const read = async () => {
      const result = await query(fixedErasureCommandQuery, [
        fixedErasure.manifestSha256,
        fixedErasure.ownerId,
      ]);
      if (result.results.length > 1) fail("ERASURE_COMMAND_UNCONFIRMED");
      const row = result.results[0];
      if (
        row &&
        (row.manifest_sha !== fixedErasure.manifestSha256 ||
          row.owner_id !== fixedErasure.ownerId ||
          row.source_sha !== env.GITHUB_SHA ||
          !["approved", "complete"].includes(row.state))
      )
        fail("ERASURE_COMMAND_UNCONFIRMED");
      if (
        row?.state === "approved" &&
        (!Number.isSafeInteger(row.deadline_ms) ||
          row.deadline_ms <= Date.parse(now()))
      )
        fail("ERASURE_COMMAND_EXPIRED");
      return row;
    };
    if (env.FIXED_ERASURE_VERIFY_ONLY !== "true")
      for (const sql of setup) await query(sql);
    const db = {
      prepare(sql) {
        return { all: async () => query(sql) };
      },
    };
    if (!(await verifyFixedErasureSetup(db))) fail("ERASURE_SCHEMA_MISMATCH");
    let row = await read();
    if (!row && env.FIXED_ERASURE_VERIFY_ONLY !== "true") {
      const createdAt = now();
      try {
        await query(fixedErasureCommandInsert, [
          fixedErasure.manifestSha256,
          fixedErasure.ownerId,
          env.GITHUB_SHA,
          createdAt,
          Date.parse(createdAt) + 120000,
        ]);
      } catch {
        row = await read();
        if (!row) fail("ERASURE_COMMAND_DELIVERY_UNCERTAIN");
      }
      row ??= await read();
    }
    if (!row) fail("ERASURE_COMMAND_NOT_PRESENT");
    if (row.state === "complete") {
      let receipt;
      try {
        receipt = JSON.parse(row.receipt);
      } catch {
        fail("ERASURE_RECEIPT_INVALID");
      }
      if (
        receipt?.status !== "erased" ||
        receipt.manifestSha256 !== fixedErasure.manifestSha256 ||
        receipt.ownerId !== fixedErasure.ownerId ||
        receipt.sessions !== 17 ||
        receipt.preservedModelCalls !== 13
      )
        fail("ERASURE_RECEIPT_INVALID");
      return {
        status: "erased",
        manifestSha256: fixedErasure.manifestSha256,
        sessions: 17,
        preservedModelCalls: 13,
      };
    }
    return {
      status: "queued",
      manifestSha256: fixedErasure.manifestSha256,
      sessions: 17,
    };
  } catch (error) {
    return {
      status: "failed",
      code:
        typeof error?.safeCode === "string"
          ? error.safeCode
          : "ERASURE_COMMAND_UNAVAILABLE",
    };
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = await fixedErasureCommand();
  console.log(JSON.stringify(result));
  if (result.status === "failed") process.exitCode = 1;
  else if (
    process.env.FIXED_ERASURE_VERIFY_ONLY === "true" &&
    result.status !== "erased"
  )
    process.exitCode = 2;
}
