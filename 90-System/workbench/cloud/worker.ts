import { isAppPage, STATIC_FILES } from "../lib/app-routes.mjs";
import handler from "vinext/server/fetch-handler";
import appVersion, { appCommit } from "virtual:workbench-version";
import { cloudRequest, sessionRole, type CloudEnv } from "./handler";
export { RoutineFire } from "./routine-fire";
export {
  LargePdfContainer,
  LargeOfficeContainer,
  LargeImageContainer,
} from "./large-pdf-container";
export { LargeParserHealth } from "./large-health-entrypoint";
import { configureNativeAccountPolicy, isolatedAccountMode } from "./accounts";
import { bindAccountLifecycle } from "./access/account-lifecycle";
import {
  consumeStage2ParseBatch,
  reconcileScheduledStage2,
} from "./stage2-runtime";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
import {
  bindSiteMaintenance,
  withSiteMaintenanceRequest,
  siteMaintenanceResponse,
  readSiteMaintenance,
} from "./access/site-maintenance";
import { logIntakeFailure } from "../lib/intake/errors";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import { runFixedErasure } from "./learning/fixed-erasure";
import { cleanupExpiredInviteVerification } from "./invite-verification-cleanup";
import type { RangeEnvironment } from "./production-range-entry";
async function ensureWorkerProductionRuntime(env: CloudEnv) {
  const rangeEnv = env as CloudEnv & RangeEnvironment;
  const rangeEnabled = rangeEnv.LARGE_RANGE_UPLOADS_ENABLED === "true";
  let range;
  if (rangeEnabled) {
    const entry = await import("./production-range-entry");
    if (typeof entry.registerInstalledProductionRangeGuard !== "function")
      throw new Error("Range backup writer enrollment unavailable");
    range = await entry.installedProductionRangeInfrastructure(rangeEnv);
  }
  return ensureConfiguredProductionRuntime(env, appCommit, range);
}
function versioned(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("X-Workbench-Version", appVersion);
  if (appCommit) headers.set("X-Workbench-Commit", appCommit);
  else headers.delete("X-Workbench-Commit");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
const implementation = {
  async scheduled(_event: ScheduledController, env: CloudEnv) {
    // Website tasks are saved directly in D1. Existing cron configuration
    // must not reintroduce external task reads or writes.
    if (env?.DB) {
      try {
        await cleanupExpiredInviteVerification(env.DB);
      } catch {
        console.warn("INVITATION_CLEANUP_NOT_CONFIRMED");
      }
    }
    let erasureRuntimeReady = false;
    try {
      if (env?.DB) bindSiteMaintenance(env.DB);
      const runtime = env
        ? await ensureWorkerProductionRuntime(env)
        : undefined;
      erasureRuntimeReady =
        Boolean(runtime) &&
        !isolatedAccountMode(env) &&
        env.STAGE2_ACCESS_ENABLED === "true" &&
        env.ACCOUNTS_ENABLED === "true";
    } catch {
      // Missing configured resources leave background work unavailable.
      return;
    }
    if (
      erasureRuntimeReady &&
      env?.DB &&
      appCommit &&
      _event.cron === "* * * * *"
    ) {
      try {
        await runFixedErasure(env.DB, appCommit);
      } catch {
        console.warn("FIXED_ERASURE_NOT_CONFIRMED");
      }
    }
    if (env) await reconcileScheduledStage2(env, _event.cron);
  },
  async queue(batch: MessageBatch<unknown>, env: CloudEnv) {
    try {
      if (env?.DB) bindSiteMaintenance(env.DB);
      await ensureWorkerProductionRuntime(env);
    } catch {
      // A failed assembly leaves no published runtime. The consumer retries
      // valid references and acknowledges only malformed messages.
    }
    await consumeStage2ParseBatch(batch, env);
  },
  async fetch(request: Request, env: CloudEnv, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/practice/mastery") {
      url.pathname = "/practice/recall";
      url.searchParams.set("previous", "practice");
      return versioned(Response.redirect(url.toString(), 308));
    }
    if (
      !isolatedAccountMode(env) &&
      url.protocol === "http:" &&
      !["localhost", "127.0.0.1"].includes(url.hostname)
    ) {
      url.protocol = "https:";
      return versioned(Response.redirect(url.toString(), 308));
    }
    if (url.pathname === "/api/public/app-version") {
      const allowed = request.method === "GET";
      // This public build-only response runs before authentication and never
      // reads D1, creates a form token or depends on a session/secret.
      return versioned(
        new Response(
          JSON.stringify(
            allowed
              ? { version: appVersion, commit: appCommit }
              : { error: "请求方法不允许" },
          ),
          {
            status: allowed ? 200 : 405,
            headers: {
              "Content-Type": "application/json;charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "X-Robots-Tag": "noindex, nofollow",
              "Referrer-Policy": "no-referrer",
              ...(!allowed ? { Allow: "GET" } : {}),
            },
          },
        ),
      );
    }
    try {
      if (env?.DB) bindSiteMaintenance(env.DB);
      if (request.method === "GET" && url.pathname === "/api/local/v2/me") {
        if (
          !isolatedAccountMode(env) &&
          env?.DB &&
          env.ACCOUNTS_ENABLED === "true" &&
          env.STAGE2_ACCESS_ENABLED === "true"
        ) {
          configureNativeAccountPolicy(env.DB);
          bindAccountLifecycle(env.DB, []);
        }
      } else await ensureWorkerProductionRuntime(env);
    } catch (error) {
      // Preserve existing cloud authentication when a module is unavailable.
      logIntakeFailure("assembly", error);
    }
    try {
      return versioned(
        await withSiteMaintenanceRequest(
          request,
          env,
          sessionRole,
          async () => {
            const response = await cloudRequest(
              request,
              env,
              ctx.waitUntil?.bind(ctx),
            );
            if (response) return versioned(response);
            const path = url.pathname;
            const pageRequest = isAppPage(path)
              ? new Request(new URL("/" + url.search, url), request)
              : request;
            const result =
              path.startsWith("/_next/static/") || STATIC_FILES.includes(path)
                ? await env.ASSETS.fetch(request)
                : await handler.fetch(pageRequest, env, ctx);
            const headers = new Headers(result.headers);
            headers.set("X-Robots-Tag", "noindex, nofollow");
            // Only the retained-build wrapper can prove a public asset's
            // provenance. All fallback responses remain private.
            headers.set("Cache-Control", "private, no-store");
            headers.set("Vary", "Cookie");
            headers.set("X-Content-Type-Options", "nosniff");
            return versioned(
              new Response(result.body, { status: result.status, headers }),
            );
          },
          {
            versionId: (
              env as CloudEnv & { WORKER_VERSION_METADATA?: { id?: string } }
            ).WORKER_VERSION_METADATA?.id,
            sourceSha: appCommit || undefined,
          },
        ),
      );
    } catch (error) {
      logIntakeFailure("assembly", error);
      if (error instanceof ReleaseMaintenanceError && env.DB) {
        const state = await readSiteMaintenance(env.DB).catch(() => null);
        if (state?.enabled)
          return versioned(
            siteMaintenanceResponse(
              state,
              !url.pathname.startsWith("/api/"),
              request.method === "HEAD",
            ),
          );
      }
      return versioned(
        new Response(
          request.method === "HEAD"
            ? null
            : JSON.stringify({
                error: "服务暂时不可用，请稍后重试。你的草稿仍保留在当前页面。",
              }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json;charset=utf-8",
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          },
        ),
      );
    }
  },
};

export default {
  async scheduled(event: ScheduledController, env: CloudEnv) {
    if (
      (env as CloudEnv & RangeEnvironment)?.LARGE_RANGE_UPLOADS_ENABLED !==
      "true"
    )
      return implementation.scheduled(event, env);
    try {
      const entry = await import("./production-range-entry");
      const execution = await entry.installedProductionBackupExecution(
        env as CloudEnv & RangeEnvironment,
        "scheduled",
      );
      const { runBackupGuardedExecution } =
        await import("./production-backup-execution");
      return await runBackupGuardedExecution(execution, async () =>
        implementation.scheduled(event, execution.environment as CloudEnv),
      );
    } catch {
      console.warn("BACKUP_GUARDED_SCHEDULE_UNCONFIRMED");
    }
  },
  async queue(batch: MessageBatch<unknown>, env: CloudEnv) {
    if (
      (env as CloudEnv & RangeEnvironment)?.LARGE_RANGE_UPLOADS_ENABLED !==
      "true"
    )
      return implementation.queue(batch, env);
    const entry = await import("./production-range-entry");
    const execution = await entry.installedProductionBackupExecution(
      env as CloudEnv & RangeEnvironment,
      "queue",
    );
    const { runBackupGuardedExecution } =
      await import("./production-backup-execution");
    return runBackupGuardedExecution(execution, async () =>
      implementation.queue(batch, execution.environment as CloudEnv),
    );
  },
  async fetch(request: Request, env: CloudEnv, ctx: ExecutionContext) {
    // This build-only endpoint returns before authentication, D1 and R2 and is
    // needed to identify the running version even while a backup is draining.
    if (new URL(request.url).pathname === "/api/public/app-version")
      return implementation.fetch(request, env, ctx);
    if (
      (env as CloudEnv & RangeEnvironment)?.LARGE_RANGE_UPLOADS_ENABLED !==
      "true"
    )
      return implementation.fetch(request, env, ctx);
    const entry = await import("./production-range-entry");
    const execution = await entry.installedProductionBackupExecution(
      env as CloudEnv & RangeEnvironment,
      "request",
    );
    const { runBackupGuardedRequest } =
      await import("./production-backup-execution");
    return runBackupGuardedRequest(execution, ctx, (scoped) =>
      implementation.fetch(request, execution.environment as CloudEnv, scoped),
    );
  },
};
