import { renderStudyMath, splitStudyMath } from "../../lib/study-math";
async function mathCss() {
  const rules: string[] = [];
  const fonts: Promise<string>[] = [];
  for (const style of document.styleSheets) {
    if (style.href && new URL(style.href).origin !== location.origin) continue;
    for (const rule of style.cssRules) {
      if (rule.cssText.includes(".katex")) rules.push(rule.cssText);
      if (rule instanceof CSSFontFaceRule && rule.cssText.includes("KaTeX")) {
        const url = rule.style
          .getPropertyValue("src")
          .match(/url\(["']?([^"')]+\.woff2)/)?.[1];
        if (!url) continue;
        const resolved = new URL(url, style.href ?? location.href);
        if (resolved.origin !== location.origin) continue;
        fonts.push(
          fetch(resolved, { cache: "force-cache" }).then(async (r) => {
            if (!r.ok) throw Error();
            const bytes = new Uint8Array(await r.arrayBuffer());
            let s = "";
            for (const v of bytes) s += String.fromCharCode(v);
            return (
              "@font-face{font-family:" +
              rule.style.fontFamily +
              ";font-style:" +
              rule.style.fontStyle +
              ";font-weight:" +
              rule.style.fontWeight +
              ";src:url(data:font/woff2;base64," +
              btoa(s) +
              ")}"
            );
          }),
        );
      }
    }
  }
  return rules.concat(await Promise.all(fonts)).join("\n");
}
// Chromium can defer each toBlob to a separate idle period. Hundreds of
// small equations then take minutes in an otherwise responsive page. Encode
// one small, bounded glyph image immediately. Keep the async path for large
// displays so their full pixel buffers never become large base64 strings.
async function equationPng(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  if (canvas.width * canvas.height <= 512 * 512) {
    const prefix = "data:image/png;base64,";
    const url = canvas.toDataURL("image/png");
    if (url.startsWith(prefix)) {
      const binary = atob(url.slice(prefix.length));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }
  }
  const png = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!png) throw Error("Equation encoding failed");
  return png.arrayBuffer();
}

// Only individual equations need KaTeX's browser layout. Body text, diagrams,
// rules, tables and running heads are drawn as native PDF objects.
export type Equation = { bytes: ArrayBuffer; width: number; height: number };
let cachedStyles: Promise<string> | undefined;
export async function typesetMath(input: unknown, signal?: AbortSignal) {
  const found = new Map<string, { expression: string; display: boolean }>();
  function inspect(value: unknown) {
    if (value && typeof value === "object")
      Object.values(value).forEach(inspect);
    if (typeof value !== "string") return;
    for (const p of splitStudyMath(value))
      if (p.expression)
        found.set(p.raw, { expression: p.expression, display: !!p.display });
  }
  inspect(input);
  const result = new Map<string, Equation>();
  if (!found.size) return result;
  const css =
    (await (cachedStyles ??= mathCss().catch((error) => {
      cachedStyles = undefined;
      throw error;
    }))) +
    " .katex-display{margin:0}.katex{font-size:1em}.katex-display>.katex{text-align:left} .expression{display:inline-block;padding:3px;font:20px serif;white-space:nowrap}";
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:max-content";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style"),
    el = document.createElement("span");
  style.textContent = css;
  el.className = "expression";
  root.append(style, el);
  document.body.appendChild(host);
  try {
    for (const [raw, { expression, display }] of found) {
      signal?.throwIfAborted();
      const html = renderStudyMath(expression, display);
      if (!html) continue;
      el.innerHTML = html;
      el.getBoundingClientRect();
      await document.fonts.ready;
      const w = Math.ceil(el.getBoundingClientRect().width) + 2,
        h = Math.ceil(el.getBoundingClientRect().height) + 2;
      const zoom = Math.min(3, 4000 / w, 3000 / h);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(zoom * w);
      canvas.height = Math.ceil(zoom * h);
      const img = new Image();
      const xml = new XMLSerializer().serializeToString(el);
      // WebKit may rasterise foreignObject at its unscaled CSS size when a
      // smaller viewBox is stretched. Keep SVG units equal to canvas pixels
      // and apply the supersampling transform inside the XHTML layer.
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${canvas.width} ${canvas.height}">` +
        `<foreignObject width="100%" height="100%">` +
        `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;transform-origin:0 0;transform:scale(${zoom})"><style><![CDATA[` +
        css +
        "]]></style>" +
        xml +
        "</div></foreignObject></svg>";
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await img.decode();
      signal?.throwIfAborted();
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      try {
        const bytes = await equationPng(canvas);
        signal?.throwIfAborted();
        result.set(raw, { bytes, width: w / 20, height: h / 20 });
      } finally {
        canvas.width = 0;
      }
    }
  } finally {
    host.remove();
  }
  return result;
}
