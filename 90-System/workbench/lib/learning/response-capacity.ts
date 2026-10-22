// Current repository-bounded full session envelope, including 100 answers,
// per-answer grades and the job's repeated validatedGrade. A UTF-16 code unit
// needs at most six UTF-8 JSON bytes (escaped control/lone-surrogate case).
// This does not authorize model dispatch or prove platform memory/storage limits.
export const LEARNING_DEFAULT_RESPONSE_MAX_BYTES = 1024 * 1024;
// Up to 100 saved grades plus 20 repeated job grades. Each report adds at most
// 24 * 300 * 6 escaped bytes plus bounded field/array syntax (<43,400 bytes).
// Existing sourceText snapshots add up to 20 questions * 20 excerpts, each
// <=4,000 code units plus bounded references/JSON syntax (<24,600 bytes).
export const LEARNING_SESSION_ENVELOPE_UPPER_BYTES =
  10_175_033 + 120 * (43_400 + 6_500) + 400 * 24_600;
export const LEARNING_SESSION_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;

const invalid = () => new Error("INVALID_RESPONSE");

// Streaming fatal UTF-8 decoding avoids retaining both a complete byte-chunk
// list and a second concatenated byte buffer. Callers still validate the strict
// response schema, ownership, source and operation before using any value.
export async function boundedLearningJson(
  response: Response,
  limit = LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
): Promise<unknown> {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > LEARNING_SESSION_RESPONSE_MAX_BYTES ||
    !response.headers.get("content-type")?.includes("application/json") ||
    Number(response.headers.get("content-length") || 0) > limit ||
    !response.body
  )
    throw invalid();
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw invalid();
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch {
    await reader.cancel().catch(() => {});
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}
