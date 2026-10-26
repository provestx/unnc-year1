// Loopback-only, disposable synthetic preview. No credentials/resources/live AI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "../tests/fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "../tests/fixtures/stage2-dataset.mjs";
import { readCurrentVersion } from "../build/version-plugin.mjs";
import { stage4Fixture } from "../tests/fixtures/stage4-runtime-fixture.mjs";
import { stage3Fixture } from "../tests/fixtures/stage3-runtime-fixture.mjs";
import { stage6Fixture } from "../tests/fixtures/stage6-runtime-fixture.mjs";

export async function startStage2Preview({
  port = 0,
  runtime = "D1",
  mode = "synthetic",
  ownerPreview = false,
  learning = false,
  lifecycle = false,
  maintenance = false,
  requestDrivenIntake = false,
  expectedSourceRevision,
} = {}) {
  if (maintenance) lifecycle = true;
  if (lifecycle) learning = true;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Preview port must be an integer from 0 to 65535");
  if (!["D1", "SQLite"].includes(runtime))
    throw new Error("Preview runtime must be D1 or SQLite");
  if (!["disabled", "synthetic"].includes(mode))
    throw new Error("Preview allows disabled/synthetic only");
  const cleanup = [];
  const t = { after: (fn) => cleanup.push(fn) };
  const app = path.resolve(import.meta.dirname, "..");
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  const sourceDirty =
    execFileSync("git", ["status", "--porcelain"], {
      cwd: app,
      encoding: "utf8",
    }).length > 0;
  if (
    expectedSourceRevision !== undefined &&
    (!/^[a-f0-9]{40}$/.test(expectedSourceRevision) ||
      expectedSourceRevision !== sourceRevision ||
      sourceDirty)
  )
    throw new Error("Preview requires the exact expected clean source SHA");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-preview-"));
  cleanup.push(() => fs.rmSync(temp, { recursive: true, force: true }));
  let fixture;
  let ready = false;
  const failures = [];
  let processing = Promise.resolve();
  async function serve(req, res) {
    const url = new URL(req.url, fixture.origin);
    if (url.pathname === "/demo/as") {
      if (maintenance) await fixture.api.assertMaintenanceOpen(fixture.DB);
      const selected = url.searchParams.get("actor");
      const actor =
        selected === "owner" && ownerPreview && fixture.tokens.has(OWNER)
          ? OWNER
          : selected === "bob"
            ? BOB
            : ALICE;
      res.writeHead(303, {
        Location: "/",
        "Set-Cookie": `workbench-local=${fixture.tokens.get(actor)}; HttpOnly; SameSite=Strict; Path=/`,
      });
      res.end();
      return;
    }
    if (url.pathname === "/synthetic.pdf") {
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename=synthetic.pdf",
      });
      res.end(textPdf());
      return;
    }
    if (["/harness.js", "/harness.css"].includes(url.pathname)) {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".css")
          ? "text/css"
          : "text/javascript",
      });
      res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
      return;
    }
    if (
      url.pathname.startsWith("/api/") ||
      (lifecycle && url.pathname.startsWith("/auth/"))
    ) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const response = await fixture.api.cloudRequest(
        new Request(url, {
          method: req.method,
          headers: req.headers,
          ...(!["GET", "HEAD"].includes(req.method)
            ? { body: Buffer.concat(chunks) }
            : {}),
        }),
        fixture.env,
      );
      const forwarded = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie?.();
      if (cookies?.length) forwarded["set-cookie"] = cookies;
      res.writeHead(response.status, forwarded);
      res.end(Buffer.from(await response.arrayBuffer()));
      processing = processing
        .then(() => fixture.flush())
        .catch(() => {
          failures.push(
            "Background job did not complete; inspect intake status",
          );
        });
      return;
    }
    if (maintenance) await fixture.api.assertMaintenanceOpen(fixture.DB);
    const token =
      (lifecycle &&
        String(req.headers.cookie ?? "").match(
          /(?:^|;\s*)workbench-local=(v2\.[a-f0-9]{64})/,
        )?.[1]) ||
      (ownerPreview &&
      String(req.headers.cookie ?? "").includes(fixture.tokens.get(OWNER))
        ? fixture.tokens.get(OWNER)
        : String(req.headers.cookie ?? "").includes(fixture.tokens.get(BOB))
          ? fixture.tokens.get(BOB)
          : fixture.tokens.get(ALICE));
    const csrf = await fixture.api.tokenHash("csrf:" + token);
    if (maintenance) await fixture.api.assertMaintenanceOpen(fixture.DB);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "Set-Cookie": `workbench-local=${token}; HttpOnly; SameSite=Strict; Path=/`,
    });
    res.end(
      `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${readCurrentVersion()} 隔离合成预览</title><link rel="stylesheet" href="/harness.css"><style>body{max-width:1100px;margin:30px auto;padding:16px;font-family:system-ui;background:#f6f7fa;color:#182235}nav{display:flex;gap:18px;margin-bottom:20px}</style><nav><a href="/demo/as?actor=alice">合成账号 Alice</a><a href="/demo/as?actor=bob">合成账号 Bob</a>${lifecycle ? '<a href="/auth/login">登录合成 Provest</a>' : ownerPreview ? '<a href="/demo/as?actor=owner">合成平台 owner</a>' : ""}<a href="/synthetic.pdf">下载合成样本 PDF</a></nav><p>${readCurrentVersion()} 开发候选 · 未发布</p><div id="root"></div><script>window.__csrf=${JSON.stringify(csrf)};window.__mode=${JSON.stringify(mode)}</script><script src="/harness.js"></script></html>`,
    );
  }
  const unavailable = (res, message) => {
    res.writeHead(503, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
    });
    res.end(message);
  };
  const server = http.createServer(async (req, res) => {
    if (!ready) return unavailable(res, "Isolated preview is starting");
    try {
      if (maintenance)
        await fixture.api.withMaintenanceEpoch(fixture.DB, () =>
          serve(req, res),
        );
      else await serve(req, res);
    } catch (error) {
      if (
        maintenance &&
        ["MAINTENANCE_CLOSED", "UNAVAILABLE"].includes(error?.code)
      )
        return unavailable(res, "隔离预览正在维护，请稍后重试。");
      failures.push("Preview request failed");
      unavailable(res, "Isolated preview unavailable");
    }
  });
  let closing;
  async function close() {
    if (!closing)
      closing = (async () => {
        ready = false;
        await processing;
        const errors = [];
        for (const fn of [...cleanup].reverse()) {
          try {
            await fn();
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length)
          throw new AggregateError(errors, "Preview cleanup failed");
      })();
    return closing;
  }
  const disabled = {
    provider: "deepseek",
    mode: "disabled",
    async classify() {
      throw new Error("Live requests disabled");
    },
  };
  let origin;
  try {
    await new Promise((resolve, reject) => {
      const failed = (error) => reject(error);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", failed);
        resolve();
      });
    });
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    origin = `http://127.0.0.1:${server.address().port}`;
    fixture = maintenance
      ? await stage6Fixture(t, {
          runtime,
          origin,
          modelMode: mode,
          runtimeOptions: { requestDrivenIntake },
        })
      : lifecycle
        ? await stage4Fixture(t, {
            runtime,
            origin,
            modelMode: mode,
            runtimeOptions: { requestDrivenIntake },
          })
        : learning
          ? await stage3Fixture(t, {
              runtime,
              ownerPreview,
              origin,
              modelMode: mode,
              runtimeOptions: { requestDrivenIntake },
            })
          : await runtimeFixture(t, {
              runtime,
              ownerPreview,
              origin,
              runtimeOptions: { requestDrivenIntake },
              ...(mode === "disabled" ? { provider: disabled } : {}),
            });
    fs.writeFileSync(
      path.join(temp, "harness.tsx"),
      `
import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {Stage2Workspace} from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
import {PERSONAL_MATERIAL_FORMAT_HEADER,PERSONAL_MATERIAL_FORMAT} from ${JSON.stringify(path.join(app, "lib/materials/wire-format.ts"))};
// Match the real host's response-format negotiation for the same private list.
const previousFetch=window.fetch;
window.fetch=function(input,init){const url=new URL(input instanceof Request?input.url:String(input),window.location.href);const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();if(method==="GET"&&url.origin===window.location.origin&&url.pathname==="/api/local/v2/materials/mine"){const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));headers.set(PERSONAL_MATERIAL_FORMAT_HEADER,PERSONAL_MATERIAL_FORMAT);init={...init,headers};}return previousFetch.call(window,input,init);};
function App(){const [principal,setPrincipal]=useState(null);const [error,setError]=useState("");useEffect(()=>{fetch("/api/local/v2/me").then(async r=>{if(!r.ok)throw Error();const {contractVersion,...p}=await r.json();setPrincipal(p);}).catch(()=>setError("身份读取未完成"));},[]);return principal?<><h1>隔离预览 · {principal.username}</h1><Stage2Workspace principal={principal} csrfToken={window.__csrf} mode=${JSON.stringify(learning ? "synthetic" : mode)} learningEnabled={${JSON.stringify(learning)}} materialLifecycleEnabled={${JSON.stringify(lifecycle)}} learningMode={${JSON.stringify(mode)}} onChanged={()=>{}} onProtectionChange={()=>{}}/></>:<p>{error||"读取本人身份…"}</p>;}
createRoot(document.getElementById("root")).render(<App/>);`,
    );
    const require = createRequire(path.join(app, "package.json"));
    const { build } = createRequire(require.resolve("wrangler/package.json"))(
      "esbuild",
    );
    await build({
      entryPoints: [path.join(temp, "harness.tsx")],
      outfile: path.join(temp, "harness.js"),
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      nodePaths: [path.join(app, "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
    });
    ready = true;
  } catch (error) {
    await close();
    throw error;
  }
  const metadata = Object.freeze({
    version: readCurrentVersion(),
    sourceRevision,
    sourceDirty,
    previewScriptSha256: createHash("sha256")
      .update(fs.readFileSync(path.join(app, "scripts/stage2-preview.mjs")))
      .digest("hex"),
    host: "127.0.0.1",
    runtime,
    mode,
    learning,
    lifecycle,
    maintenance,
    maintenanceBoundBeforeRuntime:
      fixture.maintenanceBoundBeforeRuntime === true,
    credentialsOrPaidCalls: false,
  });
  return {
    origin,
    fixture,
    failures,
    metadata,
    close,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const preview = await startStage2Preview({
    port: Number(process.env.STAGE2_PREVIEW_PORT ?? 0),
    mode: process.env.STAGE2_PREVIEW_MODE ?? "synthetic",
    learning: process.argv.includes("--learning"),
    lifecycle: process.argv.includes("--lifecycle"),
    maintenance: process.argv.includes("--maintenance"),
    expectedSourceRevision: process.env.STAGE2_PREVIEW_EXPECTED_SHA,
    ownerPreview: process.env.STAGE2_PREVIEW_OWNER === "true",
  });
  console.log(
    `Isolated synthetic preview: ${preview.origin} (disposable D1, no paid model calls)`,
  );
  console.log("PREVIEW_PROVENANCE " + JSON.stringify(preview.metadata));
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      await preview.close();
      process.exit(0);
    });
}
