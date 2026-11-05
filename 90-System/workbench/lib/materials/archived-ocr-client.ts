import { z } from "zod";
import {
  CONTRACT_VERSION,
  archivedOcrProgressSchema,
  uuid,
  type ArchivedOcrProgress,
} from "../stage2-contracts";
import { personalOriginalSchema } from "./display";
import { IntakeClientError } from "../intake/client";

type Context = {
  materialVersionId: string;
  csrfToken: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
};
const envelope = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    progress: archivedOcrProgressSchema.nullable(),
  })
  .strict();
const descriptor = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    materialVersionId: uuid,
    personalOriginal: personalOriginalSchema.nullable(),
  })
  .strict();
async function bounded<T>(
  parent: AbortSignal,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parent.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
  const controller = new AbortController(),
    signal = AbortSignal.any([parent, controller.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined,
    cancel: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(new IntakeClientError("NETWORK_ERROR", true));
    parent.addEventListener("abort", cancel, { once: true });
    if (parent.aborted) {
      cancel();
      return;
    }
    timer = setTimeout(() => {
      controller.abort();
      cancel?.();
    }, ms);
  });
  try {
    return await Promise.race([work(signal), stopped]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) parent.removeEventListener("abort", cancel);
  }
}
async function responseJson(response: Response) {
  if (!response.ok) {
    if (response.status === 401)
      window.dispatchEvent(new Event("workbench-auth-expired"));
    const data = z
      .object({ error: z.object({ code: z.string() }).passthrough() })
      .passthrough()
      .safeParse(await response.json().catch(() => null));
    const code = data.success ? data.data.error.code : "UNAVAILABLE";
    const known = [
      "AUTH_REQUIRED",
      "FORBIDDEN",
      "INVALID_INPUT",
      "REVISION_CONFLICT",
      "IDEMPOTENCY_CONFLICT",
      "UPLOAD_REQUIRED",
      "UNSAFE_OUTPUT",
      "MODEL_DISABLED",
      "USAGE_LIMIT",
      "RECLAIMED",
      "UNAVAILABLE",
      "SOURCE_UNAVAILABLE",
      "NOT_FOUND",
    ];
    throw new IntakeClientError(
      (known.includes(code) ? code : "UNAVAILABLE") as ConstructorParameters<
        typeof IntakeClientError
      >[0],
      true,
      response.status,
    );
  }
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new IntakeClientError("INVALID_RESPONSE", true);
  const reader = response.body?.getReader();
  if (!reader) throw new IntakeClientError("INVALID_RESPONSE", true);
  let total = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 65536) {
      await reader.cancel();
      throw new IntakeClientError("INVALID_RESPONSE", true);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
}
async function request(
  ctx: Context,
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown> | FormData,
): Promise<ArchivedOcrProgress | null> {
  if (!uuid.safeParse(ctx.materialVersionId).success || !ctx.csrfToken)
    throw new IntakeClientError("INVALID_INPUT");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method === "POST") headers["X-Workbench-CSRF"] = ctx.csrfToken;
  if (body && !(body instanceof FormData))
    headers["Content-Type"] = "application/json";
  const raw = await bounded(
    ctx.signal,
    method === "POST" && path.endsWith("advance") ? 165_000 : 30_000,
    async (signal) => {
      let response: Response;
      try {
        response = await (ctx.fetch ?? fetch)(path, {
          method,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers,
          signal,
          ...(body
            ? { body: body instanceof FormData ? body : JSON.stringify(body) }
            : {}),
        });
      } catch {
        throw new IntakeClientError("NETWORK_ERROR", true);
      }
      return responseJson(response);
    },
  );
  const parsed = envelope.safeParse(raw);
  if (
    !parsed.success ||
    (parsed.data.progress &&
      (parsed.data.progress.materialVersionId !== ctx.materialVersionId ||
        parsed.data.progress.stagedPages > parsed.data.progress.pageCount))
  )
    throw new IntakeClientError("INVALID_RESPONSE", true);
  return parsed.data.progress;
}
export const archivedOcrStatus = (ctx: Context) =>
  request(
    ctx,
    `/api/local/v2/materials/archived-ocr?materialVersionId=${encodeURIComponent(ctx.materialVersionId)}`,
    "GET",
  );
export async function startArchivedOcr(ctx: Context, operationId: string) {
  const value = await request(
    ctx,
    "/api/local/v2/materials/archived-ocr",
    "POST",
    {
      contractVersion: CONTRACT_VERSION,
      materialVersionId: ctx.materialVersionId,
      operationId,
    },
  );
  if (!value || value.operationId !== operationId)
    throw new IntakeClientError("INVALID_RESPONSE", true);
  return value;
}
export async function stageArchivedOcrPage(
  ctx: Context,
  revisionId: string,
  page: number,
  image: File,
) {
  const form = new FormData();
  form.set("contractVersion", CONTRACT_VERSION);
  form.set("revisionId", revisionId);
  form.set("page", String(page));
  form.set("image", image);
  const value = await request(
    ctx,
    "/api/local/v2/materials/archived-ocr-page",
    "POST",
    form,
  );
  if (!value || value.revisionId !== revisionId || value.stagedPages < page)
    throw new IntakeClientError("INVALID_RESPONSE", true);
  return value;
}
export async function advanceArchivedOcr(
  ctx: Context,
  revisionId: string,
  retryUnsent = false,
) {
  const value = await request(
    ctx,
    "/api/local/v2/materials/archived-ocr-advance",
    "POST",
    {
      contractVersion: CONTRACT_VERSION,
      revisionId,
      ...(retryUnsent ? { retryUnsent: true } : {}),
    },
  );
  if (!value || value.revisionId !== revisionId)
    throw new IntakeClientError("INVALID_RESPONSE", true);
  return value;
}
export async function archivedPdfOriginal(ctx: Context): Promise<File> {
  return bounded(ctx.signal, 10 * 60_000, async (signal) => {
    const metadata = await (ctx.fetch ?? fetch)(
      `/api/local/v2/materials/preview?materialVersionId=${encodeURIComponent(ctx.materialVersionId)}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
      },
    );
    const parsed = descriptor.safeParse(await responseJson(metadata));
    if (
      !parsed.success ||
      parsed.data.materialVersionId !== ctx.materialVersionId ||
      !parsed.data.personalOriginal ||
      parsed.data.personalOriginal.materialVersionId !== ctx.materialVersionId
    )
      throw new IntakeClientError("SOURCE_UNAVAILABLE");
    const response = await (ctx.fetch ?? fetch)(
      `/api/local/v2/materials/original?originalId=${encodeURIComponent(parsed.data.personalOriginal.originalId)}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
      },
    );
    if (
      !response.ok ||
      !response.headers.get("content-type")?.startsWith("application/pdf")
    )
      throw new IntakeClientError("SOURCE_UNAVAILABLE");
    const declared = response.headers.get("content-length");
    if (
      declared !== null &&
      (!/^[1-9][0-9]*$/.test(declared) || Number(declared) > 100_000_000)
    )
      throw new IntakeClientError("INVALID_RESPONSE", true);
    const reader = response.body?.getReader();
    if (!reader) throw new IntakeClientError("INVALID_RESPONSE", true);
    const chunks: BlobPart[] = [];
    let total = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > 100_000_000) {
          await reader.cancel();
          throw new IntakeClientError("INVALID_RESPONSE", true);
        }
        chunks.push(part.value as BlobPart);
      }
    } finally {
      reader.releaseLock();
    }
    const blob = new Blob(chunks, { type: "application/pdf" });
    if (!blob.size || (declared !== null && blob.size !== Number(declared)))
      throw new IntakeClientError("INVALID_INPUT");
    return new File([blob], "archived.pdf", { type: "application/pdf" });
  });
}
