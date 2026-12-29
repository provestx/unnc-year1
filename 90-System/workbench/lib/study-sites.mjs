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
// The registration form accepts a pasted link only on the issuing origin.
export function invitationOrigin(origin, isolated) {
  return isolated || isStudyOrigin(origin) ? origin : primaryOrigin;
}

export const primarySender = `noreply@${primaryDomain}`;
export const legacySender = `noreply@${legacyDomain}`;
