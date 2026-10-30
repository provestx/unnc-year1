// Temporary, explicitly enabled one-operation diagnostic. It expires without
// changing the behavior of any other session and must be removed after use.
export const SYNTHETIC_CAPTURE = Object.freeze({
  enabled: true,
  ownerId: "1d85b241-3c48-4282-88e8-83e24fa950e0",
  sessionId: "e0d795a9-f641-42fa-bf16-e9cad3956919",
  operationId: "6e88a82f-ebcb-43de-9d84-0c27754e90a7",
  sourceFingerprint:
    "e593363b451b269dd8f51a043b9f640b6d4c279034a8da8bf49c939623ee4612",
  answerId: "c2837aba-9c2b-4a0f-9f15-9fbc1828ab45",
  questionId: "PRIVATE-0573f80a14a79057-1",
  materialId: "d947a2b8-c183-41ef-87c8-05093a7b4511",
  prompt: "According to the source, what is opportunity cost defined as?",
  sourceText:
    "Opportunity cost is the value of the next best alternative forgone.",
  excerptHash:
    "b13c562bb3bef1c26c3cb943fe5d93159d6e0ba60329f45b858758f9d8723a6a",
  answer:
    "Opportunity cost is the value of the next best alternative that is forgone.",
  notBefore: Date.parse("2026-10-30T12:50:00Z"),
  expiresAt: Date.parse("2026-10-30T15:00:00Z"),
});

export function syntheticCaptureActive(
  enabled = false,
  now = Date.now(),
): boolean {
  return (
    enabled &&
    now >= SYNTHETIC_CAPTURE.notBefore &&
    now < SYNTHETIC_CAPTURE.expiresAt
  );
}

export function syntheticCaptureOperation(
  route: string,
  sessionId: unknown,
  now = Date.now(),
): string | null {
  return route === "grade" &&
    sessionId === SYNTHETIC_CAPTURE.sessionId &&
    syntheticCaptureActive(SYNTHETIC_CAPTURE.enabled, now)
    ? SYNTHETIC_CAPTURE.operationId
    : null;
}
