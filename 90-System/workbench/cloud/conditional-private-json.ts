// The caller must authorize the current request before calling this helper.
// This is a transfer optimization: producing the projection still reads its sources.
export async function conditionalPrivateJson(
  request: Request,
  response: Response,
  scope: string,
  omitReadAt = false,
): Promise<Response> {
  if (request.method !== "GET" || response.status !== 200) return response;
  const value = (await response.clone().json()) as Record<string, unknown>;
  const comparable = { ...value };
  if (omitReadAt) delete comparable.readAt;
  const bytes = new TextEncoder().encode(JSON.stringify([scope, comparable]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const tag = `"${Array.from(digest, (part) => part.toString(16).padStart(2, "0")).join("")}"`;
  const headers = new Headers(response.headers);
  headers.set("ETag", tag);
  if (omitReadAt && typeof value.readAt === "string")
    headers.set("X-Workbench-Read-At", value.readAt);
  if (request.headers.get("If-None-Match") === tag)
    return new Response(null, { status: 304, headers });
  return new Response(response.body, { status: response.status, headers });
}
