// The optional closed candidate adds the browser and Worker version metadata
// bindings plus an explicit false range switch. It does not enable uploads or authorize a deployment.
import {
  bindingDeclarations,
  candidateConfiguration,
} from "./release-candidate-config.mjs";

const browserName = "RANGE_BROWSER";
const flagName = "LARGE_RANGE_UPLOADS_ENABLED";
const versionName = "WORKER_VERSION_METADATA";
export const closedUploadFlags = Object.freeze([
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
  flagName,
]);

function inspect(bindings) {
  if (
    !Array.isArray(bindings) ||
    new Set(bindings.map((row) => row?.name)).size !== bindings.length
  )
    throw new Error("Range browser binding inventory unavailable");
  const browser = bindings.find((row) => row.name === browserName);
  const flag = bindings.find((row) => row.name === flagName);
  const version = bindings.find((row) => row.name === versionName);
  if (browser && browser.type !== "browser")
    throw new Error("Range browser binding conflicts");
  if (version && version.type !== "version_metadata")
    throw new Error("Worker version metadata binding conflicts");
  if (flag && (flag.type !== "plain_text" || flag.text !== "false"))
    throw new Error("Range upload switch must already be closed");
  if (
    closedUploadFlags.some((name) => {
      const row = bindings.find((binding) => binding.name === name);
      return row && (row.type !== "plain_text" || row.text !== "false");
    })
  )
    throw new Error("Upload switches must already be closed");
  return { browser, flag, version };
}

export function closedRangeBindingDeclarations(bindings, options = {}) {
  const { browser, version } = inspect(bindings);
  const declarations = bindingDeclarations(bindings, options).filter(
    (row) => !closedUploadFlags.includes(row.name),
  );
  if (!browser) declarations.push({ name: browserName, type: "browser" });
  if (!version)
    declarations.push({ name: versionName, type: "version_metadata" });
  declarations.push(
    ...closedUploadFlags.map((name) => ({
      name,
      type: "plain_text",
      text: "false",
    })),
  );
  return declarations;
}

export function closedRangeCandidateConfiguration(
  before,
  candidate,
  options = {},
) {
  try {
    if (
      !/^[a-f0-9]{40}$/.test(options.sourceSha ?? "") ||
      candidate?.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${options.sourceSha}`
    )
      return false;
    const oldBindings = before.resources.bindings;
    const newBindings = candidate.resources.bindings;
    const old = inspect(oldBindings),
      next = inspect(newBindings);
    if (
      !next.browser ||
      !next.flag ||
      !next.version ||
      !closedUploadFlags.every((name) =>
        newBindings.some(
          (row) =>
            row.name === name &&
            row.type === "plain_text" &&
            row.text === "false",
        ),
      )
    )
      return false;
    const added = new Set([
      ...(old.browser ? [] : [browserName]),
      ...(old.flag ? [] : [flagName]),
      ...(old.version ? [] : [versionName]),
      ...closedUploadFlags.filter(
        (name) => !oldBindings.some((row) => row.name === name),
      ),
    ]);
    const normalized = {
      ...candidate,
      resources: {
        ...candidate.resources,
        bindings: newBindings.filter((row) => !added.has(row.name)),
      },
    };
    return candidateConfiguration(before, normalized, options).valid;
  } catch {
    return false;
  }
}
