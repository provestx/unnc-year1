import { fileEntryRedirect } from "../lib/study-sites.mjs";
import { isAppPage, isPublicPage, STATIC_FILES } from "../lib/app-routes.mjs";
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
  stage2Runtime,
} from "./stage2-runtime";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
import {
  bindSiteMaintenance,
  withSiteMaintenanceRequest,
  siteMaintenanceResponse,
  readSiteMaintenance,
} from "./access/site-maintenance";
import { withInflightReadScope } from "./access/inflight-read";
import { logIntakeFailure } from "../lib/intake/errors";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import { runFixedErasure } from "./learning/fixed-erasure";
import { cleanupExpiredInviteVerification } from "./invite-verification-cleanup";
import type { RangeEnvironment } from "./production-range-entry";
import {
  routeRangeCandidateRequest,
  isRangeCandidateRequest,
} from "./range-candidate-gateway";
async function ensureWorkerProductionRuntime(env: CloudEnv) {
  const rangeEnv = env as CloudEnv & RangeEnvironment;
  const rangeEnabled = rangeEnv.LARGE_RANGE_UPLOADS_ENABLED === "true";
  let range;
  if (rangeEnabled) {
    const entry = await import("./production-range-entry");
    range = await entry.installedProductionRangeInfrastructure(rangeEnv);
  }
  return ensureConfiguredProductionRuntime(env, appCommit, range);
}
function versioned(response: Response, workerVersionId?: string) {
  const headers = new Headers(response.headers);
  headers.set("X-Workbench-Version", appVersion);
  if (appCommit) headers.set("X-Workbench-Commit", appCommit);
  else headers.delete("X-Workbench-Commit");
  if (
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(workerVersionId ?? "")
  )
    headers.set("X-Workbench-Worker-Version", workerVersionId!);
  else headers.delete("X-Workbench-Worker-Version");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
const HASHED_BUILD_ASSET =
  /^\/_next\/static\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]*[.-]([A-Za-z0-9_-]{8,})\.(?:js|css|woff2?|ttf)$/;

// Content-addressed /_next/static files are build output, identical for every
// account. The retained-build wrapper is still the only path allowed to claim
// public provenance, so this fallback stays private. A successful response can
// be reused by the same browser. Errors, plain names, query strings and any
// response that sets a cookie stay uncached.
function privateStaticCache(url: URL, result: Response) {
  const token = HASHED_BUILD_ASSET.exec(url.pathname)?.[1];
  const contentAddressed =
    !!token &&
    !url.search &&
    (/[0-9]/.test(token) || (/[A-Z]/.test(token) && /[a-z]/.test(token)));
  if (
    result.status === 200 &&
    contentAddressed &&
    !result.headers.has("Set-Cookie")
  )
    return "private, max-age=31536000, immutable";
  return "private, no-store";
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
    const candidate = routeRangeCandidateRequest(request, {
      versionId: (
        env as CloudEnv & { WORKER_VERSION_METADATA?: { id?: string } }
      ).WORKER_VERSION_METADATA?.id,
      sourceSha: appCommit || undefined,
    });
    if (candidate instanceof Response) return candidate;
    if (candidate instanceof Request) request = candidate;
    const respond = (response: Response) =>
      versioned(
        response,
        (env as CloudEnv & { WORKER_VERSION_METADATA?: { id?: string } })
          .WORKER_VERSION_METADATA?.id,
      );
    const url = new URL(request.url);
    const fileEntry = fileEntryRedirect(url, request.method);
    if (fileEntry) return respond(fileEntry);
    if (request.method === "GET" && url.pathname === "/practice/mastery") {
      url.pathname = "/practice/recall";
      url.searchParams.set("previous", "practice");
      return respond(Response.redirect(url.toString(), 308));
    }
    if (
      !isolatedAccountMode(env) &&
      url.protocol === "http:" &&
      !["localhost", "127.0.0.1"].includes(url.hostname)
    ) {
      url.protocol = "https:";
      return respond(Response.redirect(url.toString(), 308));
    }
    if (url.pathname === "/api/public/app-version") {
      const allowed = request.method === "GET";
      // This public build-only response runs before authentication and never
      // reads D1, creates a form token or depends on a session/secret.
      return respond(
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
      return await withInflightReadScope(async () =>
        respond(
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
              if (response) return respond(response);
              const path = url.pathname;
              const publicPage = isPublicPage(path);
              const pageRequest = publicPage
                ? (() => {
                    const cleanHeaders = new Headers(request.headers);
                    cleanHeaders.delete("cookie");
                    cleanHeaders.delete("authorization");
                    return new Request(url.toString(), {
                      method: request.method,
                      headers: cleanHeaders,
                    });
                  })()
                : isAppPage(path)
                  ? new Request(new URL("/" + url.search, url), request)
                  : request;
              const result =
                path.startsWith("/_next/static/") || STATIC_FILES.includes(path)
                  ? await env.ASSETS.fetch(request)
                  : await handler.fetch(pageRequest, env, ctx);
              const headers = new Headers(result.headers);
              headers.set("X-Robots-Tag", "noindex, nofollow");
              headers.set(
                "Cache-Control",
                publicPage
                  ? "public, max-age=0, must-revalidate"
                  : privateStaticCache(url, result),
              );
              if (!publicPage) headers.set("Vary", "Cookie");
              // Only the authenticated Today document reaches this fallback.
              // Let its normal first two same-origin GETs overlap JS download.
              // No identity or response data is embedded in the document.
              if (
                request.method === "GET" &&
                (path === "/" || path === "/today") &&
                result.status === 200 &&
                headers.get("Content-Type")?.startsWith("text/html") &&
                request.headers.get("Sec-Fetch-Dest") === "document" &&
                !request.headers.has("Sec-Purpose")
              ) {
                for (const endpoint of ["/auth/me", "/api/local/v2/me"])
                  headers.append(
                    "Link",
                    `<${endpoint}>; rel=preload; as=fetch; crossorigin=anonymous`,
                  );
              }
              headers.set("X-Content-Type-Options", "nosniff");
              if (publicPage) headers.set("Referrer-Policy", "no-referrer");
              return respond(
                new Response(result.body, { status: result.status, headers }),
              );
            },
            {
              versionId: (
                env as CloudEnv & { WORKER_VERSION_METADATA?: { id?: string } }
              ).WORKER_VERSION_METADATA?.id,
              sourceSha: appCommit || undefined,
              candidateRequest:
                isRangeCandidateRequest(request) &&
                (env as CloudEnv & RangeEnvironment)
                  .LARGE_RANGE_UPLOADS_ENABLED === "true",
              advanceCandidate: async (ownerId, intakeId) => {
                const runtime = stage2Runtime(env);
                if (!runtime) throw new Error("candidate runtime unavailable");
                return runtime.automaticCandidate(ownerId, intakeId);
              },
            },
          ),
        ),
      );
    } catch (error) {
      logIntakeFailure("assembly", error);
      if (error instanceof ReleaseMaintenanceError && env.DB) {
        const state = await readSiteMaintenance(env.DB).catch(() => null);
        if (state?.enabled)
          return respond(
            siteMaintenanceResponse(
              state,
              !url.pathname.startsWith("/api/"),
              request.method === "HEAD",
            ),
          );
      }
      return respond(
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

export default implementation;
