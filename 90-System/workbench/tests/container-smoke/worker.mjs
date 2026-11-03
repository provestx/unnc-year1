// Synthetic-only local integration harness. Never deploy this Worker.
import { DurableObject } from "cloudflare:workers";

export class PdfContainer extends DurableObject {
  async fetch(request) {
    const container = this.ctx.container;
    if (!container) return new Response("missing container", { status: 503 });
    if (!container.running) container.start({ enableInternet: false });
    const port = container.getTcpPort(8080);
    // A 404 from the parser is enough to show that its HTTP port is accepting
    // connections. Do not send or retry the original body during readiness.
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        await port.fetch("http://container/ready");
        ready = true;
        break;
      } catch (error) {
        if (attempt === 99)
          return new Response("container unavailable", { status: 503 });
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    if (!ready) return new Response("container unavailable", { status: 503 });
    if (request.method === "GET") return new Response("ready");
    return port.fetch(new Request("http://container/parse", request));
  }
}

export default {
  fetch(request, env) {
    return env.PDF.get(env.PDF.idFromName("synthetic-test")).fetch(request);
  },
};
