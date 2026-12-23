import type { Browser } from "playwright";
import { IntakeError } from "../../lib/intake/errors";
import {
  renderLargePdfPageInBrowser,
  renderLargePdfPagesInBrowser,
  type LargeRangePdfEngineAssets,
  type LargeRangePdfRenderer,
} from "./large-range-browser";
import {
  renderLargeStaticImageInBrowser,
  type LargeRangeImageRenderer,
} from "./large-range-image-browser";

// The trusted Worker assembly supplies its Browser Run binding and the
// official @cloudflare/playwright launch function. Keeping these arguments
// server-only prevents documents and callers selecting a browser endpoint.
// No browser is opened until a verified intake invokes a renderer.
export function createBrowserRunRangeRenderers<Binding>(
  binding: Binding,
  launch: (
    binding: Binding,
    options: { guardrails: { allowedDomains: string[] }; keep_alive?: number },
  ) => Promise<Browser>,
  assets: LargeRangePdfEngineAssets,
): { pdf: LargeRangePdfRenderer; image: LargeRangeImageRenderer } {
  if (!binding || typeof launch !== "function")
    throw new IntakeError("UNAVAILABLE", 503);
  async function withBrowser<T>(
    signal: AbortSignal,
    run: (browser: Browser) => Promise<T>,
  ): Promise<T> {
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    let abandoned = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    let rejectAbort: ((error: IntakeError) => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () => {
      abandoned = true;
      rejectAbort?.(new IntakeError("UNAVAILABLE", 503, true));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Defense in depth if a malformed document causes an unexpected fetch.
    // Whether interception works with this guardrail must also be verified
    // against the actual Browser Run service before the candidate is enabled.
    const opening = Promise.resolve()
      .then(() =>
        launch(binding, {
          guardrails: { allowedDomains: [] },
          keep_alive: 15_000,
        }),
      )
      .then(async (browser) => {
        if (abandoned) {
          await browser.close();
          throw new IntakeError("UNAVAILABLE", 503, true);
        }
        return browser;
      })
      .catch((error: unknown) => {
        if (error instanceof IntakeError) throw error;
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
      });
    let browser: Browser;
    try {
      browser = await Promise.race([
        opening,
        cancelled,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abandoned = true;
            reject(new IntakeError("UNAVAILABLE", 503, true, "parser_engine"));
          }, 20_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
    try {
      if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
      return await run(browser);
    } finally {
      await browser.close();
    }
  }
  return {
    pdf: {
      ...(assets.pageOcr
        ? {
            readText: (source, pages, signal, save) =>
              withBrowser(signal, async (browser) => {
                await renderLargePdfPagesInBrowser(
                  browser,
                  source,
                  assets,
                  pages,
                  signal,
                  undefined,
                  true,
                  save,
                );
              }),
          }
        : {}),
      render: (source, page, signal) =>
        withBrowser(signal, (browser) =>
          renderLargePdfPageInBrowser(browser, source, assets, page, signal),
        ),
      renderPages: (source, pages, signal, onRendered, compactOcr) =>
        withBrowser(signal, (browser) =>
          renderLargePdfPagesInBrowser(
            browser,
            source,
            assets,
            pages,
            signal,
            onRendered,
            compactOcr,
          ),
        ),
    },
    image: {
      render: (source, filename, signal) =>
        withBrowser(signal, (browser) =>
          renderLargeStaticImageInBrowser(browser, source, filename, signal),
        ),
    },
  };
}
