// Older embedded browsers may have Web Crypto and AbortController but
// lack the newer helpers. Keep native implementations wherever available.
if (typeof window !== "undefined") {
  if (window.isSecureContext && typeof crypto.randomUUID !== "function") {
    crypto.randomUUID = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };
  }
  if (typeof AbortSignal.timeout !== "function") {
    AbortSignal.timeout = (ms: number) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("Timed out", "TimeoutError")),
        ms,
      );
      return controller.signal;
    };
  }
  if (typeof AbortSignal.any !== "function") {
    AbortSignal.any = (signals: AbortSignal[]) => {
      const controller = new AbortController();
      const abort = (source: AbortSignal) => {
        for (const signal of signals)
          signal.removeEventListener("abort", onAbort);
        controller.abort(source.reason);
      };
      const onAbort = (event: Event) => abort(event.target as AbortSignal);
      for (const signal of signals) {
        if (signal.aborted) {
          abort(signal);
          break;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      return controller.signal;
    };
  }
}
