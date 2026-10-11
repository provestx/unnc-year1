import { isAppPage, STATIC_FILES } from "../lib/app-routes.mjs";
import handler from "vinext/server/fetch-handler";
import appVersion, { appCommit } from "virtual:workbench-version";
import { cloudRequest, type CloudEnv } from "./handler";
export { RoutineFire } from "./routine-fire";
import { nightlyTasks, taskConnected } from "./tasks";
import { isolatedAccountMode } from "./accounts";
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
  async scheduled(
    _event: ScheduledController,
    env: CloudEnv,
    ctx: ExecutionContext,
  ) {
    if (isolatedAccountMode(env) || !taskConnected(env)) return;
    ctx.waitUntil(
      (async () => {
        const row = await env.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='personal'",
        ).first<{ payload: string }>();
        if (!row) return;
        await nightlyTasks(env, JSON.parse(row.payload), _event.scheduledTime);
      })(),
    );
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
    const response = await cloudRequest(request, env);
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
