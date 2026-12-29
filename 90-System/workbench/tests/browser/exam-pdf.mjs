// Standalone, offline acceptance. Run without arguments for the stress case
// or pass --replay /absolute/path/to/result.json from exam-live --api-only.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { createServer } from "vite";
import { getDocument, OPS, ImageKind } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  reportedModelUsage,
  summarizeModelUsage,
} from "../../lib/model-usage.mjs";

const {
  values: { replay },
} = parseArgs({ options: { replay: { type: "string" } } });
if (replay !== undefined)
  assert.ok(
    path.isAbsolute(replay),
    "--replay requires an absolute result.json path",
  );
const root = path.resolve(import.meta.dirname, "../..");
const result = replay ? JSON.parse(fs.readFileSync(replay, "utf8")) : stress();
const base =
  process.env.EXAM_SAMPLES || (replay ? path.dirname(replay) : os.tmpdir());
assert.ok(path.isAbsolute(base), "EXAM_SAMPLES must be absolute");
fs.mkdirSync(base, { recursive: true, mode: 0o700 });
const out = fs.mkdtempSync(path.join(base, "exam-pdf-"));
const summary = {
  source: replay ? "archive" : "stress",
  mode: result.mode,
  cache: cacheStats(result.usage),
  unsupportedParts: result.unsupportedParts || [],
  documents: [],
  complete: false,
};
const save = () =>
  fs.writeFileSync(
    path.join(out, "summary.json"),
    JSON.stringify(summary, null, 2),
  );
save();
console.log(out, JSON.stringify(summary.cache));
assert.ok(
  result.batch?.plan && result.books?.length,
  "Missing blueprint or reading data",
);

// The first call may already be warm. Measure reported cache hits and misses
// independently from request order. Never count absent telemetry as zero.
function cacheStats(usage = []) {
  const records = usage.map(({ model, usage: u }) =>
    reportedModelUsage({
      model,
      usage: {
        ...u,
        prompt_tokens: u?.prompt_tokens ?? u?.input_tokens,
        prompt_tokens_details:
          u?.prompt_tokens_details ?? u?.input_tokens_details,
      },
    }),
  );
  const measure = (rows) => {
    const { calls, promptTokens, cacheHitTokens, cacheMissTokens } =
      summarizeModelUsage(rows);
    const valid =
      rows.length > 0 &&
      rows.every(
        ({ promptTokens: p, cacheHitTokens: h, cacheMissTokens: m }) =>
          p > 0 &&
          (h !== null || m !== null) &&
          (h ?? 0) <= p &&
          (m ?? 0) <= p &&
          (h === null || m === null || h + m === p),
      );
    const hit = valid
      ? rows.reduce(
          (n, r) =>
            n + (r.cacheHitTokens ?? r.promptTokens - r.cacheMissTokens),
          0,
        )
      : null;
    return {
      calls,
      promptTokens,
      cacheHitTokens,
      cacheMissTokens,
      warmRatio: valid ? hit / promptTokens : "unknown",
      coldRatio: valid ? (promptTokens - hit) / promptTokens : "unknown",
    };
  };
  return {
    all: measure(records),
    analysis: measure(records.slice(0, 1)),
    firstUnit: measure(records.slice(1, 2)),
    laterUnits: measure(records.slice(2)),
  };
}

function stress() {
  const refs = [
    {
      source: 1,
      unit: "slide",
      page: 3,
      excerpt: "Balance supply and demand.",
    },
  ];
  const chart = {
    title: "Figure 1 · 市场均衡",
    x: "Quantity",
    y: "Price",
    lines: [
      {
        name: "Demand",
        points: [
          [0, 18],
          [5, 8],
          [9, 0],
        ],
      },
      {
        name: "Supply",
        points: [
          [0, 3],
          [5, 8],
          [9, 12],
        ],
      },
      {
        name: "Ceiling",
        points: [
          [0, 6],
          [9, 6],
        ],
      },
    ],
    caption: "The curves meet at five units. 交点价格是八。",
  };
  const formula = "$$P^*=\\frac{a d+b c}{b+d},\\qquad Q^*=\\frac{a-c}{b+d}$$";
  const paragraph =
    "For inverse demand $P=a-bQ$ and supply $P=c+dQ$, equate prices at the same quantity. Check that quantity is nonnegative and the clearing price satisfies both equations. 在同一交易量上比较买卖双方的价格。先求均衡数量，再把数量代回两条直线，核验单位和价格。";
  const chapter = {
    concepts: [
      {
        heading: "Clearing price · 均衡价格",
        body: [
          "x ≤ 5，x ≥ −3，x ≠ 0。符号表 ≤≥≠≈√∞∑∏∂∫↔⇒⇔∇∀∈∅ αβπΔ ℃‰ xⁿ Aᵀ xᵢ aₙ ⅓ ▼ ✓ ✗",
          formula,
          ...Array.from(
            { length: 16 },
            (_, i) => "Case " + (i + 1) + ". " + paragraph,
          ),
        ].join("\n"),
        chart,
        refs,
        example: "At $Q=5$, both curves give $P=8$. 代回两条曲线核验结果。",
        check: "Does a price ceiling of six bind? 会，因为六低于均衡价格。",
      },
    ],
    gaps: "",
    index: Array.from({ length: 20 }, (_, i) => ({
      name: "Model " + String(i + 1).padStart(2, "0"),
      detail:
        "For positive slopes in absolute value and a greater demand intercept, the intersection is given by " +
        formula +
        " 验算时保持价格单位一致。",
      refs,
      kind: "formula",
    })),
  };
  return {
    mode: "notes",
    batch: {
      input: { mode: "notes" },
      sources: [{ title: "市场模型 Market slides.pptx" }],
      plan: {
        sections: [],
        topics: ["Market equilibrium · 市场均衡"],
        excluded: "Taxation",
        unknown: "",
      },
    },
    books: [
      {
        notes: { questions: [], chapter },
        index: {
          questions: [],
          overview: [{ index: chapter.index, figures: [{ chart, refs }] }],
        },
      },
    ],
  };
}

async function check(file, part) {
  const job = getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: true,
    verbosity: 0,
  });
  try {
    const doc = await job.promise;
    assert.equal((await doc.getMetadata()).info.Author, "SaliStudy");
    let equations = 0,
      tablePages = 0;
    const text = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      assert.ok(
        Math.abs(width - 595.28) < 1 && Math.abs(height - 841.89) < 1,
        "Expected portrait A4",
      );
      const items = (await page.getTextContent()).items.filter((t) =>
        t.str?.trim(),
      );
      const region = (filter) =>
        items
          .filter((t) => filter(t.transform[5]))
          .map((t) => t.str)
          .join("")
          .replace(/\s+/gu, "");
      assert.match(
        region((y) => y > 795),
        /SaliStudy\/Independentpractice/,
      );
      const footer = region((y) => y < 48);
      assert.ok(
        footer.endsWith("自主练习材料·非官方试卷" + n + "/" + doc.numPages),
        "Unexpected footer on page " + n + " " + footer,
      );
      const body = region((y) => y >= 48 && y <= 795);
      text.push(body);
      assert.ok(body.length, "Empty page " + n);
      assert.doesNotMatch(body, /\uFFFD/);
      for (const t of items)
        assert.ok(
          t.transform[4] >= 0 && t.transform[4] + t.width <= width + 1,
          "Text outside page " + n,
        );
      if (!replay && part === "index" && /Model\d+/.test(body)) {
        assert.ok(
          body.includes("主题公式、定义与适用条件出处"),
          "Missing repeated table header",
        );
        tablePages++;
      }
      if (!replay && body.includes("Figure1")) {
        for (const label of ["Demand", "Supply", "Ceiling", "交点价格是八"])
          assert.ok(body.includes(label), "Split chart " + label);
      }
      const ops = await page.getOperatorList();
      let painted = "";
      for (const [i, op] of ops.fnArray.entries()) {
        if (op === OPS.showText) {
          painted += ops.argsArray[i][0].map((g) => g.unicode ?? "").join("");
          assert.ok(
            ops.argsArray[i][0].every(
              (g) =>
                typeof g === "number" ||
                (g.originalCharCode !== 0 &&
                  g.unicode !== "\0" &&
                  g.unicode !== "�"),
            ),
            "Missing PDF glyph on page " + n,
          );
        }
        if (op !== OPS.paintImageXObject) continue;
        const [id] = ops.argsArray[i];
        const objs = id.startsWith("g_") ? page.commonObjs : page.objs;
        const img = await new Promise((resolve) => objs.get(id, resolve));
        const rgba = img.kind === ImageKind.RGBA_32BPP;
        assert.ok(
          img.data.some(
            (v, k) =>
              v < 160 &&
              (!rgba || (k % 4 !== 3 && img.data[k - (k % 4) + 3] > 100)),
          ),
          "Blank equation on page " + n,
        );
        equations++;
      }
      // Check the text actually painted, independently of /ActualText.
      if (!replay) assert.doesNotMatch(painted, /U\+[0-9A-F]{4,6}/u);
      // Font subsetting can leave extractable text but no visible glyphs.
      // The first six Chinese footer characters occupy x=56..107 pt.
      if (n === 1 || !replay) {
        const viewport = page.getViewport({ scale: 2 });
        const target = doc.canvasFactory.create(
          Math.ceil(viewport.width),
          Math.ceil(viewport.height),
        );
        try {
          const { context } = target;
          await page.render({ canvasContext: context, viewport }).promise;
          fs.writeFileSync(
            file.slice(0, -4) + "-p" + n + ".png",
            context.canvas.toBuffer("image/png"),
          );
          const { data } = context.getImageData(112, 1599, 102, 32);
          assert.ok(
            data.filter((v, i) => i % 4 === 0 && v < 160).length > 55,
            "Invisible Chinese footer on page " + n,
          );
        } finally {
          doc.canvasFactory.destroy(target);
        }
      }
      page.cleanup();
    }
    const joined = text.join("");
    if (!replay) {
      assert.ok(doc.numPages > 1 && equations >= 17);
      assert.ok(joined.includes("Figure1") && joined.includes("市场均衡"));
      if (part === "notes") {
        assert.ok(joined.includes("Case16.") && joined.includes("即时自测"));
        assert.ok(joined.includes("≤≥≠≈√∞∑∏∂∫↔⇒⇔∇∀∈∅αβπΔ℃‰"));
      }
      if (part === "index")
        assert.ok(tablePages >= 2 && joined.includes("Model20"));
    }
    return {
      name: path.basename(file),
      pages: doc.numPages,
      equations,
      tablePages,
    };
  } finally {
    await job.destroy();
  }
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "exam-vite-"));
let server, browser;
try {
  server = await createServer({
    root,
    configFile: false,
    envDir: false,
    cacheDir: directory,
    server: {
      host: "127.0.0.1",
      fs: {
        allow: [
          path.join(root, "app"),
          path.join(root, "lib"),
          path.join(root, "node_modules"),
          fs.realpathSync(path.join(root, "node_modules")),
          directory,
        ],
      },
      port: 0,
      watch: null,
      hmr: false,
      open: false,
    },
    optimizeDeps: {
      noDiscovery: true,
      include: ["pdfkit/js/pdfkit.standalone", "katex", "zod", "fflate"],
    },
    plugins: [
      {
        name: "exam-pdf",
        configureServer(v) {
          v.middlewares.use("/offline", (_q, r) => {
            r.setHeader("Content-Type", "text/html");
            r.end("<!doctype html><html><head></head><body></body></html>");
          });
        },
      },
    ],
  });
  await server.listen();
  const url = server.resolvedUrls.local[0],
    origin = new URL(url).origin;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  });
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.on("response", (r) => {
    if (!r.ok()) console.error(r.status(), r.url());
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(url + "offline");
  await page.evaluate(async () => {
    await import("/node_modules/katex/dist/katex.min.css");
    await import("/app/exams/pdf.ts");
  });
  if (!replay) {
    // Do not depend on wall-clock time. A browser can delay canvas.toBlob
    // until the next idle period for *each* equation. Short formulae must
    // finish independently of that callback, with no missing images.
    const probe = await page.evaluate(async () => {
      const { typesetMath } = await import("/app/exams/print-math.ts");
      const native = HTMLCanvasElement.prototype.toBlob;
      let idle = 0;
      try {
        HTMLCanvasElement.prototype.toBlob = function (cb, ...args) {
          idle++;
          return native.call(this, cb, ...args);
        };
        const expressions = Array.from(
          { length: 100 },
          (_, i) => "$x_{" + i + "}=" + (i + 1) + "$",
        );
        const result = await typesetMath(expressions);
        const valid = [...result.values()].filter(
          ({ bytes }) => new DataView(bytes).getUint32(0) === 0x89504e47,
        ).length;
        return { valid, idle };
      } finally {
        HTMLCanvasElement.prototype.toBlob = native;
      }
    });
    assert.deepEqual(probe, { valid: 100, idle: 0 });
  }
  const course =
    result.subject === "math"
      ? "数学 · Quantitative methods"
      : "经济学 · Market decisions";
  for (const [i, parts] of result.books.entries()) {
    for (const [part, reading] of Object.entries(parts)) {
      assert.ok(
        [
          "paper",
          "sheet",
          "key",
          "review",
          "formula",
          "notes",
          "index",
        ].includes(part),
      );
      const book = i + 1,
        file = path.join(out, book + "-" + part + ".pdf");
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 120000 }),
        page.evaluate(
          async (edition) => {
            const { downloadPdf } = await import("/app/exams/pdf.ts");
            await downloadPdf(edition);
          },
          { batch: result.batch, course, reading, book, part },
        ),
      ]);
      await download.saveAs(file);
      const report = await check(file, part);
      console.log(report);
      summary.documents.push(report);
      save();
    }
  }
  assert.ok(summary.documents.length);
  summary.complete = true;
  save();
} finally {
  await browser?.close();
  await server?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
