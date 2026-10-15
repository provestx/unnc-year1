// Local Wrangler serialization, then one fixed version POST. No retry or deploy.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify, isDeepStrictEqual } from "node:util";
import { validStateVersion } from "./release-version.mjs";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "./reviewed-resource-binding-delta.mjs";

const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const workerName = "unncstudy-workbench";
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/versions?bindings_inherit=strict`;
const additions = [...materialR2Additions, ...stage2VariableAdditions];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const metadataFields = new Set([
  "main_module",
  "bindings",
  "compatibility_date",
  "compatibility_flags",
  "keep_bindings",
  "annotations",
  "keep_assets",
  "assets",
  "placement",
  "limits",
  "cache_options",
]);
const closed = () => {
  throw new Error("Retained code upload unavailable; release closed");
};

export async function uploadRetainedCodeVersion({
  configPath,
  before,
  expectedCommit,
  expectedVersion,
  execute = promisify(execFile),
  request,
  beforeUpload,
} = {}) {
  let temporary, response;
  try {
    if (
      !/^[a-f0-9]{40}$/.test(expectedCommit ?? "") ||
      !validStateVersion(expectedVersion) ||
      [execute, request, beforeUpload].some(
        (port) => typeof port !== "function",
      ) ||
      before?.accountId !== accountId ||
      before.workerName !== workerName ||
      before.activeVersionId !== before.latestVersionId ||
      !Array.isArray(before.bindings) ||
      !before.bindings.length
    )
      closed();
    // The operator already validated this real production observation and B proof.
    const baseline = new Set(before.bindings.map((row) => row.name));
    if (additions.some((row) => baseline.has(row.name))) closed();
    configPath = path.resolve(configPath);
    const config = JSON.parse(fs.readFileSync(configPath));
    if (
      config.account_id !== accountId ||
      config.name !== workerName ||
      config.assets
    )
      closed();
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-retained-upload-"));
    const outfile = path.join(temporary, "upload.multipart");
    await execute(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "upload",
        "--dry-run",
        "--config",
        configPath,
        "--env-file",
        "/dev/null",
        "--upload-source-maps=false",
        "--outdir",
        path.join(temporary, "bundle"),
        "--outfile",
        outfile,
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 300000,
        maxBuffer: 4194304,
        env: {
          HOME: temporary,
          XDG_CONFIG_HOME: temporary,
          TMPDIR: temporary,
          PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
          CI: "true",
          WRANGLER_HIDE_BANNER: "true",
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_SEND_ERROR_REPORTS: "false",
          WRANGLER_WRITE_LOGS: "false",
        },
      },
    );
    const raw = fs.readFileSync(outfile);
    // Wrangler 4.92 --outfile emits multipart bytes without a Content-Type file.
    const boundary = raw
      .subarray(0, 160)
      .toString("latin1")
      .match(/^--([A-Za-z0-9'()+_,.\/:=?-]{1,70})\r\n/)?.[1];
    if (!boundary) closed();
    const form = await new Response(raw, {
      headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
    }).formData();
    const metadata = JSON.parse(form.get("metadata"));
    if (
      Object.keys(metadata).some((key) => !metadataFields.has(key)) ||
      metadata.keep_assets !== true ||
      !isDeepStrictEqual(metadata.assets, {
        config: { run_worker_first: true },
      }) ||
      !Array.isArray(metadata.bindings)
    )
      closed();
    const main = form.get(metadata.main_module);
    if (
      !(main instanceof File) ||
      main.type !== "application/javascript+module"
    )
      closed();
    for (const row of metadata.bindings) {
      const addition = additions.find((item) => item.name === row.name);
      if (addition) {
        if (!isDeepStrictEqual(row, addition)) closed();
      } else if (!baseline.has(row.name)) closed();
    }
    if (
      !additions.every((row) =>
        metadata.bindings.some((item) => isDeepStrictEqual(item, row)),
      )
    )
      closed();
    // Do not copy any old secret/var value into the request. Inherit each name.
    metadata.bindings = [...baseline]
      .sort()
      .map((name) => ({ name, type: "inherit" }))
      .concat(additions);
    metadata.keep_bindings = [
      "plain_text",
      "json",
      "secret_text",
      "secret_key",
    ];
    metadata.annotations = {
      "workers/message": `Approved code-only ${expectedVersion} ${expectedCommit}`,
      "workers/tag": expectedVersion,
    };
    form.set("metadata", JSON.stringify(metadata));
    const assertCurrent = await beforeUpload();
    if (assertCurrent !== undefined && typeof assertCurrent !== "function")
      closed();
    assertCurrent?.();
    response = await request(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      body: form,
    });
    if (
      !(response instanceof Response) ||
      response.status !== 200 ||
      response.redirected ||
      (response.url && response.url !== endpoint) ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      closed();
    const accepted = await response.json();
    if (
      accepted?.success !== true ||
      !uuid.test(accepted.result?.id ?? "") ||
      (accepted.errors !== undefined &&
        (!Array.isArray(accepted.errors) || accepted.errors.length))
    )
      closed();
    return accepted.result.id;
  } catch {
    closed();
  } finally {
    response?.body?.cancel().catch(() => {});
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}
