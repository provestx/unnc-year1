/// <reference types="pdfkit" />
/// <reference types="vite/client" />
import { unzlibSync } from "fflate";
import PDFDocument from "pdfkit/js/pdfkit.standalone";
import checks from "@fontsource/noto-serif-sc/files/noto-serif-sc-87-400-normal.woff?url";
import triangles from "@fontsource/noto-serif-sc/files/noto-serif-sc-105-400-normal.woff?url";
import units from "@fontsource/noto-serif-sc/files/noto-serif-sc-107-400-normal.woff?url";
import accents from "@fontsource/noto-serif-sc/files/noto-serif-sc-91-400-normal.woff?url";
import symbols from "@fontsource/noto-sans-math/files/noto-sans-math-math-400-normal.woff?url";
import regular from "@fontsource/noto-serif-sc/files/noto-serif-sc-chinese-simplified-400-normal.woff?url";
import bold from "@fontsource/noto-serif-sc/files/noto-serif-sc-chinese-simplified-700-normal.woff?url";
import { splitStudyMath } from "../../lib/study-math";
import { typesetMath, type Equation } from "./print-math";

const left = 56,
  top = 64,
  bottom = 776,
  width = 483;
type Style = {
  size?: number;
  bold?: boolean;
  indent?: number;
  right?: number;
  gap?: number;
  color?: string;
  center?: boolean;
  keep?: number;
  mark?: string;
};
type Word = {
  text: string;
  font: string;
  w: number;
  img?: Equation;
  actual?: string;
  shift?: number;
  fraction?: [number, number];
  h: number;
};
type Row = { words: Word[]; w: number; h: number; center: boolean };
type PageDoc = PDFKit.PDFDocument;
// Immutable same-origin assets only. PDFKit documents and private text
// stay separate. A transient load failure must not poison the next export.
const fonts = new Map<string, Promise<Uint8Array>>();
function localFont(url: string) {
  const cached = fonts.get(url);
  if (cached) return cached;
  const request = loadFont(url).catch((error) => {
    fonts.delete(url);
    throw error;
  });
  fonts.set(url, request);
  return request;
}

async function loadFont(url: string) {
  if (new URL(url, location.href).origin !== location.origin) throw Error();
  const response = await fetch(url, {
    cache: "force-cache",
    redirect: "error",
  });
  if (!response.ok) throw Error("Font unavailable");
  // PDFKit's WOFF reader reinflates large glyph tables per character.
  // Rebuild the sfnt directory once from our bundled WOFF 1 assets.
  const data = new DataView(await response.arrayBuffer());
  const count = data.getUint16(12);
  const size = data.getUint32(16);
  if (data.getUint32(0) !== 0x774f4646 || size > 8_000_000)
    throw Error("Invalid font");
  const bytes = new Uint8Array(size);
  const font = new DataView(bytes.buffer);
  const power = Math.floor(Math.log2(count));
  font.setUint32(0, data.getUint32(4));
  font.setUint16(4, count);
  font.setUint16(6, 16 << power);
  font.setUint16(8, power);
  font.setUint16(10, count * 16 - (16 << power));
  let offset = 12 + 16 * count;
  for (let i = 0; i < count; i++) {
    const source = 44 + i * 20,
      dest = 12 + i * 16;
    const start = data.getUint32(source + 4),
      compressed = data.getUint32(source + 8),
      length = data.getUint32(source + 12);
    font.setUint32(dest, data.getUint32(source));
    font.setUint32(dest + 4, data.getUint32(source + 16));
    font.setUint32(dest + 8, offset);
    font.setUint32(dest + 12, length);
    const table = new Uint8Array(data.buffer, start, compressed);
    bytes.set(compressed === length ? table : unzlibSync(table), offset);
    offset += (length + 3) & ~3;
  }
  return bytes;
}

export async function createPaper(
  input: unknown,
  title: string,
  header: string,
  signal?: AbortSignal,
) {
  const [roman, heavy, math, unitFont, extra, tick, pointer, equations] =
    await Promise.all([
      localFont(regular),
      localFont(bold),
      localFont(symbols),
      localFont(units),
      localFont(accents),
      localFont(checks),
      localFont(triangles),
      typesetMath(input, signal),
    ]);
  signal?.throwIfAborted();
  const doc = new PDFDocument({
    size: "A4",
    autoFirstPage: false,
    margin: 0,
    bufferPages: true,
    info: {
      Title: title,
      Author: "SaliStudy",
      Subject: "Independent study materials",
    },
  });
  doc.registerFont("SC", roman);
  doc.registerFont("SC-Bold", heavy);
  doc.registerFont("Symbols", math);
  doc.registerFont("Units", unitFont);
  doc.registerFont("Extra", extra);
  doc.registerFont("Check", tick);
  doc.registerFont("Triangle", pointer);
  const chunks: BlobPart[] = [];
  const content = new Promise<Blob>((resolve, reject) => {
    doc.on("data", (chunk: Uint8Array) => chunks.push(new Uint8Array(chunk)));
    doc.on("error", reject);
    doc.on("end", () => resolve(new Blob(chunks, { type: "application/pdf" })));
  });
  return new Paper(doc, equations, header, content);
}

export class Paper {
  y = top;
  constructor(
    readonly doc: PageDoc,
    private equations: Map<string, Equation>,
    private header: string,
    private content: Promise<Blob>,
  ) {
    this.newPage();
  }
  newPage() {
    this.doc.addPage();
    this.y = top;
  }
  need(n: number) {
    if (this.y + n > bottom && this.y > top) this.newPage();
  }
  gap(n = 8) {
    this.y += n;
  }
  rule(y = this.y, w = width, x = left, weight = 0.65, color = "#202020") {
    this.doc
      .save()
      .lineWidth(weight)
      .moveTo(x, y)
      .lineTo(x + w, y)
      .stroke(color)
      .restore();
  }
  // PDFKit does not choose a fallback face. Inspect each local font's cmap
  // before measuring a run, then draw with the same face and advance.
  private supports(font: string, value: string) {
    const loaded = this.doc.font(font) as PageDoc & {
      _font: { font: { hasGlyphForCodePoint(code: number): boolean } };
    };
    return loaded._font.font.hasGlyphForCodePoint(value.codePointAt(0)!);
  }
  private words(value: string, size: number, isBold: boolean, max: number) {
    const parts = splitStudyMath(value);
    const rows: Row[] = [];
    let row: Row = { words: [], w: 0, h: size * 1.5, center: false };
    const next = () => {
      if (row.words.length) rows.push(row);
      row = { words: [], w: 0, h: size * 1.5, center: false };
    };
    const add = (word: Word) => {
      if (row.w + word.w > max) {
        // Move a short preceding token with closing punctuation instead
        // of leaving a full stop alone on a new line.
        const last = row.words.at(-1);
        if (
          last &&
          row.words.length > 1 &&
          /^[。，、！？；：）】”]$/u.test(word.text) &&
          last.w + word.w <= max &&
          last.text !== " "
        ) {
          row.words.pop();
          row.w -= last.w;
          next();
          row.words.push(last);
          row.h = Math.max(row.h, last.h);
          row.w = last.w;
        } else next();
      }
      if (!row.w && word.text === " ") return;
      row.w += word.w;
      row.h = Math.max(row.h, word.h);
      row.words.push(word);
    };
    const text = (t: string) => {
      if (t === "\n") {
        next();
        return;
      }
      let font = isBold ? "SC-Bold" : "SC";
      let actual: string | undefined, shift: number | undefined;
      if (/[^ -~]/u.test(t)) {
        if (/^\s$/u.test(t)) t = " ";
        else if (/\p{Cf}|[\ufe0e\ufe0f]/u.test(t)) return;
        else if (!this.supports(font, t)) {
          const faces = [
            font,
            "Symbols",
            "Units",
            "Extra",
            "Check",
            "Triangle",
          ];
          const fallback = faces
            .slice(1)
            .find((name) => this.supports(name, t));
          if (fallback) font = fallback;
          else {
            actual = t;
            const plain = t.normalize("NFKC");
            const sub = /[₀-ₜᵢ-ᵪⱼ]/u.test(t);
            const script = sub || /[⁰-ⁿᴬ-ᵡᶛ-ᶿʰ-ʸˠ-ˤ]/u.test(t);
            const face =
              script &&
              plain !== t &&
              Array.from(plain).length === 1 &&
              faces.find((name) => this.supports(name, plain));
            if (face) {
              font = face;
              shift = sub ? 0.23 : -0.35;
              t = plain;
            } else if (/^\d⁄\d+$/u.test(plain)) {
              // The bundled faces lack several vulgar fractions. Keep the
              // numerator, fraction bar and denominator together as one run.
              const [a, b] = plain.split("⁄");
              const face = this.doc.font(font);
              const first = face.fontSize(size * 0.7).widthOfString(a);
              const second = first + face.fontSize(size).widthOfString("/");
              const w = second + face.fontSize(size * 0.7).widthOfString(b);
              add({
                font,
                text: a + "/" + b,
                w,
                h: size * 1.5,
                actual,
                fraction: [first, second],
              });
              return;
            } else if (/[✗✘]/u.test(t)) {
              add({ font, text: t, w: size * 0.84, h: size * 1.5, actual });
              return;
            } else {
              // Preserve a rare unsupported scalar explicitly instead of
              // silently emitting glyph zero (or a misleading blank).
              t =
                "U+" +
                t.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
            }
          }
        }
      }
      const w = this.doc
        .font(font)
        .fontSize(shift ? size * 0.72 : size)
        .widthOfString(t);
      if (w > max && t.length > 1) {
        for (const c of Array.from(t)) text(c);
        return;
      }
      add({ font, text: t, w, h: size * 1.5, actual, shift });
    };
    for (const p of parts) {
      const img = this.equations.get(p.raw);
      if (img) {
        const factor = Math.min(size, max / img.width, 450 / img.height);
        if (p.display) next();
        add({
          img,
          text: p.raw,
          font: "",
          w: factor * img.width,
          h: factor * img.height + 3,
        });
        if (p.display) {
          row.center = true;
          next();
        }
      } else {
        const tokens = p.raw
          .replace(/\r\n?/g, "\n")
          .replace(/[ \t]+/g, " ")
          .match(/[!-~]+|[^!-~]/gu);
        for (const t of tokens ?? []) text(t);
      }
    }
    next();
    return rows;
  }
  private draw(
    row: Row,
    x: number,
    y: number,
    size: number,
    color = "#151515",
  ) {
    let cursor = x;
    for (const w of row.words) {
      if (w.img) {
        this.doc.markContent("Span", { actual: w.text });
        // PDF readers may ignore ActualText when an image is the only
        // operator in a span. Anchor the original formula on its baseline.
        this.doc
          .font("SC")
          .fontSize(size)
          .text(" ", cursor, y + row.h / 2 + size * 0.33, {
            baseline: "alphabetic",
            lineBreak: false,
          });
        this.doc.image(w.img.bytes, cursor, y + 1.5, {
          width: w.w,
          height: w.h - 3,
        });
        this.doc.endMarkedContent();
      } else if (w.text !== " ") {
        if (w.actual) this.doc.markContent("Span", { actual: w.actual });
        const baseline = y + row.h / 2 + size * 0.33;
        const write = (
          text: string,
          offset: number,
          scale: number,
          shift: number,
        ) =>
          this.doc
            .font(w.font)
            .fontSize(size * scale)
            .fillColor(color)
            .text(text, cursor + offset, baseline + size * shift, {
              lineBreak: false,
              baseline: "alphabetic",
            });
        if (w.text === "✗" || w.text === "✘") {
          // Anchor ActualText to a selectable space, since PDF readers
          // skip replacement text on paths without any text operators.
          write(" ", 0, 1, 0);
          // Ballot cross with unequal hand-drawn strokes, distinct from ×.
          this.doc
            .save()
            .translate(cursor, baseline)
            .scale(size)
            .lineCap("round")
            .lineWidth(w.text === "✘" ? 0.15 : 0.105)
            .moveTo(0.17, -0.6)
            .bezierCurveTo(0.38, -0.52, 0.38, -0.18, 0.65, -0.04)
            .moveTo(0.71, -0.74)
            .bezierCurveTo(0.48, -0.63, 0.33, -0.3, 0.1, -0.04)
            .stroke(color)
            .restore();
        } else if (w.fraction) {
          const [a, b] = w.text.split("/");
          write(a, 0, 0.7, -0.33);
          write("/", w.fraction[0], 1, 0);
          write(b, w.fraction[1], 0.7, 0);
        } else write(w.text, 0, w.shift ? 0.72 : 1, w.shift ?? 0);
        if (w.actual) this.doc.endMarkedContent();
      }
      cursor += w.w;
    }
  }
  label(
    text: string,
    x: number,
    y: number,
    limit: number,
    size = 10,
    bold = false,
    align: "left" | "right" | "center" = "left",
  ) {
    let row = this.words(text, size, bold, 99999)[0];
    if (!row) return;
    if (row.w > limit) {
      size *= limit / row.w;
      row = this.words(text, size, bold, 99999)[0];
    }
    this.draw(
      row,
      x +
        (align === "right"
          ? limit - row.w
          : align === "center"
            ? (limit - row.w) / 2
            : 0),
      y,
      size,
    );
  }
  height(value: string, s: Style = {}): number {
    const max = width - (s.indent ?? 0) - (s.right ?? (s.mark ? 55 : 0));
    const rows = this.words(value, s.size ?? 11.5, !!s.bold, max);
    return rows.length ? rows.reduce((v, r) => v + r.h, 0) + (s.gap ?? 6) : 0;
  }
  para(value: string, s: Style = {}) {
    const x = left + (s.indent ?? 0),
      max = width - (s.indent ?? 0) - (s.right ?? (s.mark ? 55 : 0)),
      size = s.size ?? 11.5;
    const rows = this.words(value, size, !!s.bold, max);
    if (!rows.length) return;
    const total = rows.reduce((v, r) => v + r.h, 0);
    this.need((total < 180 ? total : rows[0].h * 2) + (s.keep ?? 0));
    rows.forEach((r, i) => {
      this.need(r.h + (i === rows.length - 2 ? rows[i + 1].h : 0));
      this.draw(
        r,
        x + (s.center || r.center ? (max - r.w) / 2 : 0),
        this.y,
        size,
        s.color,
      );
      if (!i && s.mark)
        this.label(s.mark, left + width - 52, this.y, 52, 11, true, "right");
      this.y += r.h;
    });
    this.y += s.gap ?? 6;
  }
  heading(title: string) {
    this.need(84);
    this.gap(9);
    this.para(title, { size: 15, bold: true, gap: 4, keep: 48 });
    this.rule();
    this.gap(10);
  }
  table(head: string[], data: string[][], ratios: number[]) {
    const col = ratios.map((r) => r * width),
      size = 10;
    const measure = (cells: string[], header = false) => {
      const layout = cells.map((cell, i) =>
        this.words(cell, size, header, col[i] - 10),
      );
      const height =
        Math.max(...layout.map((a) => a.reduce((v, r) => v + r.h, 0))) + 10;
      return { cells, layout, height };
    };
    const heading = measure(head, true);
    const row = (
      { cells, layout, height }: ReturnType<typeof measure>,
      keep = 0,
    ) => {
      if (cells !== head && height <= 620 && this.y + height + keep > bottom) {
        this.newPage();
        start();
      }
      if (height > 620) {
        cells.forEach((c, i) => this.para(head[i] + "  " + c, { size }));
        return;
      }
      let x = left;
      layout.forEach((rows, i) => {
        let y = this.y + 5;
        for (const r of rows) {
          this.draw(r, x + 5, y, size);
          y += r.h;
        }
        x += col[i];
      });
      this.y += height;
    };
    const start = () => {
      this.rule(this.y, width, left, 1);
      row(heading);
      this.rule(this.y, width, left, 0.4);
    };
    // Keep a short table intact, or at least keep the final two rows
    // together under their repeated header when they fit on one page.
    const rows = data.map((cells) => measure(cells));
    const total = rows.reduce((h, r) => h + r.height, heading.height);
    const pair =
      rows.length >= 2 ? rows.at(-1)!.height + rows.at(-2)!.height : 0;
    this.need(
      total <= 285
        ? total
        : Math.min(bottom - top, heading.height + (rows[0]?.height ?? 0)),
    );
    start();
    for (const [i, r] of rows.entries())
      row(
        r,
        i === rows.length - 2 && pair + heading.height <= bottom - top
          ? rows[i + 1].height
          : 0,
      );
    this.rule(this.y, width, left, 1);
    this.gap(14);
  }
  async finish(reminder?: string) {
    const { count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      this.doc.switchToPage(i);
      this.label("SaliStudy    /    Independent practice", left, 28, 185, 9);
      this.label(this.header, left + 197, 28, width - 197, 9, false, "right");
      this.rule(46, width, left, 0.5);
      this.rule(794, width, left, 0.5);
      this.label(
        reminder && i === count - 1
          ? reminder + "   ·   自主练习材料    ·    非官方试卷"
          : "自主练习材料    ·    非官方试卷",
        left,
        801,
        380,
        8.5,
      );
      this.label(
        [i + 1, count].join("    /    "),
        left + width - 90,
        800,
        90,
        10,
        false,
        "right",
      );
    }
    this.doc.end();
    return this.content;
  }
}
