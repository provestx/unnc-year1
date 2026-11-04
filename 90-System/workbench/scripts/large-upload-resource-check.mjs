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
  if (
    !Array.isArray(bindings) ||
    bindings.some((item) => !item || typeof item.name !== "string") ||
    new Set(bindings.map((item) => item.name)).size !== bindings.length
  )
    throw new Error("Unrecognized or ambiguous Worker version bindings");
  const checks = expected.map(({ binding, className }) => {
    const item = bindings.find((entry) => entry.name === binding);
    return {
      binding,
      present: Boolean(item),
      matches: Boolean(
        item &&
        item.type === "durable_object_namespace" &&
        item.class_name === className &&
        (item.script_name === undefined ||
          item.script_name === "unncstudy-workbench") &&
        typeof item.namespace_id === "string" &&
        item.namespace_id.length > 0,
      ),
    };
  });
  const switches = flags.map((name) => {
    const item = bindings.find((entry) => entry.name === name);
    return {
      name,
      enabled: Boolean(
        item && item.type === "plain_text" && item.text === "true",
      ),
      disabled: !item || (item.type === "plain_text" && item.text === "false"),
    };
  });
  const namespaces = expected.map(
    ({ binding }) =>
      bindings.find((item) => item.name === binding)?.namespace_id,
  );
  const bindingsReady =
    checks.every((item) => item.matches) &&
    new Set(namespaces).size === expected.length;
  return Object.freeze({
    bindings: checks,
    flags: switches,
    bindingsReady,
    switchesDisabled: switches.every((item) => item.disabled),
    workerMetadataReady:
      bindingsReady && switches.every((item) => item.enabled),
    // Callers must separately verify the container applications, images,
    // migration state and end-to-end behavior before directing traffic.
    provesContainerHealth: false,
  });
}

// Compare a before/after Worker version without copying binding values into
// the result. Secret contents are not observable here; strict inheritance and
// the provider's readback are still required during a coordinated release.
export function compareLargeUploadBindingTransition(before, after) {
  const oldBindings = before?.resources?.bindings,
    newBindings = after?.resources?.bindings;
  if (!Array.isArray(oldBindings) || !Array.isArray(newBindings))
    throw Error("Worker bindings unavailable");
  for (const rows of [oldBindings, newBindings])
    if (
      rows.some(
        (row) =>
          !row || typeof row.name !== "string" || typeof row.type !== "string",
      ) ||
      new Set(rows.map((row) => row.name)).size !== rows.length
    )
      throw Error("Ambiguous Worker bindings");
  const oldNames = new Set(oldBindings.map((row) => row.name));
  const allowed = new Set([...expected.map((row) => row.binding), ...flags]);
  const noUnexpectedAdditions = newBindings.every(
    (row) => oldNames.has(row.name) || allowed.has(row.name),
  );
  const existingNamesAndTypesRetained = oldBindings.every((row) => {
    const next = newBindings.find((candidate) => candidate.name === row.name);
    return next?.type === row.type;
  });
  const coordinates = {
    d1: ["database_id", "id"],
    r2_bucket: ["bucket_name"],
    durable_object_namespace: ["namespace_id", "class_name"],
  };
  const knownResourceCoordinatesRetained = oldBindings.every((row) => {
    const fields = coordinates[row.type];
    if (!fields) return true;
    const next = newBindings.find((candidate) => candidate.name === row.name);
    return fields.every(
      (field) =>
        typeof row[field] === "string" &&
        row[field].length > 0 &&
        next?.[field] === row[field],
    );
  });
  const newResources = inspectLargeUploadResourceBindings(after);
  return Object.freeze({
    noUnexpectedAdditions,
    existingNamesAndTypesRetained,
    knownResourceCoordinatesRetained,
    bindingsReady: newResources.bindingsReady,
    switchesDisabled: newResources.switchesDisabled,
    secretValuesVerified: false,
    containerHealthVerified: false,
  });
}
