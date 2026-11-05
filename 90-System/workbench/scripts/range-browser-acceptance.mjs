// The probe runs fixed synthetic inputs in a local Worker with only its Browser
// Run binding remote. It never uses application data, D1, R2, or a model.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { prepareRangeBrowserProbe } from "./prepare-range-browser-probe.mjs";
import { accountId } from "./release-backup.mjs";

async function availablePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export function validateRangeProbeResults(results) {
  const pdf = results?.pdf,
    image = results?.image;
  if (
    pdf?.ok !== true ||
    pdf.format !== "scanned_pdf" ||
    pdf.page !== 1 ||
    pdf.pageCount !== 1 ||
    pdf.mediaType !== "image/jpeg" ||
    !Number.isSafeInteger(pdf.previewBytes) ||
    pdf.previewBytes < 1 ||
    image?.ok !== true ||
    image.format !== "png" ||
    image.sourceType !== "image/png" ||
    image.previewType !== "image/jpeg" ||
    !Number.isSafeInteger(image.previewBytes) ||
    image.previewBytes < 1 ||
    ["docx", "pptx"].some(
      (format) =>
        results?.[format]?.ok !== true ||
        results[format].format !== format ||
        results[format].units !== 1 ||
        results[format].containsSyntheticText !== true,
    )
  )
    throw Error("Range browser synthetic acceptance failed");
}

export function safeRangeProbeFailure(format, value) {
  const formats = ["pdf", "docx", "pptx", "image"];
  const stages = [
    "pdf_assets",
    "renderer_setup",
    "browser_launch",
    "pdf_render",
    "image_render",
    "office_parse",
  ];
  const kinds = [
    "TypeError",
    "RangeError",
    "AbortError",
    "TimeoutError",
    "error",
  ];
  if (
    !formats.includes(format) ||
    value?.ok !== false ||
    !stages.includes(value.stage) ||
    !kinds.includes(value.errorKind) ||
    !Number.isSafeInteger(value.elapsedMs) ||
    value.elapsedMs < 0 ||
    value.elapsedMs > 120000
  )
    return "Remote probe request failed; diagnostic unavailable";
  return `Remote probe ${format} failed at ${value.stage} (${value.errorKind}; ${value.elapsedMs} ms)`;
}

export async function runRangeBrowserAcceptance({
  sourceSha,
  activeVersionId,
  prepare = prepareRangeBrowserProbe,
  start = spawn,
  request = fetch,
  port = availablePort,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(activeVersionId ?? "")
  )
    throw Error("Exact range acceptance identity required");
  const probe = await prepare();
  let child;
  try {
    const config = JSON.parse(
      fs.readFileSync(path.join(probe.directory, "wrangler.json"), "utf8"),
    );
    if (
      config.browser?.binding !== "SYNTHETIC_BROWSER" ||
      config.account_id !== accountId ||
      config.browser.remote !== true ||
      !/^[a-f0-9]{64}$/.test(config.vars?.PROBE_NONCE ?? "") ||
      Object.keys(config.vars).join(",") !== "PROBE_NONCE" ||
      config.workers_dev !== false ||
      config.preview_urls !== false ||
      Object.keys(config).some(
        (key) =>
          ![
            "name",
            "account_id",
            "main",
            "compatibility_date",
            "compatibility_flags",
            "browser",
            "vars",
            "workers_dev",
            "preview_urls",
          ].includes(key),
      )
    )
      throw Error("Remote probe configuration unconfirmed");
    const bundleSha256 = createHash("sha256")
      .update(fs.readFileSync(path.join(probe.directory, "worker.mjs")))
      .digest("hex");
    const listenPort = await port();
    if (
      !Number.isInteger(listenPort) ||
      listenPort < 1024 ||
      listenPort > 65535
    )
      throw Error("Probe port unavailable");
    child = start(
      process.execPath,
      [
        path.resolve("node_modules/wrangler/bin/wrangler.js"),
        "dev",
        "--config",
        path.join(probe.directory, "wrangler.json"),
        "--ip",
        "127.0.0.1",
        "--port",
        String(listenPort),
        "--inspector-port",
        "0",
        "--log-level",
        "error",
      ],
      { stdio: "ignore", env: { ...process.env, BROWSER: "none", CI: "true" } },
    );
    let exited = false;
    child.once("exit", () => {
      exited = true;
    });
    child.once("error", () => {
      exited = true;
    });
    const origin = `http://127.0.0.1:${listenPort}`;
    let ready = false;
    for (let attempt = 0; attempt < 60 && !exited; attempt++) {
      try {
        const response = await request(
          `${origin}/__ready/${config.vars.PROBE_NONCE}`,
          {
            signal: AbortSignal.timeout(1000),
            redirect: "error",
          },
        );
        if (
          response.status === 200 &&
          (await response.text()) === config.vars.PROBE_NONCE
        ) {
          ready = true;
          break;
        }
      } catch {
        /* startup */
      }
      await pause(500);
    }
    if (!ready || exited) throw Error("Remote probe startup unconfirmed");
    const results = {};
    for (const name of ["pdf", "docx", "pptx", "image"]) {
      const response = await request(`${origin}/${name}`, {
        signal: AbortSignal.timeout(90000),
        redirect: "error",
      });
      if (!response.ok || exited) {
        let diagnostic;
        if (
          !exited &&
          Number(response.headers.get("content-length") ?? 0) <= 2048
        ) {
          try {
            const reader = response.body?.getReader();
            const parts = [];
            let size = 0;
            if (reader) {
              try {
                for (;;) {
                  const part = await reader.read();
                  if (part.done) break;
                  size += part.value.byteLength;
                  if (size > 2048) {
                    await reader.cancel();
                    break;
                  }
                  parts.push(part.value);
                }
              } finally {
                reader.releaseLock();
              }
              if (size <= 2048)
                diagnostic = JSON.parse(
                  Buffer.concat(parts.map((v) => Buffer.from(v))).toString(
                    "utf8",
                  ),
                );
            }
          } catch {
            /* Only fixed categories are printable. */
          }
        }
        throw Error(safeRangeProbeFailure(name, diagnostic));
      }
      results[name] = await response.json();
    }
    validateRangeProbeResults(results);
    return Object.freeze({
      sourceSha,
      activeVersionId,
      bundleSha256,
      pdf: true,
      office: true,
      image: true,
      remote: true,
    });
  } finally {
    if (child && !child.killed) child.kill("SIGTERM");
    fs.rmSync(probe.directory, { recursive: true, force: true });
  }
}
