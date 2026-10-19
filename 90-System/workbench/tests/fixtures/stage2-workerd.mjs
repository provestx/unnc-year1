// Real parser in a locally bounded workerd process. No service/resources/keys.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

export async function startParserWorker(
  t,
  { rssMiB = 256, cpuSeconds = 30, heapMiB = 128 } = {},
) {
  const app = path.resolve(import.meta.dirname, "../..");
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-parser-workerd-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const source = `import {createWorkerDocumentParser} from ${JSON.stringify(path.join(app, "lib/intake/worker-parsing.mjs"))};
 let outboundRequests=0; globalThis.fetch=async()=>{outboundRequests++;throw new Error("SYNTHETIC_NETWORK_DISABLED");};
 export default {async fetch(request){try{const url=new URL(request.url);const filename=url.searchParams.get("filename");const limits=JSON.parse(url.searchParams.get("limits")||"{}");const started=performance.now();const doc=await createWorkerDocumentParser({limits}).parse(new Uint8Array(await request.arrayBuffer()),filename);return Response.json({mediaType:doc.mediaType,sourceUnit:doc.sourceUnit,unitCount:doc.pages.length,textChars:doc.pages.reduce((n,p)=>n+p.text.length,0),units:doc.pages.map(p=>p.page),cleanliness:"unverified",executionMarker:globalThis.__pdfExecuted===true,outboundRequests,elapsedMs:performance.now()-started});}catch(error){return Response.json({code:error.code??"UNAVAILABLE",retryable:!!error.retryable},{status:error.status??503});}}};`;
  const result = await build({
    stdin: { contents: source, resolveDir: app, loader: "js" },
    outfile: path.join(temp, "parser.mjs"),
    bundle: true,
    platform: "browser",
    format: "esm",
    external: ["node:*"],
    write: true,
  });
  void result;
  const config = `using Workerd = import "/workerd/workerd.capnp";
 const config :Workerd.Config = (
  v8Flags=["--max-old-space-size=${heapMiB}"],
  services=[(name="parser",worker=(modules=[(name="parser.mjs",esModule=embed "parser.mjs")],compatibilityDate="2026-05-15",compatibilityFlags=["nodejs_compat"],globalOutbound="blocked")),(name="blocked",worker=(modules=[(name="blocked.mjs",esModule="export default {fetch(){return new Response('NETWORK_DISABLED',{status:503})}}")],compatibilityDate="2026-05-15"))],
  sockets=[(name="http",address="127.0.0.1:0",http=(),service="parser")]
 );`;
  fs.writeFileSync(path.join(temp, "parser.capnp"), config);
  const child = spawn(
    "/usr/bin/prlimit",
    [
      `--cpu=${cpuSeconds}:${cpuSeconds}`,
      "--core=0:0",
      "--",
      // The npm JS shim inherits only stdio 0..2, dropping control fd 3 and
      // leaving the native child outside our PID-based resource/cleanup guard.
      // Use the package's resolved native binary so prlimit owns that process.
      require("workerd").default,
      "serve",
      "-I" + path.join(app, "node_modules"),
      path.join(temp, "parser.capnp"),
      "--control-fd=3",
    ],
    { stdio: ["ignore", "pipe", "pipe", "pipe"] },
  );
  const clockTicks = Number(
    spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout.trim(),
  );
  let peakRss = 0,
    rssBudget = rssMiB,
    resourceFailure = null,
    stderr = "";
  child.stderr.on("data", (bytes) => {
    stderr = (stderr + bytes.toString()).slice(-4000);
  });
  child.stdout.resume();
  const sample = () => {
    try {
      const fields = fs
        .readFileSync(`/proc/${child.pid}/stat`, "utf8")
        .split(") ")[1]
        .trim()
        .split(/\s+/);
      const rss = Number(fields[21]) * 4096;
      peakRss = Math.max(peakRss, rss);
      if (rss > rssBudget * 1024 * 1024) {
        resourceFailure = "RSS_LIMIT";
        child.kill("SIGKILL");
      }
      return {
        rssBytes: rss,
        cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / clockTicks,
      };
    } catch {
      return { rssBytes: 0, cpuMs: 0 };
    }
  };
  const monitor = setInterval(sample, 10);
  const deadline = setTimeout(() => {
    resourceFailure = "WALL_LIMIT";
    child.kill("SIGKILL");
  }, 60000);
  const close = async () => {
    clearInterval(monitor);
    clearTimeout(deadline);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  };
  t.after(close);
  let control = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("workerd startup timed out")),
      10000,
    );
    child.stdio[3].on("data", (chunk) => {
      control += chunk;
      for (const line of control.split("\n")) {
        try {
          const value = JSON.parse(line);
          if (value.event === "listen" && value.socket === "http") {
            clearTimeout(timer);
            resolve(value.port);
          }
        } catch {}
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(Error("workerd startup failed: " + stderr.slice(-1500)));
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    child,
    limits: { rssMiB, cpuSeconds, heapMiB, wallSeconds: 60 },
    bundleBytes: fs.statSync(path.join(temp, "parser.mjs")).size,
    metrics: () => ({ ...sample(), peakRssBytes: peakRss, resourceFailure }),
    restrictRss(next) {
      if (!Number.isSafeInteger(next) || next < 1 || next > rssBudget)
        throw Error("Cannot raise resource budget");
      rssBudget = next;
      sample();
    },
    async parse(bytes, filename, limits = {}) {
      const before = sample();
      const started = performance.now();
      const response = await fetch(
        origin +
          "?filename=" +
          encodeURIComponent(filename) +
          "&limits=" +
          encodeURIComponent(JSON.stringify(limits)),
        { method: "POST", body: bytes, signal: AbortSignal.timeout(35000) },
      );
      const value = await response.json();
      const after = sample();
      return {
        status: response.status,
        value,
        cpuMs: after.cpuMs - before.cpuMs,
        wallMs: performance.now() - started,
        peakRssBytes: peakRss,
      };
    },
    close,
  };
}
