import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// The proof is committed only after the complete candidate response stream has
// been pulled and independently hashed. Cancellation or truncation is failure.
export function candidateOriginalProof(
  response: Response,
  expected: { byteLength: number; sha256: string },
  persist: () => Promise<void>,
): Response {
  if (
    !response.ok ||
    !response.body ||
    response.headers.get("Content-Length") !== String(expected.byteLength)
  )
    throw Error("Candidate original response unavailable");
  const reader = response.body.getReader(),
    digest = sha256.create();
  let count = 0,
    finished = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (!chunk.done) {
          count += chunk.value.byteLength;
          if (count > expected.byteLength)
            throw Error("Candidate original length differs");
          digest.update(chunk.value);
          controller.enqueue(chunk.value);
          return;
        }
        if (
          count !== expected.byteLength ||
          bytesToHex(digest.digest()) !== expected.sha256
        )
          throw Error("Candidate original digest differs");
        await persist();
        finished = true;
        controller.close();
        reader.releaseLock();
      } catch (error) {
        if (!finished) {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        controller.error(error);
      }
    },
    async cancel() {
      if (!finished) {
        await reader.cancel();
        reader.releaseLock();
      }
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
