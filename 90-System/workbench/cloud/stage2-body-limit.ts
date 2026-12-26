import type { RouteSpec } from "../lib/stage2-contracts";

// Both the pre-body authorization check and the streaming reader must use the
// same bound. Multipart envelopes include fields and boundaries in addition to
// the separately checked 8 MiB aggregate image or 20 MiB original payload.
export function stage2BodyLimit({ path }: Pick<RouteSpec, "path">): number {
  switch (path) {
    case "/api/local/v2/intake/upload":
      return 21 * 1024 * 1024;
    case "/api/local/v2/intake/visual-batch":
    case "/api/local/v2/materials/archived-ocr-page":
      return 9 * 1024 * 1024;
    case "/api/local/v2/intake/large-part":
      return 5 * 1024 * 1024;
    case "/api/local/v2/intake/confirm":
      return 2 * 1024 * 1024;
    default:
      return 64 * 1024;
  }
}
