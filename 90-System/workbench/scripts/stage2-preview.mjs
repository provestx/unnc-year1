// Loopback-only, disposable synthetic preview. No credentials/resources/live AI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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

export async function startStage2Preview({
  port = 0,
  runtime = "D1",
  mode = "synthetic",
  ownerPreview = false,
  learning = false,
  lifecycle = false,
} = {}) {
  if (lifecycle) learning = true;
  if (!["disabled", "synthetic"].includes(mode))
    throw new Error("Preview allows disabled/synthetic only");
  const cleanup = [];
  const t = { after: (fn) => cleanup.push(fn) };
  const app = path.resolve(import.meta.dirname, "..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-preview-"));
  cleanup.push(() => fs.rmSync(temp, { recursive: true, force: true }));
  let fixture;
  const failures = [];
  let processing = Promise.resolve();
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, fixture.origin);
      if (url.pathname === "/demo/as") {
        const selected = url.searchParams.get("actor");
        const actor =
          selected === "owner" && ownerPreview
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
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        Vary: "Cookie",
        "Set-Cookie": `workbench-local=${token}; HttpOnly; SameSite=Strict; Path=/`,
      });
      res.end(
        `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${readCurrentVersion()} 隔离合成预览</title><link rel="stylesheet" href="/harness.css"><style>body{max-width:1100px;margin:30px auto;padding:16px;font-family:system-ui;background:#f6f7fa;color:#182235}nav{display:flex;gap:18px;margin-bottom:20px}</style><nav><a href="/demo/as?actor=alice">合成账号 Alice</a><a href="/demo/as?actor=bob">合成账号 Bob</a>${lifecycle ? '<a href="/auth/login">登录合成 Provest</a>' : ownerPreview ? '<a href="/demo/as?actor=owner">合成平台 owner</a>' : ""}<a href="/synthetic.pdf">下载合成样本 PDF</a></nav><p>${readCurrentVersion()} 开发候选 · 未发布</p><div id="root"></div><script>window.__csrf=${JSON.stringify(csrf)};window.__mode=${JSON.stringify(mode)}</script><script src="/harness.js"></script></html>`,
      );
    } catch {
      failures.push("Preview request failed");
      res.writeHead(503);
      res.end("Isolated preview unavailable");
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const disabled = {
    provider: "deepseek",
    mode: "disabled",
    async classify() {
      throw new Error("Live requests disabled");
    },
  };
  try {
    fixture = lifecycle
      ? await stage4Fixture(t, { runtime, origin, modelMode: mode })
      : learning
        ? await stage3Fixture(t, {
            runtime,
            ownerPreview,
            origin,
            modelMode: mode,
          })
        : await runtimeFixture(t, {
            runtime,
            ownerPreview,
            origin,
            ...(mode === "disabled" ? { provider: disabled } : {}),
          });
    fs.writeFileSync(
      path.join(temp, "harness.tsx"),
      `
import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {Stage2Workspace} from ${JSON.stringify(path.join(app, "app/stage2-workspace.tsx"))};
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
  } catch (error) {
    for (const fn of cleanup.reverse()) await fn();
    throw error;
  }
  return {
    origin,
    fixture,
    failures,
    async close() {
      await processing;
      for (const fn of cleanup.reverse()) await fn();
    },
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
    ownerPreview: process.env.STAGE2_PREVIEW_OWNER === "true",
  });
  console.log(
    `Isolated synthetic preview: ${preview.origin} (disposable D1, no paid model calls)`,
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      await preview.close();
      process.exit(0);
    });
}
