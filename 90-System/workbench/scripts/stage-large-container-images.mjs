// Stage images only. This does not deploy a Worker, create Container apps,
// execute migrations, change bindings, or enable large uploads.
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { prepareLargeContainerCandidate } from "./prepare-large-container-candidate.mjs";
import { accountId, requireDispatch, wrangler } from "./release-backup.mjs";
import { lease } from "../../cloud-backup/lease.mjs";

const classes = [
  "LargePdfContainer",
  "LargeOfficeContainer",
  "LargeImageContainer",
];
const execute = promisify(execFile);
async function dockerDigest(tag, kind) {
  const repository = `registry.cloudflare.com/${accountId}/unnc-${kind}`;
  let output;
  const environment = Object.fromEntries(
    ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  try {
    ({ stdout: output } = await execute(
      "docker",
      [
        "image",
        "inspect",
        "--format",
        "{{json .RepoDigests}}",
        `registry.cloudflare.com/${accountId}/${tag}`,
      ],
      { timeout: 30000, maxBuffer: 65536, env: environment },
    ));
  } catch {
    throw Error("Pushed image digest unavailable");
  }
  let values;
  try {
    values = JSON.parse(output);
  } catch {
    throw Error("Pushed image digest unavailable");
  }
  if (!Array.isArray(values)) throw Error("Pushed image digest unavailable");
  const matches = values.filter(
    (value) =>
      typeof value === "string" && value.startsWith(`${repository}@sha256:`),
  );
  if (
    matches.length !== 1 ||
    !new RegExp(
      `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
    ).test(matches[0])
  )
    throw Error("Pushed image digest ambiguous");
  return matches[0];
}

export async function stageLargeContainerImages({
  env = process.env,
  prepare = prepareLargeContainerCandidate,
  run = wrangler,
  log = console.log,
  assertLease = () => lease("assert", env.UNNC_LEASE_OWNER),
  collectDigests = false,
  readDigest = dockerDigest,
  checkpoint,
} = {}) {
  requireDispatch(env);
  if (
    typeof collectDigests !== "boolean" ||
    (collectDigests &&
      (typeof checkpoint !== "function" || typeof readDigest !== "function"))
  )
    throw Error("Digest staging needs a release checkpoint");
  const sha = env.EXPECTED_RELEASE_SHA;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.GITHUB_SHA !== sha ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1"
  )
    throw Error("Exact main revision and first workflow attempt required");
  const { proposal, dispose } = await prepare({ sourceSha: sha });
  try {
    if (
      proposal.sourceSha !== sha ||
      proposal.deployable !== false ||
      proposal.featureEnabled !== false ||
      !Array.isArray(proposal.containers) ||
      proposal.containers.length !== 3 ||
      new Set(proposal.containers.map((item) => item.class_name)).size !== 3 ||
      classes.some(
        (name) => !proposal.containers.some((item) => item.class_name === name),
      )
    )
      throw Error("Unexpected image staging inputs");
    for (const name of classes) {
      const container = proposal.containers.find(
        (item) => item.class_name === name,
      );
      if (
        typeof container.image_build_context !== "string" ||
        !container.image_build_context.startsWith("/") ||
        container.image !== `${container.image_build_context}/Dockerfile` ||
        container.instance_type !== "basic" ||
        container.max_instances !== 1
      )
        throw Error("Unexpected container build configuration");
    }
    const images = {};
    for (const name of classes) {
      const container = proposal.containers.find(
        (item) => item.class_name === name,
      );
      const kind = name
        .replace("Large", "")
        .replace("Container", "")
        .toLowerCase();
      const tag = `unnc-${kind}:${sha}-${env.GITHUB_RUN_ID}`;
      await assertLease();
      if (collectDigests)
        await checkpoint({
          phase: "image-build-starting",
          imageKind: kind,
          imageTag: tag,
        });
      log(
        JSON.stringify({ event: "image-stage-started", className: name, tag }),
      );
      // No automatic retry: if this command loses its response the registry
      // outcome is uncertain and must be inspected before any further action.
      await run([
        "containers",
        "build",
        container.image_build_context,
        "--tag",
        tag,
        "--push",
        "--env-file",
        "/dev/null",
      ]);
      if (collectDigests) {
        const image = await readDigest(tag, kind);
        if (
          typeof image !== "string" ||
          !new RegExp(
            `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
          ).test(image)
        )
          throw Error("Pushed image digest ambiguous");
        images[kind] = image;
        await checkpoint({
          phase: "image-built",
          imageKind: kind,
          imageTag: tag,
        });
      }
      log(
        JSON.stringify({
          event: "image-stage-command-completed",
          className: name,
          tag,
        }),
      );
    }
    return {
      sourceSha: sha,
      imageCommandsCompleted: true,
      registryReadbackVerified: false,
      workerDeployed: false,
      featureSwitchChanged: false,
      ...(collectDigests ? { images } : {}),
    };
  } finally {
    dispose();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await stageLargeContainerImages()));
  } catch {
    console.error(
      "Image staging failed or has an uncertain result; inspect the registry before retrying. No Worker deployment or migration was attempted.",
    );
    process.exitCode = 1;
  }
}
