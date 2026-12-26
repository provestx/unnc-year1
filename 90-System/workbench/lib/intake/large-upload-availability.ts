import { z } from "zod";
import { IntakeClientError } from "./client";

const statusSchema = z.object({
  contractVersion: z.literal("unnc-stage2-v1"),
  accountId: z.string(),
  largeUploadFormats: z
    .object({ pdf: z.boolean(), office: z.boolean(), image: z.boolean() })
    .strict(),
});

export async function requireLargeUploadAvailability(
  file: File,
  accountId: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  let response: Response;
  try {
    response = await request("/api/local/v2/model-status", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  if (!response.ok)
    throw new IntakeClientError("UNAVAILABLE", true, response.status);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
  const status = statusSchema.safeParse(raw);
  const kind = /\.pdf$/i.test(file.name)
    ? "pdf"
    : /\.(docx|pptx)$/i.test(file.name)
      ? "office"
      : /\.(png|jpe?g)$/i.test(file.name)
        ? "image"
        : null;
  if (!kind || !status.success || status.data.accountId !== accountId)
    throw new IntakeClientError("UNAVAILABLE", true);
  if (!status.data.largeUploadFormats[kind])
    throw new IntakeClientError("UNAVAILABLE", true, null, "large_unavailable");
}
