// This handler is intended only for a named private WorkerEntrypoint. It must
// not be attached to the public fetch handler or the academic API router.
type Namespace = Pick<DurableObjectNamespace, "idFromName" | "get">;
export type LargeHealthEnv = {
  LARGE_UPLOADS_ENABLED?: string;
  LARGE_OFFICE_UPLOADS_ENABLED?: string;
  LARGE_IMAGE_UPLOADS_ENABLED?: string;
  LARGE_PDF_CONTAINER?: Namespace;
  LARGE_OFFICE_CONTAINER?: Namespace;
  LARGE_IMAGE_CONTAINER?: Namespace;
};
const targets = {
  "/ready/pdf": ["LARGE_PDF_CONTAINER", "large-pdf-parser-v1"],
  "/ready/office": ["LARGE_OFFICE_CONTAINER", "large-office-parser-v1"],
  "/ready/image": ["LARGE_IMAGE_CONTAINER", "large-image-parser-v1"],
} as const;
const closed = () =>
  new Response("unavailable", {
    status: 503,
    headers: { "Cache-Control": "no-store" },
  });

export async function probeLargePrivateHealth(
  request: Request,
  env: LargeHealthEnv,
): Promise<Response> {
  const url = new URL(request.url);
  const target = targets[url.pathname as keyof typeof targets];
  if (request.method !== "GET" || url.search || !target)
    return new Response(null, { status: 404 });
  // A health-only release runs before users can start large uploads.
  if (
    [
      env.LARGE_UPLOADS_ENABLED,
      env.LARGE_OFFICE_UPLOADS_ENABLED,
      env.LARGE_IMAGE_UPLOADS_ENABLED,
    ].some((value) => value !== undefined && value !== "false")
  )
    return closed();
  const namespace = env[target[0]];
  if (
    !namespace ||
    typeof namespace.get !== "function" ||
    typeof namespace.idFromName !== "function"
  )
    return closed();
  try {
    const stub = namespace.get(namespace.idFromName(target[1]));
    const response = await stub.fetch(
      new Request("http://large-parser.internal/ready", {
        method: "GET",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
      }),
    );
    if (response.status !== 200 || !response.body) return closed();
    return new Response(response.body, {
      status: 200,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain" },
    });
  } catch {
    return closed();
  }
}
