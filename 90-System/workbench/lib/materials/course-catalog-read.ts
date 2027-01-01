import { privateWriteCoordinator } from "../private-write-coordinator";
import {
  boundedLearningJson,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
} from "../learning/response-capacity";
import {
  READ_SCOPE_REQUEST,
  READ_SCOPE_OWNER,
  READ_SCOPE_GRANT,
  PrivateReadScopeError,
} from "../private-read-scope";
import { z } from "zod";
import { uuid } from "../stage2-contracts";

export const catalogSchema = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    courses: z.array(
      z
        .object({
          courseId: uuid,
          academicYear: z.string(),
          term: z.enum(["semester_1", "semester_2", "summer", "other"]),
          name: z.string(),
          code: z.string(),
          aliases: z.array(
            z
              .object({
                source: z.enum(["legacy", "display"]),
                value: z.string(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();

type Scope = { accountId: string; grantRevision: string; csrfToken: string };
type Entry = {
  accountId: string;
  controller: AbortController;
  readers: number;
  pending: Promise<z.infer<typeof catalogSchema>>;
  done: boolean;
  retainForNavigation?: boolean;
  completedAt: number;
  timer?: ReturnType<typeof setTimeout>;
};
const entries = new Map<string, Entry>();
const versions = new Map<string, number>();
const aborted = () => new DOMException("Read cancelled", "AbortError");
function invalidate(accountId?: string) {
  for (const [key, entry] of entries) {
    if (accountId && entry.accountId !== accountId) continue;
    entry.controller.abort();
    if (entry.timer) clearTimeout(entry.timer);
    entries.delete(key);
  }
  if (accountId) versions.set(accountId, (versions.get(accountId) ?? 0) + 1);
  else versions.clear();
}
if (typeof window !== "undefined") {
  window.addEventListener("workbench-device-cache-cleared", () => invalidate());
  const invalidateCourseCatalog = (event: Event) => {
    const detail = (
      event as CustomEvent<{ accountId?: string; prefixes?: string[] }>
    ).detail;
    if (!detail?.accountId) return invalidate();
    if (
      !detail.prefixes?.length ||
      detail.prefixes.some(
        (prefix) =>
          "courses:".startsWith(prefix) || prefix.startsWith("courses:"),
      )
    )
      invalidate(detail.accountId);
  };
  window.addEventListener(
    "workbench-private-write-start",
    invalidateCourseCatalog,
  );
  window.addEventListener("workbench-private-write", invalidateCourseCatalog);
}

// A consumer cancelling never cancels another. Completed values survive only
// briefly and only within the same verified identity and write epoch.
export async function readSharedCourseCatalog(
  scope: Scope,
  signal: AbortSignal,
  options?: { force?: boolean; retainForNavigation?: boolean },
): Promise<z.infer<typeof catalogSchema>> {
  const writeScope = JSON.stringify([scope.accountId, scope.csrfToken]);
  while (privateWriteCoordinator.blocks(writeScope, "courses:")) {
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(aborted());
      const finish = () => {
        cleanup();
        resolve();
      };
      const cancel = () => {
        cleanup();
        reject(aborted());
      };
      const cleanup = () => {
        window.removeEventListener("workbench-private-write", finish);
        signal.removeEventListener("abort", cancel);
      };
      window.addEventListener("workbench-private-write", finish, {
        once: true,
      });
      signal.addEventListener("abort", cancel, { once: true });
      if (!privateWriteCoordinator.blocks(writeScope, "courses:")) finish();
    });
  }
  if (signal.aborted) throw aborted();
  const epoch = versions.get(scope.accountId) ?? 0;
  const key = JSON.stringify([
    scope.accountId,
    scope.grantRevision,
    scope.csrfToken,
    epoch,
  ]);
  let entry = entries.get(key);
  const lifetime = (value: Entry) => (value.retainForNavigation ? 15_000 : 500);
  const retain = (value: Entry) => {
    if (value.timer) clearTimeout(value.timer);
    const ttl = lifetime(value);
    value.timer = setTimeout(
      () => {
        if (entries.get(key) === value) entries.delete(key);
      },
      Math.max(0, ttl - (Date.now() - value.completedAt)),
    );
  };
  if (
    entry?.done &&
    (options?.force || Date.now() - entry.completedAt >= lifetime(entry))
  ) {
    if (entry.timer) clearTimeout(entry.timer);
    entries.delete(key);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const created: Entry = {
      accountId: scope.accountId,
      controller,
      readers: 0,
      done: false,
      completedAt: 0,
      pending: Promise.resolve({
        contractVersion: "unnc-stage2-v1",
        courses: [],
      }),
    };
    entries.set(key, created);
    created.pending = (async () => {
      const response = await fetch("/api/local/v2/courses", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { [READ_SCOPE_REQUEST]: "1" },
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30_000),
        ]),
      });
      if (!response.ok)
        throw Object.assign(new Error("课程目录读取未完成"), {
          status: response.status,
        });
      let grant = "";
      try {
        grant = decodeURIComponent(
          response.headers.get(READ_SCOPE_GRANT) ?? "",
        );
      } catch {
        throw Object.assign(new PrivateReadScopeError(), {
          message: "课程目录身份无法确认",
        });
      }
      if (
        response.headers.get(READ_SCOPE_OWNER) !== scope.accountId ||
        grant !== scope.grantRevision
      )
        throw Object.assign(new PrivateReadScopeError(), {
          message: "课程目录身份无法确认",
        });
      const value = catalogSchema.parse(
        await boundedLearningJson(
          response,
          LEARNING_SESSION_RESPONSE_MAX_BYTES,
        ),
      );
      if (
        controller.signal.aborted ||
        entries.get(key) !== created ||
        (versions.get(scope.accountId) ?? 0) !== epoch
      )
        throw aborted();
      created.done = true;
      created.completedAt = Date.now();
      retain(created);
      return value;
    })().catch((error) => {
      if (entries.get(key) === created) entries.delete(key);
      throw error;
    });
    entry = created;
  }
  // Joining another view's read never extends its lifetime beyond the
  // original completion time. Writes and scope changes still fence reuse.
  if (options?.retainForNavigation && !entry.retainForNavigation) {
    entry.retainForNavigation = true;
    if (entry.done) retain(entry);
  }
  const selected = entry;
  selected.readers++;
  return new Promise((resolve, reject) => {
    let finished = false;
    const settle = (fn: () => void) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", cancel);
      selected.readers--;
      if (!selected.done && selected.readers === 0) {
        selected.controller.abort();
        if (entries.get(key) === selected) entries.delete(key);
      }
      fn();
    };
    const cancel = () => settle(() => reject(aborted()));
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) return cancel();
    selected.pending.then(
      (value) =>
        settle(() =>
          entries.get(key) === selected &&
          (versions.get(scope.accountId) ?? 0) === epoch
            ? resolve(value)
            : reject(aborted()),
        ),
      (error) => settle(() => reject(error)),
    );
  });
}
