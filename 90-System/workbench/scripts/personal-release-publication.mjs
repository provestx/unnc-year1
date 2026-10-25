// Reuse the formal retained-version upload/selection and read-only smoke. No
// rebuild, owner enrollment, academic write, model call or automatic rollback.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyTestedBuild } from "./release-tested-build.mjs";
import {
  readActiveVersion,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";
import { releaseConfig } from "./release-backup.mjs";
import { publicVersion } from "./release-1-1.mjs";
import { readOnlyReleaseSmoke } from "./release-smoke.mjs";
const stop = () => {
  throw Error(
    "Personal artifact publication unconfirmed; retain closed maintenance",
  );
};
export function createRetainedPersonalPublication({
  assertFrozen,
  assertSource,
  root = process.cwd(),
  evidence = "outputs/release-build/regression/build.json",
  readActive = readActiveVersion,
  upload = uploadRetained,
  select = selectVersion,
  readPublic = publicVersion,
  readOnlySmoke = readOnlyReleaseSmoke,
} = {}) {
  if (typeof assertFrozen !== "function" || typeof assertSource !== "function")
    stop();
  const checkFrozen = assertFrozen,
    checkSource = assertSource;
  root = path.resolve(root);
  const evidenceFile = path.resolve(root, evidence);
  if (!evidenceFile.startsWith(root + path.sep)) stop();
  const verifyFiles = (binding, directory) =>
    verifyTestedBuild({
      sha: binding.sourceRevision,
      tree: binding.sourceTree,
      root: directory,
      evidence: evidenceFile,
    });
  return Object.freeze({
    async deploy({ binding, freeze, receipt }) {
      if (
        receipt?.migrationId !== "0013" ||
        receipt.closedRevision !== freeze?.closedEpoch?.revision
      )
        stop();
      await checkFrozen(freeze);
      await checkSource(binding);
      verifyFiles(binding, root);
      // The formal retained serializer modifies its input. Upload an exact private
      // copy so the immutable tested tree stays verifiable before traffic changes.
      const temporary = fs.mkdtempSync(
        path.join(os.tmpdir(), "personal-publish-"),
      );
      let candidate;
      try {
        fs.cpSync(path.join(root, "dist"), path.join(temporary, "dist"), {
          recursive: true,
        });
        fs.copyFileSync(
          path.join(root, "package-lock.json"),
          path.join(temporary, "package-lock.json"),
        );
        verifyFiles(binding, temporary);
        const configPath = path.join(temporary, "dist/server/wrangler.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
        const server = path.dirname(configPath);
        if (
          typeof config.main !== "string" ||
          path.isAbsolute(config.main) ||
          !path.resolve(server, config.main).startsWith(server + path.sep) ||
          typeof config.assets?.directory !== "string" ||
          path.isAbsolute(config.assets.directory) ||
          path.resolve(server, config.assets.directory) !==
            path.join(temporary, "dist/client")
        )
          stop();
        const active = await readActive();
        candidate = await upload({
          active,
          sha: binding.sourceRevision,
          configPath,
        });
        await checkFrozen(freeze);
        await checkSource(binding);
        verifyFiles(binding, root);
        try {
          await select(
            candidate,
            releaseConfig(path.join(temporary, "selection")),
          );
        } catch {
          if ((await readActive()).id !== candidate) stop();
        }
        if ((await readActive()).id !== candidate) stop();
      } finally {
        fs.rmSync(temporary, { recursive: true, force: true });
      }
      return {
        sourceRevision: binding.sourceRevision,
        artifactSha256: binding.artifactSha256,
        versionId: candidate,
      };
    },
    async verifyPublished({ binding, freeze, deployment }) {
      await checkFrozen(freeze);
      if (
        !deployment?.versionId ||
        (await readActive()).id !== deployment.versionId
      )
        stop();
      const visible = await readPublic({
        expectedCommit: binding.sourceRevision,
        attempts: 12,
      });
      if (visible.commit !== binding.sourceRevision) stop();
      await readOnlySmoke({
        expectedCommit: binding.sourceRevision,
        maintenance: true,
      });
      return {
        sourceRevision: binding.sourceRevision,
        artifactSha256: binding.artifactSha256,
        readOnly: true,
      };
    },
  });
}
