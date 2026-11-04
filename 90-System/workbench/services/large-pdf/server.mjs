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
import { once } from "node:events";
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
    const streamAll = req.url === "/render-all";
    if (req.method !== "POST" || (!streamAll && req.url !== "/parse") || busy) return reply(busy ? 503 : 404, { error: "unavailable" });
    const rawLength = req.headers["content-length"], sha = req.headers["x-source-sha256"];
    if (typeof rawLength !== "string" || !/^[1-9][0-9]*$/.test(rawLength) || !Number.isSafeInteger(Number(rawLength)) || Number(rawLength) > MAX_BYTES || typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha))
      return reply(400, { error: "invalid input" });
    const firstHeader = req.headers["x-render-first"], lastHeader = req.headers["x-render-last"];
    const ranged = firstHeader !== undefined || lastHeader !== undefined;
    if (ranged && (typeof firstHeader !== "string" || typeof lastHeader !== "string" ||
      !/^[1-9][0-9]{0,3}$/.test(firstHeader) || !/^[1-9][0-9]{0,3}$/.test(lastHeader) ||
      Number(lastHeader) < Number(firstHeader) || Number(lastHeader) - Number(firstHeader) > (streamAll ? 31 : 1) || Number(lastHeader) > MAX_PAGES))
      return reply(400, { error: "invalid range" });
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
      if (ranged && Number(lastHeader) > pages) throw Error("range outside document");
      if (streamAll && !ranged && pages > 32) throw Error("stream range required");
      const output = new TextDecoder("utf-8", { fatal: true }).decode(await run("/usr/bin/pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], controller.signal));
      const items = output.split("\f");
      if (items.length !== pages + 1 || items.at(-1).trim() !== "") throw Error("page boundaries");
      items.pop();
      if (items.reduce((n, s) => n + s.length, 0) > 1_000_000) throw Error("text limit");
      const writeLine = async (value) => {
        if (!res.write(JSON.stringify(value) + "\n")) await once(res, "drain", { signal: controller.signal });
      };
      if (streamAll) {
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "private, no-store" });
        await writeLine({ format: "unnc-large-pdf-stream-v1", sha256: sha, pages: items.map((text, index) => ({ page: index + 1, text })) });
      }
      let visuals;
      // The existing intake visual contract covers at most eight pages. Do not
      // present a partial scan as complete for longer documents.
      const imageList = !ranged && !streamAll
        ? (await run("/usr/bin/pdfimages", ["-list", file], controller.signal)).toString("utf8")
        : "";
      const hasImageObjects = /^\s*[1-9][0-9]*\s+[0-9]+\s+(?:image|mask|smask|stencil)\s/m.test(imageList);
      if (streamAll || ranged || (pages <= 8 && !items.some((text) => text.trim()) && hasImageObjects)) {
        visuals = [];
        let totalBytes = 0;
        const first = ranged ? Number(firstHeader) : 1, last = ranged ? Number(lastHeader) : pages;
        for (let page = first; page <= last; page++) {
          const prefix = path.join(dir, `page-${page}`);
          const image = prefix + ".jpg", budget = streamAll ? 250_000 : Math.min(1_000_000, Math.floor((2_000_000 - totalBytes) / (last - page + 1)));
          let bytes;
          for (const dimension of [1440, 1152, 922]) {
            await run("/usr/bin/pdftoppm", ["-f", String(page), "-l", String(page), "-singlefile", "-scale-to", String(dimension), "-jpeg", "-jpegopt", "quality=75", file, prefix], controller.signal);
            const stat = await fsp.stat(image);
            if (!stat.isFile() || stat.size < 1) throw Error("visual unavailable");
            if (stat.size <= budget) {
              bytes = await fsp.readFile(image);
              if (bytes.length !== stat.size) throw Error("visual changed");
              break;
            }
            await fsp.unlink(image);
          }
          if (!bytes) throw Error("visual limit");
          totalBytes += bytes.length;
          if (streamAll && totalBytes > 100_000_000) throw Error("aggregate visual limit");
          const visual = { page, mediaType: "image/jpeg", base64: bytes.toString("base64") };
          if (streamAll) await writeLine({ visual }); else visuals.push(visual);
          await fsp.unlink(image);
        }
      }
      if (streamAll) result = { complete: true, sha256: sha, pageCount: pages };
      else {
        result = { format: ranged ? "unnc-large-pdf-range-v1" : "unnc-large-pdf-v1", sha256: sha, pages: items.map((text, index) => ({ page: index + 1, text })), ...(!ranged ? { hasImageObjects } : {}), ...(visuals ? { visuals } : {}) };
        if (Buffer.byteLength(JSON.stringify(result)) > MAX_OUTPUT) throw Error("output limit");
      }
    } catch { result = undefined; /* Report a bounded error after private temporary data is removed. */ }
    finally { clearTimeout(deadline); res.removeListener("close", disconnected); if (dir) { try { await fsp.rm(dir, { recursive: true, force: true }); } catch { result = undefined; } } busy = false; }
    if (streamAll && res.headersSent) { if (!res.destroyed) res.end(result ? JSON.stringify(result) + "\n" : ""); }
    else reply(result ? 200 : 422, result ?? { error: "pdf unavailable" });
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const port = Number(process.env.PORT || "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("invalid port");
  createLargePdfServer().listen(port, "0.0.0.0");
}
