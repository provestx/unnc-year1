import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Miniflare, NoOpLog } from "miniflare";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { prepareRangeBrowserProbe } from "../scripts/prepare-range-browser-probe.mjs";
import { safeRangeProbeFailure } from "../scripts/range-browser-acceptance.mjs";

test("probe failure reports only fixed diagnostic categories", () => {
  assert.equal(
    safeRangeProbeFailure("pdf", {
      ok: false,
      stage: "browser_launch",
      errorKind: "TimeoutError",
      elapsedMs: 123,
      secret: "PRIVATE",
    }),
    "Remote probe pdf failed at browser_launch (TimeoutError; 123 ms)",
  );
  assert.equal(
    safeRangeProbeFailure("pdf", {
      ok: false,
      stage: "PRIVATE",
      errorKind: "error",
      elapsedMs: 1,
    }),
    "Remote probe request failed; diagnostic unavailable",
  );
});

test("isolated fixed-input probe bundles reviewed assets and parses synthetic Office without remote access", async (t) => {
  const probe = await prepareRangeBrowserProbe();
  t.after(() => fs.rmSync(probe.directory, { recursive: true, force: true }));
  assert.deepEqual(probe.paths, ["/pdf", "/docx", "/pptx", "/image"]);
  assert.equal(probe.pdfAssetSha256.length, 2);
  assert.ok(probe.pdfAssetSha256.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
  const config = JSON.parse(
    fs.readFileSync(path.join(probe.directory, "wrangler.json"), "utf8"),
  );
  assert.deepEqual(config.browser, {
    binding: "SYNTHETIC_BROWSER",
    remote: true,
  });
  assert.equal(config.workers_dev, false);
  assert.match(config.vars.PROBE_NONCE, /^[a-f0-9]{64}$/);
  const require = createRequire(path.resolve("package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const localWorker = path.join(probe.directory, "local-worker.mjs");
  await build({
    entryPoints: [path.join(probe.directory, "worker.mjs")],
    outfile: localWorker,
    bundle: true,
    platform: "neutral",
    format: "esm",
    external: ["cloudflare:workers", "node:*"],
    plugins: [
      {
        name: "no-browser",
        setup(b) {
          b.onResolve({ filter: /^@cloudflare\/playwright$/ }, () => ({
            path: "no-browser",
            namespace: "synthetic",
          }));
          b.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
            contents:
              "export async function launch(){throw Error('SYNTHETIC_SECRET_MUST_NOT_LEAK')}",
          }));
        },
      },
    ],
  });
  const { scannedPdf } = await import(pathToFileURL(localWorker));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = pdfjs.getDocument({
    data: scannedPdf(),
    disableFontFace: true,
  });
  const document = await loading.promise;
  assert.equal(document.numPages, 1);
  const page = await document.getPage(1);
  assert.equal((await page.getTextContent()).items.length, 0);
  assert.ok(
    (await page.getOperatorList()).fnArray.includes(
      pdfjs.OPS.paintImageXObject,
    ),
  );
  await loading.destroy();
  let outbound = 0;
  const mf = new Miniflare({
    modules: [
      {
        type: "ESModule",
        path: "worker.mjs",
        contents: fs.readFileSync(localWorker, "utf8"),
      },
    ],
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    bindings: {
      SYNTHETIC_BROWSER: "unavailable",
      PROBE_NONCE: config.vars.PROBE_NONCE,
    },
    log: new NoOpLog(),
    outboundService() {
      outbound++;
      throw Error("No remote calls");
    },
  });
  t.after(() => mf.dispose());
  assert.equal(
    (
      await mf.dispatchFetch(
        `https://synthetic.invalid/__ready/${config.vars.PROBE_NONCE}`,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await mf.dispatchFetch(
        `https://synthetic.invalid/__ready/${"0".repeat(64)}`,
      )
    ).status,
    404,
  );
  for (const format of ["docx", "pptx"]) {
    const response = await mf.dispatchFetch(
      `https://synthetic.invalid/${format}`,
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), {
      ok: true,
      format,
      units: 1,
      containsSyntheticText: true,
    });
  }
  assert.equal(
    (
      await mf.dispatchFetch("https://synthetic.invalid/docx", {
        method: "POST",
        body: "untrusted",
      })
    ).status,
    404,
  );
  assert.equal(
    (await mf.dispatchFetch("https://synthetic.invalid/other")).status,
    404,
  );
  for (const format of ["pdf", "image"]) {
    const response = await mf.dispatchFetch(
      `https://synthetic.invalid/${format}`,
    );
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), [
      "elapsedMs",
      "errorKind",
      "ok",
      "stage",
    ]);
    assert.equal(body.ok, false);
    assert.equal(body.stage, "browser_launch");
    assert.equal(body.errorKind, "error");
    assert.ok(Number.isInteger(body.elapsedMs));
    assert.doesNotMatch(JSON.stringify(body), /SYNTHETIC_SECRET_MUST_NOT_LEAK/);
  }

  assert.equal(outbound, 0);
});
