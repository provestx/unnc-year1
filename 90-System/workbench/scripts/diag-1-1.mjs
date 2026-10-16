// Temporary GET-only metadata observation. No lease, export, AI, auth or write.
const root =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50";
const worker = "/workers/scripts/unncstudy-workbench";
async function get(path) {
  const response = await fetch(root + path, {
    method: "GET",
    headers: { Authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json().catch(() => null);
  console.log(
    JSON.stringify({
      path: path.endsWith("/deployments") ? "deployments" : "active-version",
      status: response.status,
      success: body?.success === true,
    }),
  );
  if (!response.ok || body?.success !== true)
    throw new Error("GET metadata unavailable");
  return body.result;
}
try {
  if (!process.env.CLOUDFLARE_API_TOKEN)
    throw new Error("Actions credential unavailable");
  const deployment = await get(worker + "/deployments");
  const versions = deployment.deployments?.[0]?.versions;
  console.log(
    JSON.stringify({
      label: "active_shape",
      count: versions?.length ?? 0,
      single100: versions?.length === 1 && versions[0].percentage === 100,
    }),
  );
  if (versions?.length !== 1 || typeof versions[0].version_id !== "string")
    throw new Error("Single active version required");
  const version = await get(
    worker + "/versions/" + encodeURIComponent(versions[0].version_id),
  );
  const bindings = version.resources?.bindings;
  if (!Array.isArray(bindings)) throw new Error("Binding metadata unavailable");
  const flags = [
    "ACCOUNTS_ENABLED",
    "STAGE2_ACCESS_ENABLED",
    "STAGE2_MAINTENANCE_ENABLED",
  ];
  console.log(
    JSON.stringify({
      label: "required_configuration",
      count: bindings.length,
      flags: flags.map((name) => {
        const binding = bindings.find((item) => item.name === name);
        const value = binding?.text ?? binding?.value;
        return {
          name,
          present: !!binding,
          type: binding?.type ?? null,
          textField: typeof binding?.text,
          valueField: typeof binding?.value,
          isTrue: value === "true",
          isFalse: value === "false",
        };
      }),
      resources: ["ASSETS", "DB", "MATERIAL_ORIGINALS", "MATERIAL_CLEAN"].map(
        (name) => ({
          name,
          present: bindings.some((item) => item.name === name),
        }),
      ),
    }),
  );
  const assets = version.resources?.script_runtime?.assets;
  console.log(
    JSON.stringify({
      label: "asset_structure",
      present: !!assets,
      keys: assets ? Object.keys(assets).sort() : [],
    }),
  );
} catch {
  console.error("Read-only configuration metadata observation failed");
  process.exitCode = 1;
}
