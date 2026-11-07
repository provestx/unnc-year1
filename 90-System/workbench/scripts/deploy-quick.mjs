import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBuildCommit } from "../build/version-plugin.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import {
  assertNoUnfinishedLargeRelease,
  recordUnverifiedCodeRelease,
} from "./large-release-interlock.mjs";
import {
  productionOrigin,
  releaseConfig,
  wrangler,
} from "./release-backup.mjs";
import {
  readActiveVersion,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";

// Keep the existing bindings and private assets while publishing the new build.
export async function deployQuick({
  sha = readBuildCommit({ required: true }),
  lock = lease,
  active = readActiveVersion,
  upload = uploadRetained,
  select = selectVersion,
  migrate = wrangler,
  request = fetch,
  assertReleaseReady = assertNoUnfinishedLargeRelease,
  recordUnverifiedRelease = recordUnverifiedCodeRelease,
  prepareRangeBrowser = false,
  allowLiveUnverified = false,
} = {}) {
  if (typeof allowLiveUnverified !== "boolean")
    throw new Error("Unverified release option invalid");
  if (typeof prepareRangeBrowser !== "boolean")
    throw new Error("Range browser preparation unavailable");
  const owner = `quick:${randomUUID()}`;
  const acquired = await lock("acquire", owner);
  if (!acquired.held)
    throw new Error("Another production operation holds the study lease");
  let directory;
  try {
    let pending = await assertReleaseReady({ allowLiveUnverified });
    await lock("assert", owner);
    if (pending?.unverifiedVersionId) {
      const current = await active();
      if (pending.selection) {
        if (current?.id !== pending.selection.versionId)
          throw new Error(
            "Prior selection outcome unconfirmed; inspect without retry",
          );
        const checkpointPayload = await recordUnverifiedRelease({
          checkpointPayload: pending.checkpointPayload,
          owner,
          ...pending.selection,
          status: "selected",
        });
        if (pending.selection.sourceSha === sha) {
          const response = await request(productionOrigin + "/", {
            redirect: "manual",
            signal: AbortSignal.timeout(30000),
          });
          if (response.status !== 200)
            throw new Error(`Homepage returned HTTP ${response.status}`);
          return { version: current.id, homepageStatus: response.status };
        }
        pending = { unverifiedVersionId: current.id, checkpointPayload };
      } else if (current?.id !== pending.unverifiedVersionId) {
        throw new Error("Unverified activation version no longer active");
      }
      console.log("Prior large-file acceptance remains unverified");
    }
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-quick-deploy-"));
    const config = releaseConfig(directory, {
      migrationsDir: fileURLToPath(
        new URL("../drizzle/migrations", import.meta.url),
      ),
    });
    await migrate([
      "d1",
      "migrations",
      "apply",
      "DB",
      "--remote",
      "--config",
      config,
    ]);
    await lock("assert", owner);
    const current = await active();
    if (
      pending?.unverifiedVersionId &&
      current?.id !== pending.unverifiedVersionId
    )
      throw new Error("Unverified activation version changed during migration");
    const id = await upload({
      active: current,
      sha,
      ...(prepareRangeBrowser ? { prepareRangeBrowser: true } : {}),
    });
    await lock("assert", owner);
    let selection;
    if (pending?.unverifiedVersionId) {
      selection = {
        versionId: id,
        previousVersionId: current.id,
        sourceSha: sha,
      };
      pending.checkpointPayload = await recordUnverifiedRelease({
        checkpointPayload: pending.checkpointPayload,
        owner,
        ...selection,
        status: "selecting",
      });
    }
    await select(id, config);
    const response = await request(productionOrigin + "/", {
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    if (response.status !== 200)
      throw new Error(`Homepage returned HTTP ${response.status}`);
    if (pending?.unverifiedVersionId) {
      await lock("assert", owner);
      if ((await active())?.id !== id)
        throw new Error("Selected code version unconfirmed");
      await recordUnverifiedRelease({
        checkpointPayload: pending.checkpointPayload,
        owner,
        ...selection,
        status: "selected",
      });
    }
    return { version: id, homepageStatus: response.status };
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    await lock("release", owner);
  }
}

export function allowLiveUnverifiedFromEnv(env = process.env) {
  const value = env.UNNC_ALLOW_LIVE_UNVERIFIED;
  if (value === undefined || value === "false" || value === "") return false;
  if (value === "true") return true;
  throw new Error("Invalid unverified release option");
}

export function rangeBrowserPreparationFromEnv(env = process.env) {
  const value = env.UNNC_PREPARE_RANGE_BROWSER;
  if (value === undefined || value === "false" || value === "") return false;
  if (value === "true") return true;
  throw new Error("Invalid range browser preparation setting");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (!process.env.CLOUDFLARE_API_TOKEN)
    throw new Error("CLOUDFLARE_API_TOKEN is required");
  const prepareRangeBrowser = rangeBrowserPreparationFromEnv();
  const build = spawnSync(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "build"],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        CLOUDFLARE_DEPLOY: "1",
        CLOUDFLARE_CF_FETCH_ENABLED: "false",
      },
    },
  );
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
  console.log(
    JSON.stringify(
      await deployQuick({
        prepareRangeBrowser,
        allowLiveUnverified: allowLiveUnverifiedFromEnv(),
      }),
    ),
  );
}
