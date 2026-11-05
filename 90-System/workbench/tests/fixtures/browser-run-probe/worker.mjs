// This preview-only probe contains no route to application data or AI models.
// It operates on a fixed synthetic 1px PNG and needs only a Browser Run binding.
import { launch } from "@cloudflare/playwright";
import { createBrowserRunRangeRenderers } from "../../../cloud/intake/large-range-browser-run";

export default {
  async fetch(request, env) {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/")
      return new Response("Not found", { status: 404 });
    const bytes = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4nAEFAPr/AP////8J+wP9VTpU8gAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    )
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("");
    const source = {
      byteLength: bytes.length,
      serverSha256: digest,
      async read(offset, length) {
        return bytes.slice(offset, offset + length);
      },
    };
    const renderer = createBrowserRunRangeRenderers(
      env.SYNTHETIC_BROWSER,
      (binding, options) => launch(binding, options),
      {
        pdfModule: new Uint8Array(),
        pdfWorker: new Uint8Array(),
        pdfModuleSha256: "",
        pdfWorkerSha256: "",
      },
    );
    try {
      const result = await renderer.image.render(
        source,
        "synthetic.png",
        request.signal,
      );
      return Response.json({
        ok: true,
        sourceType: result.sourceMediaType,
        previewType: result.mediaType,
        previewBytes: result.bytes.length,
      });
    } catch {
      return Response.json(
        { ok: false, stage: "browser_render" },
        { status: 503 },
      );
    }
  },
};
