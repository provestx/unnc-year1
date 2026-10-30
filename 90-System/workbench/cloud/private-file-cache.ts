import { bytesHash } from "../lib/intake/primitives";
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
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentHash = await bytesHash(bytes);
  const etag = `"${await bytesHash(new TextEncoder().encode(scope + ":" + contentHash))}"`;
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
  const requested = request.headers.get("If-None-Match");
  if (
    requested &&
    requested
      .split(",")
      .some(
        (tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag,
      )
  ) {
    headers.delete("Content-Length");
    headers.delete("Content-Range");
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Length", String(bytes.byteLength));
  return new Response(bytes, { status: 200, headers });
}
