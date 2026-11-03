// Private candidate parser service. Bind only through an authenticated internal
// service, with no credentials, public ingress or unrestricted network access.
import http from "node:http";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
const MAX_BYTES = 100_000_000, MAX_OUTPUT = 4 * 1024 * 1024, MAX_PAGES = 2000;
let busy = false;
function run(binary, args, signal, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    // Fixed shell program; all file names are separate argv entries. Limits are
    // per process and only synthetic/authorized private input reaches it.
    const child = spawn("/bin/sh", ["-c", 'ulimit -v 524288; ulimit -t 60; exec "$@"', "large-pdf-parser", binary, ...args], { stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } });
    const chunks = []; let length = 0, settled = false;
    const cancel = () => { child.kill("SIGKILL"); finish(Error("cancelled")); };
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener("abort", cancel); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(Error("timeout")); }, timeoutMs);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    child.stdout.on("data", (chunk) => { length += chunk.length; if (length > MAX_OUTPUT) { child.kill("SIGKILL"); finish(Error("output limit")); } else chunks.push(chunk); });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => code === 0 ? finish(null, Buffer.concat(chunks)) : finish(Error("parse failed")));
  });
}
export function createLargePdfServer() {
  return http.createServer(async (req, res) => {
    const reply = (code, value) => { if (!res.headersSent && !res.destroyed) { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(value)); } };
    if (req.method !== "POST" || req.url !== "/parse" || busy) return reply(busy ? 503 : 404, { error: "unavailable" });
    const rawLength = req.headers["content-length"], sha = req.headers["x-source-sha256"];
    if (typeof rawLength !== "string" || !/^[1-9][0-9]*$/.test(rawLength) || !Number.isSafeInteger(Number(rawLength)) || Number(rawLength) > MAX_BYTES || typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha))
      return reply(400, { error: "invalid input" });
    busy = true; let dir;
    const controller = new AbortController(), deadline = setTimeout(() => { controller.abort(); req.destroy(); }, 110_000);
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", disconnected);
    const total = Number(rawLength), hash = createHash("sha256"); let count = 0, result;
    try {
      dir = await fsp.mkdtemp(path.join(os.tmpdir(), "unnc-pdf-"));
      const file = path.join(dir, "original.pdf");
      const verifier = new Transform({ transform(chunk, _encoding, callback) {
        count += chunk.length;
        if (count > total) return callback(Error("length"));
        hash.update(chunk); callback(null, chunk);
      } });
      await pipeline(req, verifier, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal: controller.signal });
      if (count !== total || hash.digest("hex") !== sha) throw Error("source mismatch");
      const info = (await run("/usr/bin/pdfinfo", [file], controller.signal)).toString("utf8");
      const pageLine = /^Pages:\s*([0-9]+)\s*$/m.exec(info);
      const pages = pageLine ? Number(pageLine[1]) : 0;
      if (!Number.isSafeInteger(pages) || pages < 1 || pages > MAX_PAGES) throw Error("page limit");
      const output = new TextDecoder("utf-8", { fatal: true }).decode(await run("/usr/bin/pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], controller.signal));
      const items = output.split("\f");
      if (items.length !== pages + 1 || items.at(-1).trim() !== "") throw Error("page boundaries");
      items.pop();
      if (items.reduce((n, s) => n + s.length, 0) > 1_000_000) throw Error("text limit");
      result = { format: "unnc-large-pdf-v1", sha256: sha, pages: items.map((text, index) => ({ page: index + 1, text })) };
    } catch { /* Report a bounded error after private temporary data is removed. */ }
    finally { clearTimeout(deadline); res.removeListener("close", disconnected); if (dir) { try { await fsp.rm(dir, { recursive: true, force: true }); } catch { result = undefined; } } busy = false; }
    reply(result ? 200 : 422, result ?? { error: "pdf unavailable" });
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const port = Number(process.env.PORT || "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("invalid port");
  createLargePdfServer().listen(port, "0.0.0.0");
}
