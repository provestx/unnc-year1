import { enqueueIntakeSchema } from "../stage2-contracts";

// Pending acceptance is separate from confirmed result caches. It never
// triggers a request: only the user can reconcile this exact operation.
const prefix = "unnc:pending-enqueue:v1:";
type Input = ReturnType<typeof enqueueIntakeSchema.parse>;
function prune() {
  const storage = window.sessionStorage;
  const rows = Object.keys(storage).filter((key) => key.startsWith(prefix));
  for (const key of rows) {
    try {
      const item = JSON.parse(storage.getItem(key)!);
      if (
        !Number.isFinite(item.savedAt) ||
        item.savedAt > Date.now() ||
        Date.now() - item.savedAt >= 86400000
      )
        storage.removeItem(key);
    } catch {
      storage.removeItem(key);
    }
  }
  while (
    Object.keys(storage).filter((key) => key.startsWith(prefix)).length > 20
  )
    storage.removeItem(
      Object.keys(storage).find((key) => key.startsWith(prefix))!,
    );
}
export function pendingAcceptance(
  accountId: string,
  intakeId?: string | null,
): Input | null {
  try {
    prune();
    const item = JSON.parse(
      window.sessionStorage.getItem(`${prefix}${accountId}:${intakeId}`) ||
        "null",
    );
    const parsed = enqueueIntakeSchema.safeParse(item?.input);
    return parsed.success && parsed.data.intakeId === intakeId
      ? parsed.data
      : null;
  } catch {
    return null;
  }
}
export function retainAcceptance(accountId: string, input: Input) {
  try {
    window.sessionStorage.setItem(
      `${prefix}${accountId}:${input.intakeId}`,
      JSON.stringify({ savedAt: Date.now(), input }),
    );
    prune();
  } catch {
    /* The live operation still retains its id if storage is disabled. */
  }
}
export function clearAcceptance(accountId: string, intakeId: string) {
  try {
    window.sessionStorage.removeItem(`${prefix}${accountId}:${intakeId}`);
  } catch {
    /* Optional storage. */
  }
}
if (typeof window !== "undefined")
  window.addEventListener("workbench-device-cache-cleared", () => {
    try {
      for (const key of Object.keys(window.sessionStorage))
        if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    } catch {
      /* Optional storage. */
    }
  });
