import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { rangePdfAssetsPlugin } from "../build/range-pdf-assets-plugin.mjs";
import {
  boundedPdfWorker,
  textRangePdfWorker,
} from "../build/range-pdf-worker-patch.mjs";

test("build embeds the installed PDF engine with verified exact bytes", async (t) => {
  const plugin = rangePdfAssetsPlugin(),
    id = plugin.resolveId("virtual:workbench-range-pdf-assets");
  assert.ok(id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-built-pdf-assets-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "engine.mjs");
  fs.writeFileSync(file, plugin.load(id));
  const { builtRangePdfAssets } = await import(pathToFileURL(file));
  const assets = builtRangePdfAssets(),
    require = createRequire(import.meta.url);
  const another = builtRangePdfAssets();
  assert.notEqual(assets.pdfModule.buffer, another.pdfModule.buffer);
  const originalFirst = another.pdfModule[0];
  assets.pdfModule[0] ^= 255;
  assert.equal(another.pdfModule[0], originalFirst);
  assets.pdfModule[0] ^= 255;
  for (const [key, name] of [
    ["pdfModule", "pdfjs-dist/legacy/build/pdf.mjs"],
    ["pdfWorker", "pdfjs-dist/legacy/build/pdf.worker.mjs"],
  ]) {
    const raw = fs.readFileSync(require.resolve(name));
    const original =
      key === "pdfWorker"
        ? Buffer.from(boundedPdfWorker(raw.toString("utf8")))
        : raw;
    assert.deepEqual(Buffer.from(assets[key]), original);
    assert.equal(
      assets[key + "Sha256"],
      createHash("sha256").update(original).digest("hex"),
    );
  }
});

test("text worker defers image reads independently of the embedded renderer", () => {
  const require = createRequire(import.meta.url);
  const name = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const source = fs.readFileSync(name, "utf8");
  const result = rangePdfAssetsPlugin().transform(source, name);
  assert.equal(result.code, textRangePdfWorker(source));
  assert.doesNotMatch(boundedPdfWorker(source), /canDeferImage/);
  assert.throws(
    () =>
      textRangePdfWorker(
        source.replace("class ChunkedStream extends Stream {", ""),
      ),
    /Unsupported PDF.js image/,
  );
  assert.throws(() => boundedPdfWorker("unsupported PDF.js"));
});

test("OCR assets are immutable and matched by digest before they enter the renderer", async (t) => {
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const { loadPageOcr } = await stage2Api(t, {
    additionalExports: 'export {loadPageOcr} from "./cloud/intake/page-ocr-assets.ts";',
  });
  const plugin = rangePdfAssetsPlugin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-assets-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir,"engine.mjs");
  fs.writeFileSync(file, plugin.load(plugin.resolveId("virtual:workbench-range-pdf-assets")));
  const {pageOcrManifest} = await import(pathToFileURL(file));
  const emitted = new Map();
  plugin.generateBundle.call({ environment: {name:"client"}, emitFile({source,fileName}) {
    emitted.set("/"+fileName, source);
  }});
  let corrupt = true;
  const read = loadPageOcr(async request => {
    assert.equal(request.redirect,"manual");
    assert.equal(request.headers.has("authorization"), false);
    if (new URL(request.url).origin === "https://unpkg.com")
      throw new TypeError("fetch failed");
    assert.equal(new URL(request.url).origin, "https://cdn.jsdelivr.net");
    const suffix = request.url.split("/").at(-1);
    const route = suffix.endsWith(".wasm") ? "/core.bin" : suffix.endsWith(".js") ? "/core.js" : suffix.startsWith("chi_sim") ? "/chi.bin" : "/eng.bin";
    const data = emitted.get("/" + pageOcrManifest.find(x=>x.route===route).fileName);
    return new Response(corrupt ? new Uint8Array(data.length) : data);
  },pageOcrManifest);
  await assert.rejects(read(), e=>e.failureReason==="parser_engine" && e.detail==="assets.digest");
  corrupt = false;
  const data = await read();
  assert.deepEqual([...data.keys()].sort(), ["/chi.bin","/core.bin","/core.js","/eng.bin"]);
  assert.equal(await read(), data);
});

test("OCR requests run on workerd and never follow a redirect", async (t) => {
  const { Miniflare } = await import("miniflare");
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    stdin: {resolveDir:process.cwd(), contents:`
      import {loadPageOcr} from "./cloud/intake/page-ocr-assets";
      export default {async fetch(){
        let requests = 0;
        const digest = "a".repeat(64);
        try {
          await loadPageOcr(async r => {
            if (r.redirect !== "manual" || r.headers.has("cookie")) throw Error();
            requests++;
            return Response.redirect("https://example.invalid/");
          }, [{route:"/core.js",digest,size:1,fileName:"ocr/"+digest+".bin"}])();
        } catch(e) { return new Response(requests + ":" + e.detail); }
        return new Response("unexpected success");
      }}`},
    bundle:true, format:"esm", write:false,
  });
  const mf = new Miniflare({modules:true,compatibilityDate:"2025-09-01",script:outputFiles[0].text});
  t.after(()=>mf.dispose());
  assert.equal(await (await mf.dispatchFetch("http://localhost")).text(),"1:assets.http");
});
