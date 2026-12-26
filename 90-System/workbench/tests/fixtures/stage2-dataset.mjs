// Entirely synthetic curriculum and valid text PDF; no real classroom content.
import { zipSync, strToU8, zlibSync } from "fflate";
export const COURSE_ID = "44444444-4444-4444-8444-444444444444";
export const SOURCE = "SYNTHETIC_SOURCE_ONLY. Review the source.";
export const COURSE = {
  courseId: COURSE_ID,
  academicYear: "2026-2027",
  term: "semester_1",
  name: "Synthetic course",
  code: "SYN",
  aliases: [],
};
export function textPdf(text = SOURCE) {
  const content = `BT /F1 12 Tf 40 700 Td (${text.replace(/[()\\]/g, (c) => "\\" + c)}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
      .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
export function officeSample(kind = "docx") {
  const rel = "http://schemas.openxmlformats.org/package/2006/relationships";
  const office =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const presentation =
    "http://schemas.openxmlformats.org/presentationml/2006/main";
  const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const main = kind === "docx" ? "word/document.xml" : "ppt/presentation.xml";
  const content =
    kind === "docx"
      ? "wordprocessingml.document"
      : "presentationml.presentation";
  const parts = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${content}.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${rel}"><Relationship Id="root" Type="${office}/officeDocument" Target="${main}"/></Relationships>`,
    ...(kind === "docx"
      ? {
          "word/document.xml": `<w:document xmlns:w="${word}"><w:body><w:p><w:r><w:t>${SOURCE}</w:t></w:r></w:p></w:body></w:document>`,
        }
      : {
          "ppt/presentation.xml": `<p:presentation xmlns:p="${presentation}" xmlns:r="${office}"><p:sldIdLst><p:sldId id="100" r:id="first"/></p:sldIdLst></p:presentation>`,
          "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${rel}"><Relationship Id="first" Type="${office}/slide" Target="slides/slide1.xml"/></Relationships>`,
          "ppt/slides/slide1.xml": `<p:sld xmlns:p="${presentation}" xmlns:a="${drawing}"><a:p><a:r><a:t>${SOURCE}</a:t></a:r></a:p></p:sld>`,
        }),
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(parts).map(([name, value]) => [name, strToU8(value)]),
    ),
  );
}
// The uncompressed RGB variant exercises real browser Content-Length above
// the JSON threshold, with ordinary pixels and a short PNG text field.
export function screenshotPng(pageImage = false) {
  const crc = (bytes) => {
    let result = 0xffffffff;
    for (const value of bytes) {
      result ^= value;
      for (let i = 0; i < 8; i++)
        result = (result >>> 1) ^ (result & 1 ? 0xedb88320 : 0);
    }
    return (result ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(strToU8(type), 4);
    out.set(data, 8);
    view.setUint32(out.length - 4, crc(out.subarray(4, out.length - 4)));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  const width = pageImage ? 250 : 1,
    height = pageImage ? 210 : 1;
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = pageImage ? 2 : 6;
  const pixels = new Uint8Array((width * 3 + 1) * height).fill(255);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    pixels[row] = 0;
    if (y % 24 < 4) pixels.fill(50, row + 31, row + 610);
  }
  const chunks = [
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk(
      "IDAT",
      pageImage
        ? zlibSync(pixels, { level: 0 })
        : zlibSync(Uint8Array.from([0, 255, 255, 255, 255])),
    ),
    chunk("IEND", new Uint8Array()),
  ];
  if (pageImage) {
    const note = new Uint8Array(
      157822 - chunks.reduce((sum, c) => sum + c.length, 0) - 12,
    ).fill(65);
    note.set(strToU8("Page\0"));
    chunks.splice(2, 0, chunk("tEXt", note));
  }
  const output = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    output.set(c, offset);
    offset += c.length;
  }
  return output;
}
export const syntheticProvider = {
  provider: "deepseek",
  mode: "synthetic",
  async classify(input) {
    const source = input.extractedPages.find((page) =>
      page.text.includes("SYNTHETIC_SOURCE_ONLY"),
    );
    if (!source) throw new Error("Only synthetic samples are supported");
    const unit = source.unit ?? "page";
    const evidence = [
      { page: source.page, excerpt: "SYNTHETIC_SOURCE_ONLY", unit },
    ];
    return {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: COURSE_ID,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: null,
        materialType: "lecture",
        title: "Synthetic material",
        confidence: "medium",
        evidence,
      },
      tasks: [
        {
          draftTaskId: crypto.randomUUID(),
          title: "Review the source",
          kind: "preparation",
          deadline: { value: null, basis: "none" },
          body: "Synthetic task body",
          evidence,
        },
      ],
      warnings: ["SYNTHETIC_PREVIEW_ONLY"],
    };
  },
};

export function pictureOnlySlides() {
  const content =
    "http://schemas.openxmlformats.org/package/2006/content-types";
  const rel = "http://schemas.openxmlformats.org/package/2006/relationships";
  const officeRel =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const presentation =
    "http://schemas.openxmlformats.org/presentationml/2006/main";
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${content}"><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${rel}"><Relationship Id="root" Type="${officeRel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `<p:presentation xmlns:p="${presentation}" xmlns:r="${officeRel}"><p:sldIdLst><p:sldId id="100" r:id="one"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${rel}"><Relationship Id="one" Type="${officeRel}/slide" Target="slides/slide1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="${presentation}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${officeRel}"><p:cSld><p:spTree><p:pic><p:blipFill><a:blip r:embed="img"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships xmlns="${rel}"><Relationship Id="img" Type="${officeRel}/image" Target="../media/image1.png"/></Relationships>`,
    "ppt/media/image1.png": Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    ),
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(parts).map(([name, value]) => [
        name,
        typeof value === "string" ? strToU8(value) : value,
      ]),
    ),
    { level: 0 },
  );
}
