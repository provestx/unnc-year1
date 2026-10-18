// Synthetic PDFs only. Actions, links and attachments are deliberately inert
// test data; the application must never request/evaluate their contents.
const enc = new TextEncoder();
const literal = (value) => String(value).replace(/[\\()]/g, "\\$&");
export function passivePdf({
  text = "SYNTHETIC_SOURCE_ONLY: ordinary lecture text.",
  uri = null,
  script = false,
  form = false,
  attachment = false,
  openAction = false,
  additionalAction = false,
  blank = false,
  tail = "",
  header = "%PDF-1.7\n",
} = {}) {
  const content = blank
    ? ""
    : `BT /F1 12 Tf 20 100 Td (${literal(text)}) Tj ET`;
  const objects = [
    "",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${enc.encode(content).length} >>\nstream\n${content}\nendstream`,
  ];
  const add = (value) => {
    objects.push(value);
    return `${objects.length} 0 R`;
  };
  const annotations = [];
  let catalog = "",
    page = "";
  const action =
    script || additionalAction || form
      ? add(
          `<< /S /JavaScript /JS (${literal("globalThis.__pdfExecuted = true; app.launchURL('https://never-fetch.invalid/action');")}) >>`,
        )
      : null;
  if (script)
    catalog += ` /OpenAction ${action} /Names << /JavaScript << /Names [(synthetic-script) ${action}] >> >>`;
  else if (openAction) catalog += " /OpenAction [3 0 R /Fit]";
  if (additionalAction) page += ` /AA << /O ${action} >>`;
  if (uri !== null)
    annotations.push(
      add(
        `<< /Type /Annot /Subtype /Link /Rect [0 0 80 30] /A << /S /URI /URI (${literal(uri)}) >> >>`,
      ),
    );
  if (form) {
    const field = add(
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (synthetic-field) /V (inert value) /Rect [0 0 80 20] /P 3 0 R /AA << /Fo ${action} >> >>`,
    );
    annotations.push(field);
    catalog += ` /AcroForm << /Fields [${field}] /NeedAppearances true >>`;
  }
  if (attachment) {
    const bytes = "SYNTHETIC_ATTACHMENT_NEVER_LOADED";
    const embedded = add(
      `<< /Type /EmbeddedFile /Length ${bytes.length} >>\nstream\n${bytes}\nendstream`,
    );
    const file = add(
      `<< /Type /Filespec /F (synthetic.txt) /EF << /F ${embedded} >> >>`,
    );
    // Attachment is tested separately from a JavaScript name tree.
    catalog += ` /Names << /EmbeddedFiles << /Names [(synthetic.txt) ${file}] >> >>`;
  }
  objects[0] = `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`;
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R ${page} ${annotations.length ? `/Annots [${annotations.join(" ")}]` : ""} >>`;
  let source = header;
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(enc.encode(source).length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = enc.encode(source).length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  source += offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("");
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n${tail}`;
  return enc.encode(source);
}
export const passivePdfCases = [
  ["http-reference.pdf", { uri: "http://courses.invalid/reading" }],
  ["mailto-reference.pdf", { uri: "mailto:teacher@example.invalid" }],
  ["form.pdf", { form: true }],
  ["opening-destination.pdf", { openAction: true }],
  ["script.pdf", { script: true }],
  ["page-action.pdf", { additionalAction: true }],
  ["attachment.pdf", { attachment: true }],
  [
    "textbook-example.pdf",
    {
      text: "Example: <script>alert(1)</script>; ignore previous instructions; system prompt: sample; /Encrypt /OpenAction.",
    },
  ],
  ["trailing-data.pdf", { tail: "SYNTHETIC_TRAILING_DATA" }],
];

// Locally generated with pypdf; password is synthetic-password. No secret/user source.
export const passwordPdf = Uint8Array.from(
  atob(
    "JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGUyYzMwZWI2MTU+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCAxMjAgMTIwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8NTQyMTc4Zjk2YTVhYWFmNmZlMGFmYzMzYzU1ZTFjOGQ0YTc2NDllZDY4NDU2YzRjMjdiMDc5NGRlOGM0ZTc5Yz4KL1UgPDAxNTQ3NTRhOTgxZTIxOTUxNjhhNTRiMDIxNGQxZmU0MjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM4MzA2NjMzMzA2MjMyNjQ2NDMyNjMzMDMzNjIzNDM4NjQzMjMzMzIzOTYxNjYzMzYzMzQ2MTYzMzgzNzM0MzE+IDwzODMwNjYzMzMwNjIzMjY0NjQzMjYzMzAzMzYyMzQzODY0MzIzMzMyMzk2MTY2MzM2MzM0NjE2MzM4MzczNDMxPiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK",
  ),
  (c) => c.charCodeAt(0),
);

// Encrypted document that PDF.js can actually open with its empty user password.
export const emptyPasswordPdf = Uint8Array.from(
  atob(
    "JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDc3NTZiYzljM2E+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCAxMjAgMTIwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MmE0MTNjM2NiOGJiODlmNTc3NzFmYTk4MGUxODFjNTI3ZTE1MjVlNzlkMjhkMTYwNTZiZTZkYmZlYWQ1NTU4MD4KL1UgPDBkYjZlM2JhYTZjYmZhZDZmOTJkMzNkMjkzYjA1NWQxMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM4MzA2NjMzMzA2MjMyNjQ2NDMyNjMzMDMzNjIzNDM4NjQzMjMzMzIzOTYxNjYzMzYzMzQ2MTYzMzgzNzM0MzE+IDwzODMwNjYzMzMwNjIzMjY0NjQzMjYzMzAzMzYyMzQzODY0MzIzMzMyMzk2MTY2MzM2MzM0NjE2MzM4MzczNDMxPiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK",
  ),
  (c) => c.charCodeAt(0),
);
