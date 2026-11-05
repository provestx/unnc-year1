import { AsyncLocalStorage } from "node:async_hooks";
import {
  withProductionBackupGuardWriter,
  type ProductionBackupGuardService,
  type ProductionBackupGuardWriterInput,
  type ProductionBackupWriterGate,
} from "./production-backup-guard";

type GuardedWork<T> = (
  waitUntil: (work: Promise<unknown>) => void,
) => Promise<T>;
type Execution = {
  guard: ProductionBackupGuardService;
  admission: ProductionBackupGuardWriterInput;
  // Set only by the trusted registry after all D1/R2 writers are enrolled.
  confirmedGuardedBindings?: boolean;
};
const scope = new AsyncLocalStorage<{
  guard: ProductionBackupGuardService;
  roles: ReadonlySet<string>;
  gate: ProductionBackupWriterGate;
}>();

// An internal nested upload may reuse only the exact guard and the parent
// ticket's resource roles. This avoids deadlocking a backup drain between the
// outer request ticket and a second admission for the same physical work.
export function currentBackupExecutionGate(
  guard: ProductionBackupGuardService,
  requiredRoles: readonly string[] = ["source-database", "source-originals"],
): ProductionBackupWriterGate | null {
  const current = scope.getStore();
  return current?.guard === guard &&
    requiredRoles.every((role) => current.roles.has(role))
    ? current.gate
    : null;
}

// A single real fixed-group ticket spans the entrypoint and every registered
// asynchronous continuation. Failure or an unconfirmed dispatch retains it.
export function runBackupGuardedExecution<T>(
  input: Execution,
  work: GuardedWork<T>,
): Promise<T> {
  return withProductionBackupGuardWriter(
    input.guard,
    input.admission,
    (gate) =>
      gate.run(async () => {
        const pending: Promise<unknown>[] = [];
        let accepting = true,
          result!: T,
          failure: unknown,
          failed = false;
        const waitUntil = (promise: Promise<unknown>) => {
          if (!accepting || !promise || typeof promise.then !== "function")
            throw new Error("Backup execution is closed");
          // Attach a handler immediately; a rejected continuation still prevents release.
          const tracked = Promise.resolve(promise).catch((error) => {
            if (!failed) {
              failed = true;
              failure = error;
            }
          });
          pending.push(tracked);
        };
        try {
          result = await scope.run(
            {
              guard: input.guard,
              roles: new Set(
                input.admission.resources.map((resource) => resource.role),
              ),
              gate,
            },
            () => work(waitUntil),
          );
        } catch (error) {
          failed = true;
          failure = error;
        }
        for (let at = 0; at < pending.length;) {
          const group = pending.slice(at);
          at = pending.length;
          await Promise.all(group);
        }
        accepting = false;
        if (failed) throw failure;
        return result;
      }),
    1024,
  );
}

// Return headers promptly while holding the same ticket through a streamed
// body and waitUntil tasks. A lost/cancelled stream stays pending, never
// pretending the effects behind an interrupted response are complete.
export async function runBackupGuardedRequest(
  input: Execution,
  ctx: ExecutionContext,
  work: (ctx: ExecutionContext) => Promise<Response>,
): Promise<Response> {
  if (!ctx || typeof ctx.waitUntil !== "function")
    throw new Error("Backup execution unavailable");
  let finishHold!: () => void, failHold!: (error: unknown) => void;
  const hold = new Promise<void>((resolve, reject) => {
    finishHold = resolve;
    failHold = reject;
  });
  hold.catch(() => {});
  // Register lifetime before admitting a writer: if registration is rejected,
  // no D1 or R2 work has started and no ticket can be orphaned.
  ctx.waitUntil(hold);
  let resolveResponse!: (response: Response) => void,
    rejectResponse!: (error: unknown) => void;
  const responseReady = new Promise<Response>((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  const lifecycle = runBackupGuardedExecution(input, async (waitUntil) => {
    const scoped = new Proxy(ctx, {
      get(target, key) {
        if (key === "waitUntil") return waitUntil;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const response = await work(scoped);
    if (
      !(response instanceof Response) ||
      response.bodyUsed ||
      response.status === 101
    )
      throw new Error("Backup response unavailable");
    if (!response.body) {
      resolveResponse(response);
      if (response.status >= 400 && !input.confirmedGuardedBindings)
        throw new Error("Backup response outcome not confirmed");
      return;
    }
    const reader = response.body.getReader();
    let finish!: () => void, fail!: (error: unknown) => void;
    const complete = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const part = await reader.read();
          if (part.done) {
            controller.close();
            finish();
          } else controller.enqueue(part.value);
        } catch (error) {
          controller.error(error);
          fail(error);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          fail(new Error("Backup response interrupted"));
        }
      },
    });
    resolveResponse(
      new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
    );
    await complete;
    if (response.status >= 400 && !input.confirmedGuardedBindings)
      throw new Error("Backup response outcome not confirmed");
  });
  lifecycle.then(finishHold, (error) => {
    rejectResponse(error);
    failHold(error);
  });
  return responseReady;
}
