// Both origins serve the same accounts. Never derive a public link from an
// unrecognised Host, copy a browser session, or accept a wildcard subdomain.
export const primaryDomain = "salistudy.com";
export const legacyDomain = "unncstudy.online";
export const primaryOrigin = `https://${primaryDomain}`;
export const legacyOrigin = `https://${legacyDomain}`;
export const legacyPortalOrigin = "https://an.unncstudy.online";
export const isLegacyOrigin = (origin) =>
  origin === legacyOrigin || origin === legacyPortalOrigin;
export const versionEndpoint = `${primaryOrigin}/api/public/app-version`;
export const isStudyOrigin = (origin) =>
  origin === primaryOrigin || origin === legacyOrigin;

// An old open tab must be able to display and consume its own invitation.
// Registration checks the token locally; it never navigates to a pasted URL.
export function invitationOrigin(origin, isolated) {
  return isolated || isStudyOrigin(origin) || origin === legacyPortalOrigin
    ? origin
    : primaryOrigin;
}

export const primarySender = `noreply@${primaryDomain}`;
export const legacySender = `noreply@${legacyDomain}`;

// Cloudflare matches a bare path with a query against the main Worker, not
// the exact file route. Its sibling slash path is already on the file Worker.
// Never replay an upload, verification request or deletion across origins.
export function fileEntryRedirect(url, method) {
  if (
    (method !== "GET" && method !== "HEAD") ||
    url.pathname !== "/public/inscpvp" ||
    url.port ||
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol)
  )
    return null;
  // Only normalise a link at the new apex. Both old entry points retain
  // their existing rules, including their upload and device behaviour.
  if (url.hostname !== primaryDomain || !url.search) return null;
  return new Response(null, {
    status: url.protocol === "http:" ? 308 : 302,
    headers: {
      Location: primaryOrigin + "/public/inscpvp/" + url.search,
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
