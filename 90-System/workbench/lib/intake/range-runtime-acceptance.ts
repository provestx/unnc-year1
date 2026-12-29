import { isStudyOrigin } from "../study-sites.mjs";
import { acceptRangeCandidate } from "./range-candidate-acceptance";

type Options = {
  sourceSha: string;
  candidateVersionId: string;
  runId: string;
  leaseOwner: string;
  operationId: string;
  accountId: string;
  courseId: string;
  resumeIntakeId?: string;
};
type State = {
  state: "running" | "waiting" | "done" | "failed";
  sequence: number;
  path?: string;
  result?: unknown;
  permit?: (value: boolean) => void;
  diagnostic: {
    stage:
      "session" | "fixture" | "version" | "upload" | "processing" | "receipt";
    status: number | null;
  };
  firstFailure: {
    stage:
      "session" | "fixture" | "version" | "upload" | "processing" | "receipt";
    status: number | null;
  } | null;
};

// Fixed synthetic mixed PDF, created entirely in the browser. No file or user
// document is read or transferred from the controller.
export function syntheticMixedPdf(): File {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 8 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\nRGB\nendstream",
    "<< /Length 33 >>\nstream\nq 100 0 0 100 20 20 cm /Im0 Do Q\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length 53 >>\nstream\nBT /F1 12 Tf 20 100 Td (Synthetic source text) Tj ET\nendstream",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  offsets.push(body.length);
  const end = "\nendstream\nendobj\n";
  const build = (padding: number) => {
    const prefix = `${body}9 0 obj\n<< /Type /EmbeddedFile /Length ${padding} >>\nstream\n`;
    const xref = prefix.length + padding + end.length;
    const tail = `${end}xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join(
        "",
      )}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return { prefix, tail, length: prefix.length + padding + tail.length };
  };
  let padding = 89_999_000;
  for (let i = 0; i < 5; i++) {
    const candidate = build(padding);
    const difference = 90_000_000 - candidate.length;
    if (!difference) break;
    padding += difference;
  }
  const { prefix, tail, length } = build(padding);
  if (length !== 90_000_000 || padding < 0)
    throw Error("Synthetic PDF unavailable");
  const chunk = new Uint8Array(1024 * 1024).fill(120),
    pieces: BlobPart[] = [prefix];
  for (let left = padding; left > 0; left -= chunk.length)
    pieces.push(chunk.subarray(0, Math.min(left, chunk.length)));
  pieces.push(tail);
  return new File(pieces, "candidate-acceptance.pdf", {
    type: "application/pdf",
  });
}

// The state visible to the controller never contains a cookie or CSRF token.
export function startRuntimeAcceptance(input: Options) {
  const state: State = {
    state: "running",
    sequence: 0,
    diagnostic: { stage: "session", status: null },
    firstFailure: null,
  };
  const control = Object.freeze({
    status() {
      return {
        state: state.state,
        sequence: state.sequence,
        path: state.path ?? null,
        result: state.state === "done" ? state.result : null,
        diagnostic:
          state.state === "failed"
            ? { ...(state.firstFailure ?? state.diagnostic) }
            : null,
      };
    },
    permit(sequence: number) {
      if (
        state.state !== "waiting" ||
        state.sequence !== sequence ||
        !state.permit
      )
        return false;
      const resolve = state.permit;
      state.permit = undefined;
      state.path = undefined;
      state.state = "running";
      resolve(true);
      return true;
    },
    cancel() {
      state.permit?.(false);
      state.permit = undefined;
      state.state = "failed";
    },
  });
  void (async () => {
    try {
      if (!isStudyOrigin(location.origin)) throw Error("origin");
      const me = await fetch("/auth/me", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (!me.ok && me.status >= 400 && me.status <= 599)
        state.diagnostic.status = me.status;
      if (!me.ok) throw Error("session");
      const session = (await me.json()) as {
        account?: { id?: unknown; username?: unknown; role?: unknown };
        csrfToken?: unknown;
      };
      if (
        session.account?.id !== input.accountId ||
        String(session.account?.username).toLowerCase() !== "provest" ||
        session.account?.role !== "user" ||
        typeof session.csrfToken !== "string" ||
        !session.csrfToken
      )
        throw Error("identity");
      let poisoned = false;
      const send = async (pathname: string, init: RequestInit = {}) => {
        if (poisoned) throw Error("uncertain");
        const url = new URL(pathname, location.origin);
        if (url.origin !== location.origin) throw Error("origin");
        const path = url.pathname;
        state.diagnostic = {
          stage:
            path === "/api/public/app-version"
              ? "version"
              : path.endsWith("/candidate-receipt")
                ? "receipt"
                : path.includes("/intake/large-")
                  ? "upload"
                  : "processing",
          status: null,
        };
        url.pathname = `/__range_candidate/v1/${input.candidateVersionId}/${input.sourceSha}${url.pathname}`;
        const headers = new Headers(init.headers);
        headers.set(
          "Cloudflare-Workers-Version-Overrides",
          `unncstudy-workbench="${input.candidateVersionId}"`,
        );
        headers.set("X-Range-Acceptance-Run", input.runId);
        headers.set("X-Range-Acceptance-Operation", input.operationId);
        headers.set("X-Range-Acceptance-Lease", input.leaseOwner);
        headers.set("Cache-Control", "no-cache, no-store");
        let response: Response;
        try {
          response = await fetch(url, {
            ...init,
            headers,
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
          });
        } catch {
          poisoned = true;
          state.firstFailure ??= { ...state.diagnostic };
          throw Error("uncertain");
        }
        if (!response.ok && response.status >= 400 && response.status <= 599)
          state.diagnostic.status = response.status;
        if (!response.ok) state.firstFailure ??= { ...state.diagnostic };
        // A successful status lookup can report that a failed part did not
        // advance. Preserve the part's error until a later mutation succeeds.
        else if (path !== "/api/local/v2/intake/large-status")
          state.firstFailure = null;
        if (
          response.headers.get("X-Workbench-Worker-Version") !==
            input.candidateVersionId ||
          response.headers.get("X-Workbench-Commit") !== input.sourceSha
        ) {
          poisoned = true;
          state.firstFailure = { stage: "version", status: null };
          await response.body?.cancel();
          throw Error("version");
        }
        return response;
      };
      const guardedFetch: typeof fetch = async (raw, init = {}) => {
        if (typeof raw !== "string") throw Error("request");
        if ((init.method ?? "GET").toUpperCase() === "POST") {
          const check = await send("/api/public/app-version");
          const version = (await check.json()) as { commit?: unknown };
          if (!check.ok || version?.commit !== input.sourceSha)
            throw Error("version");
          state.sequence++;
          state.path = new URL(raw, location.origin).pathname;
          state.state = "waiting";
          const allowed = await new Promise<boolean>((resolve) => {
            state.permit = resolve;
          });
          if (!allowed) throw Error("cancelled");
        }
        return send(raw, init);
      };
      state.diagnostic = { stage: "fixture", status: null };
      const file = syntheticMixedPdf();
      state.diagnostic = { stage: "upload", status: null };
      const result = await acceptRangeCandidate({
        file,
        operationId: input.operationId,
        runId: input.runId,
        leaseOwner: input.leaseOwner,
        courseId: input.courseId,
        ...(input.resumeIntakeId
          ? { resumeIntakeId: input.resumeIntakeId }
          : {}),
        accountId: input.accountId,
        csrfToken: session.csrfToken,
        signal: AbortSignal.timeout(20 * 60_000),
        fetch: guardedFetch,
      });
      const receipt = await guardedFetch(
        "/api/local/v2/intake/candidate-receipt",
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-CSRF": session.csrfToken,
          },
          body: JSON.stringify({
            ...result,
            operationId: input.operationId,
            runId: input.runId,
            leaseOwner: input.leaseOwner,
          }),
        },
      );
      if (!receipt.ok) throw Error("receipt");
      state.result = result;
      state.state = "done";
    } catch {
      state.permit = undefined;
      state.path = undefined;
      state.state = "failed";
    }
  })();
  return control;
}
