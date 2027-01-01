import { accountFileWrite } from "../access/file-writes";
import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { uuid } from "../../lib/stage2-contracts";
import type { ParseDispatcher, ParseJob, PrivateStorage } from "./ports";

function key(value: string): string {
  if (
    typeof value !== "string" ||
    value.length > 500 ||
    !/^(original|clean|visual)\/[A-Za-z0-9_.%/-]+$/.test(value) ||
    value.includes("..") ||
    value.includes("//")
  )
    throw new IntakeError("UNAVAILABLE", 503);
  return value;
}
// These wrap EXISTING supplied bindings only. No provision, public URL, bucket
// policy, credential creation or cleanup scheduling happens in this module.
export class R2PrivateStorage implements PrivateStorage {
  constructor(private readonly bucket: R2Bucket) {}
  async put(ref: string, bytes: Uint8Array): Promise<void> {
    if (bytes.byteLength > 20 * 1024 * 1024)
      throw new IntakeError("INVALID_INPUT", 413);
    const refKey = key(ref);
    const owner = refKey.split("/")[1];
    const result = await accountFileWrite(this.bucket, owner, () =>
      this.bucket.put(refKey, Uint8Array.from(bytes), {
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: "private, no-store",
        },
      }),
    );
    if (!result) throw new IntakeError("UNAVAILABLE", 503, true);
  }
  async get(ref: string): Promise<Uint8Array | null> {
    const object = await this.bucket.get(key(ref));
    if (!object) return null;
    const size = object.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > 20 * 1024 * 1024)
      throw new IntakeError("UNAVAILABLE", 503);
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== size || bytes.byteLength > 20 * 1024 * 1024)
      throw new IntakeError("UNAVAILABLE", 503);
    return bytes.slice();
  }
  async remove(ref: string): Promise<void> {
    await this.bucket.delete(key(ref));
  }
}
const jobSchema = z
  .object({
    intakeId: uuid,
    revision: z.string().min(1).max(120),
    attempt: z.number().int().min(0).max(1000000),
  })
  .strict();
export class QueueParseDispatcher implements ParseDispatcher {
  constructor(private readonly queue: Queue<ParseJob>) {}
  async enqueue(job: ParseJob): Promise<void> {
    const parsed = jobSchema.safeParse(job);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    // References only. Original bytes, extracted text and model output stay out
    // of Queue messages. Consumers still recheck the persisted CAS/attempt.
    await this.queue.send(parsed.data);
  }
}
