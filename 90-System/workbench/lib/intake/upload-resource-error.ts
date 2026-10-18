export const uploadResourceReasons = [
  "ACTIVE_INTAKES",
  "DAILY_UPLOAD_BYTES",
] as const;
export const uploadResourceStages = [
  "preflight",
  "after_write_failure",
] as const;
export type UploadResourceDiagnostic = Readonly<{
  reason: (typeof uploadResourceReasons)[number];
  stage: (typeof uploadResourceStages)[number];
}>;

// Only fixed server-owned tags cross the boundary. No counts or account data.
export function parseUploadResourceDiagnostic(
  reason: unknown,
  stage: unknown,
): UploadResourceDiagnostic | null {
  if (
    !uploadResourceReasons.some((value) => value === reason) ||
    !uploadResourceStages.some((value) => value === stage)
  )
    return null;
  return { reason, stage } as UploadResourceDiagnostic;
}
