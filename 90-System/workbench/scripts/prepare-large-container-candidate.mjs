// Offline build inputs for independent review. This does not provision or
// deploy anything and deliberately is not a complete production config.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  readBuildCommit,
  assertCleanBuildCheckout,
} from "../build/version-plugin.mjs";
import { prepareLargeOfficeContext } from "./prepare-large-office-context.mjs";
import { prepareLargeImageContext } from "./prepare-large-image-context.mjs";
import { patchConfig } from "./patch-production-config.mjs";

const app = path.resolve(import.meta.dirname, "..");
const flags = [
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
];
const fileHash = (file) =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export async function prepareLargeContainerCandidate({
  sourceSha,
  verifySource,
} = {}) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? ""))
    throw Error("Exact source SHA required");
  const verify =
    verifySource ??
    (() => {
      assertCleanBuildCheckout(app);
      return readBuildCommit({ required: true, cwd: app });
    });
  if ((await verify()) !== sourceSha)
    throw Error("Container source does not match checkout");
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-large-proposal-"),
  );
  let office, image;
  const dispose = () => {
    for (const directory of [office?.directory, image?.directory, scratch])
      if (directory) fs.rmSync(directory, { recursive: true, force: true });
  };
  try {
    office = await prepareLargeOfficeContext();
    image = await prepareLargeImageContext();
    const configPath = path.join(scratch, "wrangler.json"),
      settingsPath = path.join(scratch, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        vars: {},
        durable_objects: { bindings: [] },
        migrations: [],
      }),
      { flag: "wx", mode: 0o600 },
    );
    // No account inventory or production identifiers are copied into the proposal.
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        domain: "candidate.invalid",
        database_id: "candidate-only",
      }),
      { flag: "wx", mode: 0o600 },
    );
    patchConfig({
      prepareLargePdfContainer: true,
      largeOfficeContext: office,
      largeImageContext: image,
      configPath,
      settingsPath,
    });
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (
      flags.some((name) => Object.hasOwn(config.vars, name)) ||
      config.containers.length !== 3 ||
      config.durable_objects.bindings.length !== 3 ||
      config.migrations.length !== 3
    )
      throw Error("Unexpected large container proposal");
    const pdf = path.join(app, "services/large-pdf");
    const containers = config.containers.map((item) =>
      item.class_name === "LargePdfContainer"
        ? {
            ...item,
            image: path.join(pdf, "Dockerfile"),
            image_build_context: pdf,
          }
        : item,
    );
    const proposal = Object.freeze({
      sourceSha,
      deployable: false,
      featureEnabled: false,
      // These are deltas only. Existing Worker bindings and resources must be
      // retained by the integration workflow and independently read back.
      bindings: config.durable_objects.bindings,
      migrations: config.migrations,
      containers,
      inputHashes: {
        pdfDockerfile: fileHash(path.join(pdf, "Dockerfile")),
        pdfServer: fileHash(path.join(pdf, "server.mjs")),
        officeParser: office.parserSha256,
        imageTree: image.treeSha256,
      },
    });
    return { proposal, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
