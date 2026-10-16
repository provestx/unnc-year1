// Configuration checks disclose names, types and booleans only, never values.
export const releaseVariables = Object.freeze({
  ACCOUNTS_ENABLED: "true",
  STAGE2_ACCESS_ENABLED: "true",
  STAGE2_MAINTENANCE_ENABLED: "false",
});
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
export const bindingStructure = (version) =>
  version.resources.bindings
    .map(({ name, type }) => ({ name, type }))
    .sort((a, b) => a.name.localeCompare(b.name));
export const requiredFlags = (version) =>
  Object.fromEntries(
    Object.entries(releaseVariables).map(([name, expected]) => {
      const row = version.resources.bindings.find((item) => item.name === name);
      return [
        name,
        {
          present: Boolean(row),
          plainText: row?.type === "plain_text",
          satisfiesDesired: row?.text === expected,
        },
      ];
    }),
  );
export const bindingDeclarations = (structure) => [
  ...structure
    .filter(({ name }) => !Object.hasOwn(releaseVariables, name))
    .map(({ name }) => ({ name, type: "inherit" })),
  ...Object.entries(releaseVariables).map(([name, text]) => ({
    name,
    type: "plain_text",
    text,
  })),
];
function resourceValues(version) {
  const fields = {
    d1: ["database_id", "id"],
    r2_bucket: ["bucket_name"],
    durable_object_namespace: ["namespace_id", "class_name"],
  };
  return version.resources.bindings
    .filter(({ type }) => fields[type])
    .map((binding) => {
      const keys = fields[binding.type];
      if (keys.some((key) => typeof binding[key] !== "string" || !binding[key]))
        throw new Error("Production resource coordinate shape is unconfirmed");
      return {
        name: binding.name,
        type: binding.type,
        values: keys.map((key) => binding[key]),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
export function candidateConfiguration(before, candidate) {
  const inherited = (version) =>
    bindingStructure(version).filter(
      ({ name }) => !Object.hasOwn(releaseVariables, name),
    );
  const assets = (version) => version.resources.script_runtime.assets;
  const retained = (version) =>
    Object.fromEntries(
      Object.entries(assets(version)).filter(
        ([key]) => !["raw_run_worker_first", "run_worker_first"].includes(key),
      ),
    );
  const unique = (version) =>
    new Set(version.resources.bindings.map(({ name }) => name)).size ===
    version.resources.bindings.length;
  const flags = requiredFlags(candidate);
  const result = {
    bindingNamesAndTypesPreserved:
      unique(before) &&
      unique(candidate) &&
      canonical(inherited(before)) === canonical(inherited(candidate)),
    intentionalAdded: bindingStructure(candidate).filter(
      ({ name }) =>
        Object.hasOwn(releaseVariables, name) &&
        !before.resources.bindings.some((row) => row.name === name),
    ),
    intentionalOverridden: bindingStructure(candidate).filter(
      ({ name }) =>
        Object.hasOwn(releaseVariables, name) &&
        before.resources.bindings.some((row) => row.name === name),
    ),
    retainedAssetSettingsPreserved:
      canonical(retained(before)) === canonical(retained(candidate)),
    workerFirst:
      assets(candidate).raw_run_worker_first === true ||
      assets(candidate).run_worker_first === true,
    requiredFlagsSatisfied: Object.values(flags).every(
      (item) => item.present && item.plainText && item.satisfiesDesired,
    ),
    bindingResourceValuesPreserved:
      canonical(resourceValues(before)) ===
      canonical(resourceValues(candidate)),
  };
  return {
    ...result,
    valid: [
      result.bindingNamesAndTypesPreserved,
      result.retainedAssetSettingsPreserved,
      result.workerFirst,
      result.requiredFlagsSatisfied,
      result.bindingResourceValuesPreserved,
    ].every(Boolean),
  };
}
