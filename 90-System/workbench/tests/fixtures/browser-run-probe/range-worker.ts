// Preview-only probe: fixed synthetic bytes, no request body, application data,
// external model, D1, R2 or production binding is accessed.
import { launch } from "@cloudflare/playwright";
import { createBrowserRunRangeRenderers } from "../../../cloud/intake/large-range-browser-run";
import { parseLargeOfficeRanges } from "../../../lib/intake/parsing";
import { officeSample } from "../stage2-dataset.mjs";
import { builtRangePdfAssets } from "virtual:workbench-range-pdf-assets";

export function scannedPdf(): Uint8Array {
  const pixels = "\xff\xff\xff";
  const content = "q 64 0 0 64 0 0 cm /Im0 Do Q";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 64 64] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\n${pixels}\nendstream`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((x) => `${String(x).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(pdf, (c) => c.charCodeAt(0));
}
async function fixedSource(bytes: Uint8Array) {
  const hash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ),
  )
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  return {
    byteLength: bytes.length,
    serverSha256: hash,
    async read(offset: number, length: number) {
      return bytes.slice(offset, offset + length);
    },
  };
}
export default {
  async fetch(
    request: Request,
    env: { SYNTHETIC_BROWSER: unknown; PROBE_NONCE?: string },
  ) {
    const path = new URL(request.url).pathname;
    if (
      request.method === "GET" &&
      /^[a-f0-9]{64}$/.test(env.PROBE_NONCE ?? "") &&
      path === `/__ready/${env.PROBE_NONCE}`
    )
      return new Response(env.PROBE_NONCE);
    if (
      request.method !== "GET" ||
      !["/pdf", "/docx", "/pptx", "/image"].includes(path)
    )
      return new Response("Not found", { status: 404 });
    let stage = "prepare";
    const started = performance.now();
    try {
      if (path === "/docx" || path === "/pptx") {
        const extension = path.slice(1),
          source = await fixedSource(officeSample(extension));
        stage = "office_parse";
        const value = await parseLargeOfficeRanges(
          source,
          `synthetic.${extension}`,
          request.signal,
        );
        return Response.json({
          ok: true,
          format: extension,
          units: value.pages.length,
          containsSyntheticText: value.pages.some((page) =>
            page.text.includes("SYNTHETIC"),
          ),
        });
      }
      stage = "pdf_assets";
      // PNG does not need the 3.5 MB PDF engine. Keep the probe's image path
      // identical to the previously successful standalone image probe.
      const assets =
        path === "/pdf"
          ? builtRangePdfAssets()
          : {
              pdfModule: new Uint8Array(),
              pdfWorker: new Uint8Array(),
              pdfModuleSha256: "",
              pdfWorkerSha256: "",
            };
      stage = "renderer_setup";
      const renderer = createBrowserRunRangeRenderers(
        env.SYNTHETIC_BROWSER,
        async (binding, options) => {
          stage = "browser_launch";
          const browser = await launch(binding as never, options);
          stage = path === "/pdf" ? "pdf_render" : "image_render";
          return browser as never;
        },
        assets,
      );
      if (path === "/pdf") {
        const value = await renderer.pdf.render(
          await fixedSource(scannedPdf()),
          1,
          request.signal,
        );
        return Response.json({
          ok: true,
          format: "scanned_pdf",
          page: value.page,
          pageCount: value.pageCount,
          mediaType: value.mediaType,
          previewBytes: value.bytes.length,
        });
      }
      const bytes = Uint8Array.from(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4nAEFAPr/AP////8J+wP9VTpU8gAAAABJRU5ErkJggg==",
          "base64",
        ),
      );
      const value = await renderer.image.render(
        await fixedSource(bytes),
        "synthetic.png",
        request.signal,
      );
      return Response.json({
        ok: true,
        format: "png",
        sourceType: value.sourceMediaType,
        previewType: value.mediaType,
        previewBytes: value.bytes.length,
      });
    } catch (error) {
      // Only fixed stage/error categories are returned. Provider error text,
      // stack, URLs, request headers, assets, credentials and source bytes are
      // never exposed by this synthetic-only route.
      const name = error instanceof Error ? error.name : "unknown";
      const errorKind = [
        "TypeError",
        "RangeError",
        "AbortError",
        "TimeoutError",
      ].includes(name)
        ? name
        : "error";
      const elapsedMs = Math.min(
        120000,
        Math.max(0, Math.round(performance.now() - started)),
      );
      return Response.json(
        { ok: false, stage, errorKind, elapsedMs },
        { status: 503 },
      );
    }
  },
};
