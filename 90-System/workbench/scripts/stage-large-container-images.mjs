// Stage images only. This does not deploy a Worker, create Container apps,
// execute migrations, change bindings, or enable large uploads.
import { pathToFileURL } from "node:url";
import { prepareLargeContainerCandidate } from "./prepare-large-container-candidate.mjs";
import { requireDispatch, wrangler } from "./release-backup.mjs";
import { lease } from "../../cloud-backup/lease.mjs";

const classes = [
  "LargePdfContainer",
  "LargeOfficeContainer",
  "LargeImageContainer",
];

export async function stageLargeContainerImages({
  env = process.env,
  prepare = prepareLargeContainerCandidate,
  run = wrangler,
  log = console.log,
  assertLease = () => lease("assert", env.UNNC_LEASE_OWNER),
} = {}) {
  requireDispatch(env);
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
    for (const name of classes) {
      const container = proposal.containers.find(
        (item) => item.class_name === name,
      );
      const tag = `unnc-${name.replace("Large", "").replace("Container", "").toLowerCase()}:${sha}-${env.GITHUB_RUN_ID}`;
      await assertLease();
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
