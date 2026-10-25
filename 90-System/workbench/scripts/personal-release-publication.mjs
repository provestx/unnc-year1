// Reuse the formal retained-version upload/selection and read-only smoke. No
// rebuild, owner enrollment, academic write, model call or automatic rollback.
import {
  readActiveVersion,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";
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
  configPath,
  selectionConfig,
  readActive = readActiveVersion,
  upload = uploadRetained,
  select = selectVersion,
  readPublic = publicVersion,
  readOnlySmoke = readOnlyReleaseSmoke,
} = {}) {
  if (
    typeof assertFrozen !== "function" ||
    typeof assertSource !== "function" ||
    typeof configPath !== "string" ||
    !configPath ||
    typeof selectionConfig !== "string" ||
    !selectionConfig
  )
    stop();
  const checkFrozen = assertFrozen,
    checkSource = assertSource;
  return Object.freeze({
    async deploy({ binding, freeze, receipt }) {
      if (
        receipt?.migrationId !== "0013" ||
        receipt.closedRevision !== freeze?.closedEpoch?.revision
      )
        stop();
      await checkFrozen(freeze);
      await checkSource(binding);
      const active = await readActive();
      const candidate = await upload({
        active,
        sha: binding.sourceRevision,
        configPath,
      });
      await checkFrozen(freeze);
      await checkSource(binding);
      try {
        await select(candidate, selectionConfig);
      } catch {
        if ((await readActive()).id !== candidate) stop();
      }
      if ((await readActive()).id !== candidate) stop();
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
