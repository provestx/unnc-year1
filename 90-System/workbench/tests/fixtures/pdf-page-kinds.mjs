// Bounded synthetic PDFs for operator-list classification. No live OCR.

function assemble(objects) {
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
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

function stream(content) {
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

export function kindedPdf(kinds) {
  if (!kinds.length || kinds.length > 32)
    throw new Error("synthetic page kinds out of range");
  const kids = kinds.map((_, index) => `${index + 4} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${kinds.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const extras = [];
  const pageObjects = kinds.map((kind, index) => {
    const pageNumber = index + 1;
    if (kind === "text") {
      const content = `BT /F1 12 Tf 40 ${700 - index} Td (Page ${pageNumber} SYNTHETIC_SOURCE_ONLY) Tj ET`;
      extras.push(stream(content));
      const contentsId = 3 + kinds.length + extras.length;
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentsId} 0 R >>`;
    }
    if (kind === "vacuum") {
      extras.push(stream(""));
      const contentsId = 3 + kinds.length + extras.length;
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents ${contentsId} 0 R >>`;
    }
    if (kind === "stroke") {
      extras.push(stream("10 10 m 200 400 l 400 10 l S"));
      const contentsId = 3 + kinds.length + extras.length;
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents ${contentsId} 0 R >>`;
    }
    if (kind === "image") {
      extras.push(
        `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\n\xF0\xF0\xE8\nendstream`,
      );
      const imageId = 3 + kinds.length + extras.length;
      extras.push(stream("/Im0 Do"));
      const contentsId = 3 + kinds.length + extras.length;
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentsId} 0 R >>`;
    }
    throw new Error("unknown synthetic page kind");
  });
  return assemble([...objects, ...pageObjects, ...extras]);
}
