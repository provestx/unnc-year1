// Read all provider pages before creating any fixed application. No results or
// credential values are logged or returned to a caller.
import { accountId } from "./release-backup.mjs";

export async function assertLargeContainerInventoryAvailable(
  specs,
  { request = fetch, token = process.env.CLOUDFLARE_API_TOKEN } = {},
) {
  if (
    !Array.isArray(specs) ||
    specs.length !== 3 ||
    typeof request !== "function" ||
    typeof token !== "string" ||
    !token
  )
    throw Error("Container inventory check unavailable");
  const names = new Set(specs.map((item) => item?.request?.name));
  const namespaces = new Set(
    specs.map((item) => item?.request?.durable_objects?.namespace_id),
  );
  if (
    names.size !== 3 ||
    namespaces.size !== 3 ||
    [...names].some((name) => typeof name !== "string") ||
    [...namespaces].some(
      (id) => typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id),
    )
  )
    throw Error("Ambiguous proposed container applications");
  let pageToken;
  const seen = new Set();
  for (let page = 0; page < 50; page++) {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/containers/applications`,
    );
    url.searchParams.set("per_page", "100");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    let response, body;
    try {
      response = await request(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      body = await response.json();
    } catch {
      throw Error("Container inventory request failed");
    }
    if (
      !response.ok ||
      body?.success !== true ||
      !Array.isArray(body.result) ||
      !body.result_info ||
      typeof body.result_info !== "object"
    )
      throw Error("Container inventory response unavailable");
    for (const application of body.result) {
      if (!application || typeof application.name !== "string")
        throw Error("Container inventory response ambiguous");
      if (
        names.has(application.name) ||
        namespaces.has(application.durable_objects?.namespace_id)
      )
        throw Error("Container application name or namespace already exists");
    }
    const next = body.result_info.next_page_token;
    if (next === undefined || next === null || next === "") return;
    if (typeof next !== "string" || next.length > 2048 || seen.has(next))
      throw Error("Container inventory pagination ambiguous");
    seen.add(next);
    pageToken = next;
  }
  throw Error("Container inventory pagination limit reached");
}
