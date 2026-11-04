// Read-only validation of a supplied Worker version response. This does not
// contact Cloudflare, inspect secrets, provision resources, or prove that a
// container application is present or healthy.
const expected = Object.freeze([
  { binding: "LARGE_PDF_CONTAINER", className: "LargePdfContainer" },
  { binding: "LARGE_OFFICE_CONTAINER", className: "LargeOfficeContainer" },
  { binding: "LARGE_IMAGE_CONTAINER", className: "LargeImageContainer" },
]);
const flags = Object.freeze([
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
]);

export function inspectLargeUploadResourceBindings(version) {
  const bindings = version?.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.some((item) => !item || typeof item.name !== "string") ||
      new Set(bindings.map((item) => item.name)).size !== bindings.length)
    throw new Error("Unrecognized or ambiguous Worker version bindings");
  const checks = expected.map(({ binding, className }) => {
    const item = bindings.find((entry) => entry.name === binding);
    return { binding, present: Boolean(item), matches: Boolean(item && item.type === "durable_object_namespace" &&
      item.class_name === className && (item.script_name === undefined || item.script_name === "unncstudy-workbench") &&
      typeof item.namespace_id === "string" && item.namespace_id.length > 0) };
  });
  const switches = flags.map((name) => {
    const item = bindings.find((entry) => entry.name === name);
    return { name, enabled: Boolean(item && item.type === "plain_text" && item.text === "true"),
      disabled: !item || (item.type === "plain_text" && item.text === "false") };
  });
  const namespaces = expected.map(({ binding }) => bindings.find((item) => item.name === binding)?.namespace_id);
  const bindingsReady = checks.every((item) => item.matches) && new Set(namespaces).size === expected.length;
  return Object.freeze({
    bindings: checks,
    flags: switches,
    bindingsReady,
    switchesDisabled: switches.every((item) => item.disabled),
    workerMetadataReady: bindingsReady && switches.every((item) => item.enabled),
    // Callers must separately verify the container applications, images,
    // migration state and end-to-end behavior before directing traffic.
    provesContainerHealth: false,
  });
}
