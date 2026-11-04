import { DurableObject } from "cloudflare:workers";

// Internal binding only. A single instance serializes parses and never sends a
// source twice after a failed or uncertain request.
export class LargePdfContainer extends DurableObject {
  private busy = false;
  protected get sourceKinds(): readonly string[] | null {
    return null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const readyOnly = request.method === "GET" && url.pathname === "/ready";
    const length = Number(request.headers.get("content-length"));
    const hash = request.headers.get("x-source-sha256");
    const kind = request.headers.get("x-source-kind");
    if (
      !readyOnly &&
      (request.method !== "POST" ||
        url.pathname !== "/parse" ||
        !request.body ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 100_000_000 ||
        !hash ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        (this.sourceKinds !== null &&
          (!kind || !this.sourceKinds.includes(kind))))
    )
      return new Response("invalid input", { status: 400 });
    if (this.busy) return new Response("unavailable", { status: 503 });
    this.busy = true;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 120_000);
    const onAbort = () => abort.abort();
    request.signal.addEventListener("abort", onAbort, { once: true });
    if (request.signal.aborted) abort.abort();
    let piping: Promise<void> | undefined;
    try {
      const container = this.ctx.container;
      if (!container || abort.signal.aborted) throw new Error("unavailable");
      if (!container.running) container.start({ enableInternet: false });
      // Retain a warm instance briefly, then stop billing after inactivity.
      // The timeout is per DO instance, so set it on every request as well.
      await container.setInactivityTimeout(60_000);
      const port = container.getTcpPort(8080);
      let ready = false;
      for (let attempt = 0; attempt < 100 && !abort.signal.aborted; attempt++) {
        try {
          const response = await port.fetch("http://container/ready", {
            signal: abort.signal,
          });
          if (response.status === 404) {
            ready = true;
            break;
          }
        } catch {
          /* Port is not ready yet. */
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!ready || abort.signal.aborted) throw new Error("unavailable");
      if (readyOnly) return new Response("ready");
      const bridge = new FixedLengthStream(length);
      piping = request.body!.pipeTo(bridge.writable, { signal: abort.signal });
      void piping.catch(() => {});
      const response = await port.fetch("http://container/parse", {
        method: "POST",
        headers: {
          "Content-Type": this.sourceKinds
            ? "application/octet-stream"
            : "application/pdf",
          "Content-Length": String(length),
          "X-Source-Sha256": hash!,
          ...(this.sourceKinds ? { "X-Source-Kind": kind! } : {}),
        },
        body: bridge.readable,
        signal: abort.signal,
      });
      if (!response.ok) {
        abort.abort();
        await piping.catch(() => {});
        return new Response("unavailable", { status: 503 });
      }
      await piping;
      return response;
    } catch {
      abort.abort();
      await piping?.catch(() => {});
      return new Response("unavailable", { status: 503 });
    } finally {
      clearTimeout(timeout);
      request.signal.removeEventListener("abort", onAbort);
      this.busy = false;
    }
  }
}

// Separate private namespace and image. It shares the same serial admission,
// bounded forwarding and no-internet container startup as the PDF service.
export class LargeOfficeContainer extends LargePdfContainer {
  protected override get sourceKinds(): readonly string[] {
    return ["docx", "pptx"];
  }
}
export class LargeImageContainer extends LargePdfContainer {
  protected override get sourceKinds(): readonly string[] {
    return ["png", "jpeg"];
  }
}
