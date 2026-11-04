import { isAppPage, STATIC_FILES } from "../lib/app-routes.mjs";
import handler from "vinext/server/fetch-handler";
import appVersion, { appCommit } from "virtual:workbench-version";
import { cloudRequest, sessionRole, type CloudEnv } from "./handler";
export { RoutineFire } from "./routine-fire";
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
export default {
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
        ? await ensureConfiguredProductionRuntime(env, appCommit)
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
      await ensureConfiguredProductionRuntime(env, appCommit);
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
      } else await ensureConfiguredProductionRuntime(env, appCommit);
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
            // Only the retained-build wrapper can prove a hashed asset is
            // from the current public build. The fallback may point at a
            // retained private namespace, so cache only explicit public files.
            const contentType = headers.get("Content-Type") || "";
            const publicType =
              (path === "/favicon.svg" &&
                /^image\/svg\+xml(?:;|$)/i.test(contentType)) ||
              (path === "/pdf.worker.min.mjs" &&
                /^(?:text|application)\/javascript(?:;|$)/i.test(
                  contentType,
                )) ||
              (path === "/pdfjs-LICENSE.txt" &&
                /^text\/plain(?:;|$)/i.test(contentType));
            if (
              STATIC_FILES.includes(path) &&
              ["GET", "HEAD"].includes(request.method) &&
              (result.status === 200 || result.status === 304) &&
              (result.status === 304 || publicType) &&
              !headers.has("Set-Cookie") &&
              !request.headers.has("Range")
            ) {
              headers.set(
                "Cache-Control",
                "public, max-age=86400, stale-while-revalidate=604800",
              );
              const vary = (headers.get("Vary") || "")
                .split(",")
                .map((item) => item.trim())
                .filter((item) => item && item.toLowerCase() !== "cookie");
              if (vary.length) headers.set("Vary", vary.join(", "));
              else headers.delete("Vary");
            } else {
              headers.set("Cache-Control", "private, no-store");
              headers.set("Vary", "Cookie");
            }
            headers.set("X-Content-Type-Options", "nosniff");
            return versioned(
              new Response(result.body, { status: result.status, headers }),
            );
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
