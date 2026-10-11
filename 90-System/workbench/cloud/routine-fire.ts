import { DurableObject } from "cloudflare:workers";
// 网站在香港机房（HKG）运行，Anthropic 接口拒绝该地区的请求（403 Request not allowed）。
// 唤起请求改由固定放在美国西部的 Durable Object 转发；它只转发到 api.anthropic.com 的定时任务唤起地址，不存任何数据。
export class RoutineFire extends DurableObject {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (!/^\/v1\/claude_code\/routines\/[\w-]+\/fire$/.test(url.pathname))
      return new Response("not found", { status: 404 });
    return fetch("https://api.anthropic.com" + url.pathname, {
      method: "POST",
      headers: request.headers,
      body: await request.text(),
    });
  }
}
export type RoutineFireNamespace = DurableObjectNamespace<RoutineFire>;
// 名字固定：位置在首次创建时按 locationHint 确定，之后不变。
export function routineFetch(
  ns: RoutineFireNamespace | undefined,
  url: string,
  init: RequestInit,
) {
  return ns
    ? ns
        .get(ns.idFromName("anthropic-wnam"), { locationHint: "wnam" })
        .fetch(url, init)
    : fetch(url, init);
}
