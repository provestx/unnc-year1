// The one list of workbench page paths and static files. The Worker rewrites
// page paths to the app shell; the account guard lets users load only these.
export const APP_PAGES = Object.freeze([
  "/today",
  "/tasks",
  "/courses",
  "/courses/monitor",
  "/processing",
  "/exams",
  "/materials",
  "/practice/recall",
  "/practice/drill",
  "/practice/reports",
  "/history",
  "/sync",
  "/admin",
]);
export const PUBLIC_PAGES = Object.freeze(["/hub"]);
export const STATIC_FILES = Object.freeze([
  "/favicon.svg",
  "/pdf.worker.min.mjs",
  "/pdfjs-LICENSE.txt",
]);
const PUBLIC_STATIC_ASSET =
  /^\/_next\/static\/[a-zA-Z0-9_./-]+\.(js|css|woff2?|ttf)$/;
/** @param {string} path */
export function isPublicPage(path) {
  return (
    PUBLIC_PAGES.includes(path) ||
    /^\/hub\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)
  );
}
/** @param {string} path */
export function isPublicStaticAsset(path) {
  return PUBLIC_STATIC_ASSET.test(path) || STATIC_FILES.includes(path);
}
/** @param {string} path */
export function isAppPage(path) {
  return (
    APP_PAGES.includes(path) ||
    /^\/practice\/reports\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      path,
    ) ||
    /^\/history\/course\/[A-Z0-9]{1,16}$/.test(path) ||
    /^\/tasks\/[A-Za-z0-9_-]{1,120}$/.test(path)
  );
}
