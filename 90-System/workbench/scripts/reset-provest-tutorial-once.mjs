// One authorized reset of the existing provest tutorial completion marker.
import { execFileSync } from "node:child_process";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";

requireDispatch();
const env = process.env;
const sha = env.EXPECTED_RELEASE_SHA;
const runId = env.GITHUB_RUN_ID;
const leaseOwner = env.UNNC_LEASE_OWNER;
if (
  env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
  !/^[a-f0-9]{40}$/.test(sha ?? "") ||
  sha !== env.GITHUB_SHA ||
  execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !==
    sha ||
  env.GITHUB_RUN_ATTEMPT !== "1" ||
  !/^\d+$/.test(runId ?? "") ||
  !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
  !env.GH_TOKEN
)
  throw Error("Invalid fixed reset workflow identity");
// Refuse any second dispatch or retry, even if an earlier outcome was uncertain.
const url = `https://api.github.com/repos/provestx/unnc-year1/actions/workflows/reset-provest-tutorial-once.yml/runs?event=workflow_dispatch&per_page=100`;
const response = await fetch(url, {
  headers: {
    Authorization: `Bearer ${env.GH_TOKEN}`,
    Accept: "application/vnd.github+json",
  },
  redirect: "error",
  signal: AbortSignal.timeout(30000),
});
if (!response.ok) throw Error("Cannot verify one-time dispatch");
const runs = await response.json();
if (
  !Array.isArray(runs.workflow_runs) ||
  runs.total_count !== 1 ||
  String(runs.workflow_runs[0]?.id) !== runId
)
  throw Error("A prior or concurrent reset dispatch exists; do not retry");
const db = await personalDatabase(undefined, { diagnostics: true });
const read = async (sql, params = []) => {
  const result = await db
    .prepare(sql)
    .bind(...params)
    .all();
  if (!result.success || !Array.isArray(result.results))
    throw Error("Read failed");
  return result.results;
};
const users = await read(
  `SELECT u.id FROM auth_users u JOIN platform_owner p ON p.singleton=1 AND p.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id WHERE u.username='provest' COLLATE NOCASE AND COALESCE(l.state,'active')='active'`,
);
const matches = await read(
  "SELECT COUNT(*) AS n FROM auth_users WHERE username='provest' COLLATE NOCASE",
);
if (
  users.length !== 1 ||
  matches[0]?.n !== 1 ||
  !/^[a-f0-9-]{36}$/i.test(users[0].id)
)
  throw Error("provest is not a unique active owner");
const id = users[0].id;
const before = await read(
  "SELECT session_id,completed_at FROM private_learning_tutorial_completion WHERE owner_id=?",
  [id],
);
if (
  before.length !== 1 ||
  typeof before[0].session_id !== "string" ||
  typeof before[0].completed_at !== "string"
)
  throw Error("Expected one existing tutorial completion marker");
console.log(
  JSON.stringify({
    account: "provest",
    tutorialCompleteBefore: true,
    completedAt: before[0].completed_at,
    scope: "tutorial completion marker only",
  }),
);
const guard = (sql, params = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('tutorial-reset-guard-failed') END`,
    )
    .bind(...params);
const fence = () =>
  guard(
    "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
    [leaseOwner],
  );
const { session_id: session, completed_at: completed } = before[0];
const batch = [
  fence(),
  guard(
    "(SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE)=1 AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner p ON p.singleton=1 AND p.user_id=u.id WHERE u.id=? AND u.username='provest' COLLATE NOCASE)",
    [id],
  ),
  guard(
    "EXISTS(SELECT 1 FROM private_learning_tutorial_completion WHERE owner_id=? AND session_id=? AND completed_at=?)",
    [id, session, completed],
  ),
  db
    .prepare(
      "DELETE FROM private_learning_tutorial_completion WHERE owner_id=? AND session_id=? AND completed_at=?",
    )
    .bind(id, session, completed),
  guard(
    "NOT EXISTS(SELECT 1 FROM private_learning_tutorial_completion WHERE owner_id=?)",
    [id],
  ),
  fence(),
];
try {
  await db.batch(batch);
} catch {
  // A failed delivery may have committed. Do not retry the write.
  const after = await read(
    "SELECT COUNT(*) AS n FROM private_learning_tutorial_completion WHERE owner_id=?",
    [id],
  );
  console.log(
    JSON.stringify({
      state: "write-outcome-uncertain",
      tutorialCompleteAfter: after[0]?.n !== 0,
      automaticRetry: false,
    }),
  );
  throw Error(
    "Reset delivery not confirmed; inspect before any further action",
  );
}
const after = await read(
  "SELECT COUNT(*) AS n FROM private_learning_tutorial_completion WHERE owner_id=?",
  [id],
);
if (after[0]?.n !== 0) throw Error("Tutorial completion readback differs");
console.log(
  JSON.stringify({
    state: "reset-confirmed",
    account: "provest",
    tutorialCompleteBefore: true,
    tutorialCompleteAfter: false,
    affectedAccounts: 1,
    learningRecordsModified: false,
  }),
);
