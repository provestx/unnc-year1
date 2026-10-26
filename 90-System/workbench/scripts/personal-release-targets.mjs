import { accountId, databaseId, workerName } from "./release-backup.mjs";
export const personalReleaseTargets = Object.freeze({
  accountId,
  workerName,
  databaseId,
  databaseName: "unncstudy-personal",
  restoreDatabaseId: "c8f74c6b-2225-4904-bb61-95cefe8f5e21",
  restoreDatabaseName: "unncstudy-restore-verification-20261013",
  originals: "unncstudy-private-originals",
  clean: "unncstudy-private-clean",
});
