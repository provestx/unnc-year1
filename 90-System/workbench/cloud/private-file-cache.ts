import { bytesHash } from "../lib/intake/primitives";
import { IntakeError } from "../lib/intake/errors";

type VerifiedFile = {
  size: number;
  seekable: boolean;
  sha256: string;
  read: (
    offset: number,
    count: number,
    signal: AbortSignal,
  ) => Promise<Uint8Array>;
};
// A storage proof is a server-local capability, never a request, response
// header, or cross-request cache. Only MaterialService can supply this reader.
const files = new WeakMap<Response, VerifiedFile>();

function fileBody(
  file: VerifiedFile,
  start: number,
  end: number,
  request?: AbortSignal,
) {
  const abort = new AbortController();
  const signal = request
    ? AbortSignal.any([request, abort.signal])
    : abort.signal;
  let offset = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (signal.aborted)
          return controller.error(new IntakeError("UNAVAILABLE", 503, true));
        if (offset === end) return controller.close();
        const count = Math.min(1024 * 1024, end - offset);
        const bytes = await file.read(offset, count, signal);
        if (signal.aborted || bytes.byteLength !== count)
          throw new IntakeError("UNAVAILABLE", 503, true);
        offset += count;
        controller.enqueue(bytes);
      },
      cancel() {
        abort.abort();
      },
    },
    { highWaterMark: 0 },
  );
}

export function verifiedOriginalResponse(
  file: VerifiedFile,
  mediaType: string,
) {
  const response = new Response(fileBody(file, 0, file.size), {
    headers: {
      "Content-Type": mediaType,
      "Content-Length": String(file.size),
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Content-Disposition": "inline",
    },
  });
  files.set(response, file);
  return response;
}

// Single byte ranges, inclusive at the HTTP boundary and exclusive internally.
// Reject malformed, multipart and unsatisfiable ranges without a full download.
function parseRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const first = Number(match[1]),
    last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  const start = match[1] ? first : Math.max(0, size - last);
  const end = match[1] && match[2] ? Math.min(size, last + 1) : size;
  return start < end ? { start, end } : null;
}

async function validator(scope: string, hash: string) {
  return `"${await bytesHash(new TextEncoder().encode(scope + ":" + hash))}"`;
}

function matches(request: Request, etag: string) {
  return request.headers
    .get("If-None-Match")
    ?.split(",")
    .some(
      (tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag,
    );
}

// Called after the final live identity check. We can answer 304/416 without
// pulling a byte of the response, or seek directly to the requested offset.
export async function privateOriginalDownload(
  request: Request,
  original: Response,
  scope: string,
) {
  const file = files.get(original);
  if (!file || request.method !== "GET") return null;
  files.delete(original);
  await original.body?.cancel();
  const headers = new Headers(original.headers);
  const etag = await validator(scope, file.sha256);
  headers.set("ETag", etag);
  // Don't prompt PDF.js to re-fetch a complete, small object per page.
  // Explicit resume requests can still use slices of the checked snapshot.
  headers.set("Accept-Ranges", file.seekable ? "bytes" : "none");
  const type = headers.get("Content-Type");
  const extension =
    type === "application/pdf"
      ? "pdf"
      : type === "image/jpeg"
        ? "jpg"
        : type === "image/png"
          ? "png"
          : type ===
              "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            ? "pptx"
            : type ===
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              ? "docx"
              : null;
  if (extension)
    headers.set(
      "Content-Disposition",
      `inline; filename="original.${extension}"`,
    );
  const range = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  const partial =
    range !== null && (ifRange === null || ifRange.trim() === etag);
  if (!partial && headers.get("Content-Type") === "application/pdf")
    headers.set("Cache-Control", "private, no-cache, must-revalidate");
  if (matches(request, etag)) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  const selection = partial
    ? parseRange(range, file.size)
    : { start: 0, end: file.size };
  if (!selection) {
    headers.set("Content-Range", `bytes */${file.size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = selection;
  if (partial)
    headers.set("Content-Range", `bytes ${start}-${end - 1}/${file.size}`);
  headers.set("Content-Length", String(end - start));
  let body = fileBody(file, start, end, request.signal);
  // Workers ignores manually supplied lengths for arbitrary streams. The
  // native bridge advertises the exact size and rejects early EOF on the wire.
  if (typeof FixedLengthStream !== "undefined") {
    const bridge = new FixedLengthStream(end - start);
    void body
      .pipeTo(bridge.writable, { signal: request.signal })
      .catch(() => {});
    body = bridge.readable;
  }
  return new Response(body, { status: partial ? 206 : 200, headers });
}

// Call only after the current request has passed its real owner/resource checks.
// no-cache requires reauthorization on every reuse, including shared devices.
export async function revalidatedPrivatePdf(
  request: Request,
  response: Response,
  scope: string,
): Promise<Response> {
  if (
    request.method !== "GET" ||
    request.headers.has("Range") ||
    response.status !== 200 ||
    response.headers.get("Content-Type")?.split(";")[0] !== "application/pdf"
  )
    return response;
  // A legacy static asset may not carry a trusted storage proof. Avoid
  // buffering a large asset just to add a cache validator.
  const length = Number(response.headers.get("Content-Length"));
  if (
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > 4 * 1024 * 1024 ||
    !response.body
  )
    return response;
  const bytes = new Uint8Array(length);
  const reader = response.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (received + part.value.byteLength > length) {
        await reader.cancel();
        throw new IntakeError("UNAVAILABLE", 503, true);
      }
      bytes.set(part.value, received);
      received += part.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (received !== length) throw new IntakeError("UNAVAILABLE", 503, true);
  const contentHash = await bytesHash(bytes);
  const etag = await validator(scope, contentHash);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-cache, must-revalidate");
  headers.set("ETag", etag);
  headers.set(
    "Vary",
    [
      ...new Set([
        ...(headers.get("Vary") ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        "Cookie",
      ]),
    ].join(", "),
  );
  if (matches(request, etag)) {
    headers.delete("Content-Length");
    headers.delete("Content-Range");
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Length", String(bytes.byteLength));
  return new Response(bytes, { status: 200, headers });
}
