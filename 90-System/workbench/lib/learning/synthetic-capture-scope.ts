// Explicitly approved test-only scope. Remove after this diagnostic window.
export const SYNTHETIC_CAPTURE = Object.freeze({
  enabled: true,
  ownerId: "1d85b241-3c48-4282-88e8-83e24fa950e0",
  sessionId: "164f3565-e46e-486a-be9e-781660b16ac6",
  previousOperationId: "5cc45f80-c03e-45f4-9f63-f099bf2c84f8",
  operationIds: Object.freeze([
    "9509c681-24f5-4f04-9342-2d826613c4ed",
    "eeca3c1f-ec1c-4b89-ac88-d4576413028c",
    "6a3d7675-f5ad-4414-a9a0-6bd8b559c561",
    "7b215ebd-280f-4e42-99c9-36f7d4769da0",
    "352c8627-4f74-4eee-978d-0d4930f1153a",
    "0309ff9f-114f-4b37-8797-01f48110e2de",
    "17be55e0-81ed-497a-adeb-166dab2da70a",
    "e801dcde-552f-46af-a550-4f4783dbfd98",
    "b3095eae-6732-404c-93a0-f17eb0488e4a",
    "dd481d53-4b13-40e6-911d-54a033d7f19c",
    "8fb99966-94d6-4bfb-8955-3d540a4282a4",
    "976a09fb-9f2e-4521-b5aa-d7d981a7d48f",
    "b0c259a8-19c3-4ff2-9dfe-611a68ab2cc9",
    "ab488bfb-1d2a-4a5a-bda9-1ca1175bec3d",
    "85a75b7d-9505-47f9-96c2-67ea8065edf3",
    "36372b27-1ab5-42b5-b9b4-9638c5c723be",
    "1bd0c8c7-fd12-4b2d-bb9f-92f09a6dff40",
    "a062b370-6094-4822-af5f-5cdf5a610955",
    "f8620938-275e-4cd9-8b7f-99c8ea2cab27",
    "4c11d784-43d3-4575-b191-d15b6d3973fa",
  ]),
  sourceFingerprint:
    "e593363b451b269dd8f51a043b9f640b6d4c279034a8da8bf49c939623ee4612",
  questionId: "PRIVATE-0573f80a14a79057-1",
  materialId: "d947a2b8-c183-41ef-87c8-05093a7b4511",
  prompt: "According to the source, what is opportunity cost defined as?",
  sourceText:
    "Opportunity cost is the value of the next best alternative forgone.",
  excerptHash:
    "b13c562bb3bef1c26c3cb943fe5d93159d6e0ba60329f45b858758f9d8723a6a",
  answer:
    "Opportunity cost is the value of the next best alternative that is forgone.",
  expiresAt: Date.parse("2026-10-30T15:00:00Z"),
});

export function syntheticCaptureActive(
  enabled = false,
  now = Date.now(),
): boolean {
  return enabled && now < SYNTHETIC_CAPTURE.expiresAt;
}

// undefined = another session; null = approved test window/count exhausted.
export function syntheticCaptureOperation(
  route: string,
  sessionId: unknown,
  previous: string | null | undefined,
  now = Date.now(),
): string | null | undefined {
  if (route !== "grade" || sessionId !== SYNTHETIC_CAPTURE.sessionId)
    return undefined;
  if (!syntheticCaptureActive(SYNTHETIC_CAPTURE.enabled, now)) return null;
  if (previous === SYNTHETIC_CAPTURE.previousOperationId)
    return SYNTHETIC_CAPTURE.operationIds[0];
  const index = SYNTHETIC_CAPTURE.operationIds.findIndex(
    (id) => id === previous,
  );
  return index >= 0
    ? (SYNTHETIC_CAPTURE.operationIds[index + 1] ?? null)
    : null;
}
