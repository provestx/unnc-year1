// The one list of workbench page paths and static files. The Worker rewrites
// page paths to the app shell; the account guard lets users load only these.
export const APP_PAGES = Object.freeze([
  "/today",
  "/tasks",
  "/courses",
  "/processing",
  "/materials",
  "/practice/mastery",
  "/practice/drill",
  "/history",
  "/sync",
]);
export const STATIC_FILES = Object.freeze([
  "/favicon.svg",
  "/pdf.worker.min.mjs",
  "/pdfjs-LICENSE.txt",
]);
/** @param {string} path */
export function isAppPage(path) {
  return (
    APP_PAGES.includes(path) ||
    /^\/history\/course\/[A-Z0-9]{1,16}$/.test(path) ||
    /^\/tasks\/[A-Za-z0-9_-]{1,120}$/.test(path)
  );
}
