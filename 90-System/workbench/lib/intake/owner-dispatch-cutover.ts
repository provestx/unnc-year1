import { z } from "zod";
const handoffSchema = z
  .object({
    candidateId: z.string().uuid(),
    sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
    backupSha256: z.string().regex(/^[a-f0-9]{64}$/),
    artifactId: z.string().regex(/^[1-9][0-9]*$/),
    runId: z.string().regex(/^[1-9][0-9]*$/),
    leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
  })
  .strict();
export function parseOwnerDispatchHandoff(raw: string) {
  const value: unknown = JSON.parse(raw);
  const body =
    typeof value === "object" && value !== null && "handoff" in value
      ? (value as { handoff: unknown }).handoff
      : value;
  return handoffSchema.parse(body);
}
// One delivery only. The candidate validates owner, session, backup evidence,
// version and lease atomically; an uncertain response is never retried here.
export async function installOwnerDispatchCutover(
  raw: string,
  csrfToken: string,
  request: typeof fetch = fetch,
) {
  const handoff = parseOwnerDispatchHandoff(raw);
  if (!csrfToken) throw Error("session unavailable");
  const response = await request("/api/local/v2/admin/dispatch-cutover", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-CSRF": csrfToken,
      "Cloudflare-Workers-Version-Overrides": `unncstudy-workbench="${handoff.candidateId}"`,
    },
    body: JSON.stringify(handoff),
  });
  if (
    !response.ok ||
    response.headers.get("X-Workbench-Worker-Version") !==
      handoff.candidateId ||
    response.headers.get("X-Workbench-Commit") !== handoff.sourceSha
  )
    throw Error("cutover unconfirmed");
  const result: unknown = await response.json();
  if (
    !z
      .object({
        installed: z.literal(true),
        versionId: z.literal(handoff.candidateId),
      })
      .strict()
      .safeParse(result).success
  )
    throw Error("cutover unconfirmed");
  return { installed: true } as const;
}
