// WebKit reports a private read interrupted by a hard navigation as a page
// error. Wait for the current wave of reads, including any requests scheduled
// by a preceding response. Keep the browser error and submission checks on.
import { setTimeout as wait } from "node:timers/promises";

export function examRefresh(page) {
  const pending = new Set();
  let changed = Date.now();
  page.on("request", (request) => {
    if (!request.url().includes("/api/local/v2/")) return;
    pending.add(request);
    changed = Date.now();
  });
  function finish(request) {
    if (pending.delete(request)) changed = Date.now();
  }
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  return async () => {
    const deadline = Date.now() + 30000;
    while (pending.size || Date.now() - changed < 500) {
      if (Date.now() >= deadline) throw Error("Exam requests did not settle");
      await wait(50);
    }
    await page.reload();
  };
}
