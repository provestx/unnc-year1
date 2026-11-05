// The optional closed candidate adds the browser and Worker version metadata
// bindings plus an explicit false range switch. It does not enable uploads or authorize a deployment.
import {
  bindingDeclarations,
  candidateConfiguration,
} from "./release-candidate-config.mjs";

const browserName = "RANGE_BROWSER";
const flagName = "LARGE_RANGE_UPLOADS_ENABLED";
const versionName = "WORKER_VERSION_METADATA";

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
  return { browser, flag, version };
}

export function closedRangeBindingDeclarations(bindings, options = {}) {
  const { browser, flag, version } = inspect(bindings);
  const declarations = bindingDeclarations(bindings, options);
  if (!browser) declarations.push({ name: browserName, type: "browser" });
  if (!version)
    declarations.push({ name: versionName, type: "version_metadata" });
  if (!flag)
    declarations.push({ name: flagName, type: "plain_text", text: "false" });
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
    if (!next.browser || !next.flag || !next.version) return false;
    const added = new Set([
      ...(old.browser ? [] : [browserName]),
      ...(old.flag ? [] : [flagName]),
      ...(old.version ? [] : [versionName]),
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
