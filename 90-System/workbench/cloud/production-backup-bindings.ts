import type { ProductionBackupGuardService } from "./production-backup-guard";
import { currentBackupExecutionGate } from "./production-backup-execution";

// Candidate bindings are created by trusted server initialization for one
// fixed resource group. Every dispatch is tracked even if application code
// catches its error; use outside an admitted execution fails closed.
export function createBackupGuardedBindings(input: {
  guard: ProductionBackupGuardService;
  db: D1Database;
  originals: R2Bucket;
  clean: R2Bucket;
}): { db: D1Database; originals: R2Bucket; clean: R2Bucket } {
  if (
    !input.guard ||
    !input.db ||
    !input.originals ||
    !input.clean ||
    input.originals === input.clean
  )
    throw new Error("Backup guarded bindings unavailable");
  const gate = (role: string) => {
    const value = currentBackupExecutionGate(input.guard, [role]);
    if (!value) throw new Error("Backup guarded execution unavailable");
    return value;
  };
  const confirmedResult = (result: unknown): unknown => {
    const results = Array.isArray(result) ? result : [result];
    if (
      results.some(
        (item) =>
          item !== null &&
          typeof item === "object" &&
          "success" in item &&
          item.success === false,
      )
    )
      throw new Error("Backup guarded database result unconfirmed");
    return result;
  };
  const statements = new WeakMap<object, object>();
  const statement = (target: object): object => {
    const proxy = new Proxy(Object.create(null), {
      get(_unused, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "bind")
          return (...args: unknown[]) =>
            statement(Reflect.apply(value, target, args));
        if (["run", "all", "first", "raw"].includes(String(key)))
          return (...args: unknown[]) =>
            gate("source-database").run(async () => {
              const result = await Reflect.apply(value, target, args);
              return key === "run" || key === "all"
                ? confirmedResult(result)
                : result;
            });
        return () => {
          throw new Error("Unsupported backup guarded statement method");
        };
      },
    });
    statements.set(proxy, target);
    return proxy;
  };
  const database = (target: object): object =>
    new Proxy(Object.create(null), {
      get(_unused, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "prepare")
          return (...args: unknown[]) =>
            statement(Reflect.apply(value, target, args));
        if (key === "withSession")
          return (...args: unknown[]) =>
            database(Reflect.apply(value, target, args));
        if (key === "batch")
          return (items: object[]) => {
            if (
              !Array.isArray(items) ||
              items.some((item) => !statements.has(item))
            )
              throw new Error("Backup statement scope unavailable");
            return gate("source-database").run(async () =>
              confirmedResult(
                await Reflect.apply(value, target, [
                  items.map((item) => statements.get(item)),
                ]),
              ),
            );
          };
        if (key === "exec")
          return (...args: unknown[]) =>
            gate("source-database").run(async () =>
              confirmedResult(await Reflect.apply(value, target, args)),
            );
        if (["dump", "getBookmark"].includes(String(key)))
          return (...args: unknown[]) => Reflect.apply(value, target, args);
        return () => {
          throw new Error("Unsupported backup guarded database method");
        };
      },
    });
  const multipart = (target: object, role: string): object =>
    new Proxy(Object.create(null), {
      get(_unused, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (["uploadPart", "complete", "abort"].includes(String(key)))
          return (...args: unknown[]) =>
            gate(role).run(
              async () => await Reflect.apply(value, target, args),
            );
        return () => {
          throw new Error("Unsupported backup guarded multipart method");
        };
      },
    });
  const bucket = (target: R2Bucket, role: string): R2Bucket =>
    new Proxy(Object.create(null), {
      get(_unused, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (["put", "delete"].includes(String(key)))
          return (...args: unknown[]) =>
            gate(role).run(
              async () => await Reflect.apply(value, target, args),
            );
        if (key === "createMultipartUpload")
          return (...args: unknown[]) =>
            gate(role).run(async () =>
              multipart(await Reflect.apply(value, target, args), role),
            );
        if (key === "resumeMultipartUpload")
          return (...args: unknown[]) =>
            multipart(Reflect.apply(value, target, args), role);
        if (["head", "get", "list"].includes(String(key)))
          return (...args: unknown[]) => Reflect.apply(value, target, args);
        return () => {
          throw new Error("Unsupported backup guarded bucket method");
        };
      },
    }) as R2Bucket;
  return {
    db: database(input.db) as D1Database,
    originals: bucket(input.originals, "source-originals"),
    clean: bucket(input.clean, "source-clean"),
  };
}
