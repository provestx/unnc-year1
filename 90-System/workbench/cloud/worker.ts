import { isAppPage, STATIC_FILES } from "../lib/app-routes.mjs";
import handler from "vinext/server/fetch-handler";
import appVersion, { appCommit } from "virtual:workbench-version";
import { cloudRequest, type CloudEnv } from "./handler";
export { RoutineFire } from "./routine-fire";
import { isolatedAccountMode } from "./accounts";
import {
  consumeStage2ParseBatch,
  reconcileScheduledStage2,
} from "./stage2-runtime";
import { ensureReviewedProductionRuntime } from "./production-assembly";
import { registerProductionResourceBootstrap } from "./production-bootstrap";
import { logIntakeFailure } from "../lib/intake/errors";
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
    try {
      if (env) await registerProductionResourceBootstrap(env, appCommit ?? "");
      if (env) await ensureReviewedProductionRuntime(env, appCommit ?? "");
    } catch {
      // Missing or rejected reviews leave the 1.0 background runtime closed.
      return;
    }
    if (env) await reconcileScheduledStage2(env);
  },
  async queue(batch: MessageBatch<unknown>, env: CloudEnv) {
    try {
      await registerProductionResourceBootstrap(env, appCommit ?? "");
      await ensureReviewedProductionRuntime(env, appCommit ?? "");
    } catch {
      // A failed assembly leaves no published runtime. The consumer retries
      // valid references and acknowledges only malformed messages.
    }
    await consumeStage2ParseBatch(batch, env);
  },
  async fetch(request: Request, env: CloudEnv, ctx: ExecutionContext) {
    const url = new URL(request.url);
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
      await registerProductionResourceBootstrap(env, appCommit ?? "");
      await ensureReviewedProductionRuntime(env, appCommit ?? "");
    } catch (error) {
      // Failed 1.0 admission must not interrupt the existing cloud routes.
      logIntakeFailure("assembly", error);
    }
    const response = await cloudRequest(request, env, ctx.waitUntil?.bind(ctx));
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
    headers.set("Cache-Control", "private, no-store");
    headers.set("Vary", "Cookie");
    headers.set("X-Content-Type-Options", "nosniff");
    return versioned(
      new Response(result.body, { status: result.status, headers }),
    );
  },
};
