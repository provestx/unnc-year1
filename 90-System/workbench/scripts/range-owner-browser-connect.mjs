// Attach only to a browser that is already locally exposed by its operator.
// No profile, cookies, session token or browser state is read or copied.
import { productionOrigin } from "./release-backup.mjs";

export async function connectOwnerBrowserPage({ endpoint, connect } = {}) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw Error("Existing local browser endpoint required");
  }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Existing local browser endpoint required");
  if (!connect) {
    const { chromium } = await import("playwright");
    connect = (target) => chromium.connectOverCDP(target);
  }
  const browser = await connect(url.origin);
  const pages = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => {
      try {
        return new URL(page.url()).origin === productionOrigin;
      } catch {
        return false;
      }
    });
  if (pages.length !== 1)
    throw Error("Exactly one existing workbench browser page required");
  return pages[0];
}
