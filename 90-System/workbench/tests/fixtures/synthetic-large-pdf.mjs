import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
export function syntheticPdf(file, target, blank = false, scanned = false) {
  const content = scanned ? "q 100 0 0 100 72 600 cm /Im0 Do Q\n" : blank ? "" : "BT /F1 20 Tf 72 720 Td (Large synthetic sample) Tj ET\n";
  const resources = scanned ? "/XObject << /Im0 5 0 R >>" : "/Font << /F1 5 0 R >>";
  const resource = scanned ? "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\nRGB\nendstream" : "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << ${resources} >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`, resource];
  let prefix = "%PDF-1.4\n", positions = [0];
  for (let i = 0; i < objects.length; i++) { positions.push(Buffer.byteLength(prefix)); prefix += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  positions.push(Buffer.byteLength(prefix));
  let count = 99_999_000, tail = "";
  for (let pass = 0; pass < 3; pass++) {
    const head = `${prefix}6 0 obj\n<< /Type /EmbeddedFile /Length ${count} >>\nstream\n`;
    const end = "\nendstream\nendobj\n", xref = Buffer.byteLength(head) + count + Buffer.byteLength(end);
    tail = `${end}xref\n0 7\n0000000000 65535 f \n${positions.slice(1).map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const difference = target - (Buffer.byteLength(head) + count + Buffer.byteLength(tail));
    if (difference === 0) { prefix = head; break; }
    count += difference;
  }
  const fd = fs.openSync(file, "wx"), hash = createHash("sha256"), chunk = Buffer.alloc(1024 * 1024, 120);
  const write = (bytes) => { fs.writeSync(fd, bytes); hash.update(bytes); };
  try { write(Buffer.from(prefix)); for (let n = count; n > 0; n -= chunk.length) write(chunk.subarray(0, Math.min(n, chunk.length))); write(Buffer.from(tail)); }
  finally { fs.closeSync(fd); }
  assert.equal(fs.statSync(file).size, target);
  return hash.digest("hex");
}

