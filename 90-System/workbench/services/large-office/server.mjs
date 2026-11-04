// Candidate private service: no public ingress or credentials. The caller must
// authorize ownership and bind the server-computed hash before forwarding.
import http from "node:http";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

const MAX_BYTES = 100_000_000, MAX_OUTPUT = 4 * 1024 * 1024;
const runner = path.join(import.meta.dirname, "runner.mjs");
let busy = false;
function parse(file, kind, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=512", runner, file, kind], {
      stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    });
    const chunks = []; let length = 0, settled = false, failed = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener("abort", cancel);
      error ? reject(error) : resolve(value);
    };
    const cancel = () => { failed = true; child.kill("SIGKILL"); };
    const timer = setTimeout(cancel, 60_000);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.stdout.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_OUTPUT) cancel();
      else chunks.push(chunk);
    });
    child.on("error", () => { failed = true; });
    child.on("close", (code) => !failed && code === 0 ? finish(null, Buffer.concat(chunks)) : finish(Error("parse failed")));
  });
}
export function createLargeOfficeServer() {
  return http.createServer(async (req, res) => {
    const reply = (code, value) => { if (!res.headersSent && !res.destroyed) { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(value)); } };
    if (req.method !== "POST" || req.url !== "/parse" || busy) return reply(busy ? 503 : 404, { error: "unavailable" });
    const rawLength = req.headers["content-length"], sha = req.headers["x-source-sha256"], kind = req.headers["x-source-kind"];
    if (typeof rawLength !== "string" || !/^[1-9][0-9]*$/.test(rawLength) || !Number.isSafeInteger(Number(rawLength)) || Number(rawLength) > MAX_BYTES || typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha) || !["docx", "pptx"].includes(kind))
      return reply(400, { error: "invalid input" });
    busy = true; let dir, result;
    const controller = new AbortController(), deadline = setTimeout(() => { controller.abort(); req.destroy(); }, 110_000);
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", disconnected);
    const total = Number(rawLength), hash = createHash("sha256"); let count = 0;
    try {
      dir = await fsp.mkdtemp(path.join(os.tmpdir(), "unnc-office-"));
      const file = path.join(dir, "original");
      const verifier = new Transform({ transform(chunk, _encoding, callback) {
        count += chunk.length;
        if (count > total) return callback(Error("length"));
        hash.update(chunk); callback(null, chunk);
      } });
      await pipeline(req, verifier, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal: controller.signal });
      if (count !== total || hash.digest("hex") !== sha) throw Error("source mismatch");
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await parse(file, kind, controller.signal)));
      result = { format: "unnc-large-office-v1", sha256: sha, kind, document: parsed };
    } catch { /* Do not expose filenames or extracted text in errors. */ }
    finally {
      clearTimeout(deadline); res.removeListener("close", disconnected);
      if (dir) { try { await fsp.rm(dir, { recursive: true, force: true }); } catch { result = undefined; } }
      busy = false;
    }
    reply(result ? 200 : 422, result ?? { error: "office unavailable" });
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const port = Number(process.env.PORT || "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("invalid port");
  createLargeOfficeServer().listen(port, "0.0.0.0");
}
