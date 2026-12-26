/// <reference types="pdfkit" />
/// <reference types="vite/client" />
import { unzlibSync } from "fflate";
import PDFDocument from "pdfkit/js/pdfkit.standalone";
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
  h: number;
};
type Row = { words: Word[]; w: number; h: number; center: boolean };
type PageDoc = PDFKit.PDFDocument;
async function localFont(url: string) {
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
) {
  const [roman, heavy, math, unitFont, extra, equations] = await Promise.all([
    localFont(regular),
    localFont(bold),
    localFont(symbols),
    localFont(units),
    localFont(accents),
    typesetMath(input),
  ]);
  const doc = new PDFDocument({
    size: "A4",
    autoFirstPage: false,
    margin: 0,
    bufferPages: true,
    info: {
      Title: title,
      Author: "UNNCStudy",
      Subject: "Independent study materials",
    },
  });
  doc.registerFont("SC", roman);
  doc.registerFont("SC-Bold", heavy);
  doc.registerFont("Symbols", math);
  doc.registerFont("Units", unitFont);
  doc.registerFont("Extra", extra);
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
      if (row.w + word.w > max) next();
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
          const fallback = ["Symbols", "Units", "Extra"].find((name) =>
            this.supports(name, t),
          );
          if (fallback) font = fallback;
          else {
            actual = t;
            if (/[₀-₉₊₋₌₍₎⁰⁴-⁹⁺⁻⁼⁽⁾]/u.test(t)) {
              shift = /[₀-₎]/u.test(t) ? 0.23 : -0.35;
              t = t.normalize("NFKC");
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
        this.doc.image(w.img.bytes, cursor, y + 1.5, {
          width: w.w,
          height: w.h - 3,
        });
        this.doc.endMarkedContent();
      } else if (w.text !== " ") {
        if (w.actual) this.doc.markContent("Span", { actual: w.actual });
        this.doc
          .font(w.font)
          .fontSize(w.shift ? size * 0.72 : size)
          .fillColor(color)
          .text(
            w.text,
            cursor,
            y + row.h / 2 + size * (0.33 + (w.shift ?? 0)),
            {
              lineBreak: false,
              baseline: "alphabetic",
            },
          );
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
    const row = (cells: string[], header = false) => {
      const layout = cells.map((cell, i) =>
        this.words(cell, size, header, col[i] - 10),
      );
      const height =
        Math.max(...layout.map((a) => a.reduce((v, r) => v + r.h, 0))) + 10;
      if (!header && height < 620 && this.y + height > bottom) {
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
      row(head, true);
      this.rule(this.y, width, left, 0.4);
    };
    this.need(68);
    start();
    for (const cells of data) row(cells);
    this.rule(this.y, width, left, 1);
    this.gap(14);
  }
  async finish() {
    const { count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      this.doc.switchToPage(i);
      this.label("UNNCStudy    /    Independent practice", left, 28, 185, 9);
      this.label(this.header, left + 197, 28, width - 197, 9, false, "right");
      this.rule(46, width, left, 0.5);
      this.rule(794, width, left, 0.5);
      this.label("自主练习材料    ·    非官方试卷", left, 801, 300, 8.5);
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
