// Keep the native print path for selectable text. Direct download snapshots
// only the currently authorised document, locally, with no network renderer.
const width = 740,
  height = 1046,
  margin = 52;
const encode = (s: string) => new TextEncoder().encode(s);
function imagePdf(images: Uint8Array[]) {
  const parts: BlobPart[] = [],
    positions = [0];
  let offset = 0;
  function add(value: string | Uint8Array) {
    const bytes = typeof value === "string" ? encode(value) : value;
    parts.push(bytes as Uint8Array<ArrayBuffer>);
    offset += bytes.length;
  }
  function object(value: string, data?: Uint8Array) {
    const id = positions.length;
    positions.push(offset);
    add(id + " 0 obj\n" + value + "\n");
    if (data) {
      add("stream\n");
      add(data);
      add("\nendstream\n");
    }
    add("endobj\n");
  }
  add("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object(
    "<< /Type /Pages /Count " +
      images.length +
      " /Kids [" +
      images.map((_, i) => i * 3 + 3 + " 0 R").join(" ") +
      "] >>",
  );
  images.forEach((img, i) => {
    const n = i * 3 + 3;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /I ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`,
    );
    object(
      `<< /Type /XObject /Subtype /Image /Width ${width * 2} /Height ${height * 2} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>`,
      img,
    );
    const cmd = encode("q 595 0 0 842 0 0 cm /I Do Q");
    object("<< /Length " + cmd.length + " >>", cmd);
  });
  const start = offset;
  add("xref\n0 " + positions.length + "\n0000000000 65535 f \n");
  for (const p of positions.slice(1))
    add(String(p).padStart(10, "0") + " 00000 n \n");
  add(
    "trailer\n<< /Root 1 0 R /Size " +
      positions.length +
      " >>\nstartxref\n" +
      start +
      "\n%%EOF",
  );
  return new Blob(parts, { type: "application/pdf" });
}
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
export async function downloadPdf(source: HTMLElement, name: string) {
  const css =
    `*{box-sizing:border-box}body,article{margin:0}article{font:16px/1.58 Arial,sans-serif;width:636px;color:#152f47;background:white;overflow-wrap:anywhere}
 h2,h3,h4,p,figure,header,footer,.exam-lines{margin:0;padding:6px 0}
 header,footer,h3{border-bottom:1px solid #536675}h3{padding-top:18px}
 .exam-lines div{height:34px;border-bottom:1px solid #aaa}
 .exam-refs,footer,small{font-size:13px;color:#384457}
 figure{margin:auto;width:450px}figure p{font-size:13px;padding:0}figure p:nth-child(4){text-align:right}
 .study-text{white-space:pre-wrap}.study-math{display:inline-block;vertical-align:middle;white-space:normal}.study-math-block{display:block}
 ` + (source.querySelector(".katex") ? await mathCss() : "");
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:636px";
  const root = host.attachShadow({ mode: "closed" });
  const styles = document.createElement("style");
  styles.textContent = css;
  const clone = source.cloneNode(true) as HTMLElement;
  root.append(styles, clone);
  document.body.appendChild(host);
  try {
    await document.fonts.ready;
    for (const math of clone.querySelectorAll<HTMLElement>(".study-math")) {
      if (math.scrollWidth > 600)
        math.style.fontSize = String((16 * 600) / math.scrollWidth) + "px";
    }
    const blocks = [
      ...clone.querySelectorAll<HTMLElement>(
        "header,section>h3,section>h4,section>p,section>div>p,section>figure,section>div>.exam-lines,article>p,article>h3,.exam-index>h3,.exam-index>p,footer",
      ),
    ];
    const bounds = clone.getBoundingClientRect();
    const pages: number[] = [0];
    for (const block of blocks) {
      const rect = block.getBoundingClientRect();
      const top = rect.top - bounds.top;
      const max = height - margin * 2;
      if (
        block.matches(".exam-index + .exam-index > h3") &&
        top > pages.at(-1)! + 1
      )
        pages.push(top);
      // Keep titles with the first illustration or lines of the question.
      let next = block.nextElementSibling;
      let keep = 0;
      if (block.matches("h3,h4,.exam-ask")) {
        while (next?.matches("h4")) {
          keep += next.getBoundingClientRect().height;
          next = next.nextElementSibling;
        }
        keep += next?.matches("figure,.exam-lines")
          ? next.getBoundingClientRect().height
          : 45;
        if (keep + rect.height > max) keep = 0;
      }
      if (
        top + rect.height + keep > pages.at(-1)! + max &&
        top > pages.at(-1)! + 1
      )
        pages.push(top);
      // Split very long paragraphs at line boundaries.
      while (top + rect.height > pages.at(-1)! + max) {
        const y = pages.at(-1)! + max;
        const range = document.createRange();
        range.selectNodeContents(block);
        const line = [...range.getClientRects()].find(
          (r) => r.bottom - bounds.top > y,
        );
        const cut = line ? line.top - bounds.top : y;
        pages.push(cut > pages.at(-1)! + 10 ? cut : y);
      }
    }
    const xml = new XMLSerializer().serializeToString(clone);
    const images: Uint8Array[] = [];
    for (const [i, y] of pages.entries()) {
      const h = Math.min(
        height - margin * 2,
        (pages[i + 1] ?? bounds.height) - y,
      );
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 2}" height="${height * 2}" viewBox="0 0 ${width} ${height}"><foreignObject x="${margin}" y="${margin}" width="636" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml" style="overflow:hidden;height:${h}px"><style><![CDATA[${css}]]></style><div style="transform:translateY(-${y}px)">${xml}</div></div></foreignObject></svg>`;
      const img = new Image();
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width * 2;
      canvas.height = height * 2;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      ctx.font = "24px sans-serif";
      ctx.fillStyle = "#384457";
      ctx.fillText(
        "UNNCStudy     /     " + (i + 1) + "  ·  " + pages.length,
        margin * 2,
        canvas.height - 42,
      );
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.94),
      );
      if (!blob) throw Error();
      images.push(new Uint8Array(await blob.arrayBuffer()));
      canvas.width = 0;
    }
    const url = URL.createObjectURL(imagePdf(images));
    const a = document.createElement("a");
    a.href = url;
    a.download = name + ".pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } finally {
    host.remove();
  }
}
