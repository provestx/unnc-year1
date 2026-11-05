// Reserved acceptance path. It checks the running Worker before authentication,
// request-body processing, D1 or R2. It grants no identity or maintenance access.
const prefix = "/__range_candidate/v1/";
const candidateRequests = new WeakSet<Request>();
export const isRangeCandidateRequest = (request: Request) =>
  candidateRequests.has(request);
const pattern =
  /^\/__range_candidate\/v1\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/([a-f0-9]{40})(\/[^?#]*)$/;
const getPaths = new Set([
  "/api/public/app-version",
  "/api/local/v2/me",
  "/api/local/v2/courses",
  "/api/local/v2/intake/large-status",
  "/api/local/v2/intake/status",
  "/api/local/v2/intake/queue",
  "/api/local/v2/materials",
  "/api/local/v2/materials/archived-ocr",
  "/api/local/v2/materials/personal-original",
  "/api/local/v2/materials/preview",
  "/api/local/v2/materials/original",
  "/api/local/v2/materials/mine",
]);
const postPaths = new Set([
  "/api/local/v2/intake/large-start",
  "/api/local/v2/intake/large-part",
  "/api/local/v2/intake/large-finish",
  "/api/local/v2/intake/large-publish",
  "/api/local/v2/intake/large-restart",
  "/api/local/v2/intake/draft",
  "/api/local/v2/intake/confirm",
  "/api/local/v2/intake/candidate-advance",
  "/api/local/v2/materials/archived-ocr",
  "/api/local/v2/materials/archived-ocr-page",
  "/api/local/v2/materials/archived-ocr-advance",
]);
export function routeRangeCandidateRequest(
  request: Request,
  actual: { versionId?: string; sourceSha?: string },
): Request | Response | null {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(prefix) && url.pathname !== prefix.slice(0, -1))
    return null;
  const match = pattern.exec(url.pathname);
  if (!match || actual.versionId !== match[1] || actual.sourceSha !== match[2])
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  const target = match[3];
  if (!(
    (request.method === "GET" && getPaths.has(target)) ||
    (request.method === "POST" && postPaths.has(target))
  ))
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  url.pathname = target;
  const routed = new Request(url, request);
  candidateRequests.add(routed);
  return routed;
}
