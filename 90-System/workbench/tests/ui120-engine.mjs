import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const useWebKit = process.env.TEST_BROWSER === "webkit";
if (useWebKit) assert.ok(process.env.TEST_TLS_CERT && process.env.TEST_TLS_KEY);
export function launchBrowser() {
  return useWebKit
    ? webkit.launch()
    : chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      });
}
export async function localPage(browser, options = {}) {
  const context = await browser.newContext({ ignoreHTTPSErrors: useWebKit, ...options });
  return context.newPage();
}
