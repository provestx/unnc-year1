// Fixed read-only inspection for the three explicitly authorized accounts.
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
requireDispatch();
if (
  !/^[a-f0-9]{40}$/.test(process.env.EXPECTED_RELEASE_SHA ?? "") ||
  process.env.GITHUB_SHA !== process.env.EXPECTED_RELEASE_SHA
)
  throw Error("Exact source required");
const db = await personalDatabase();
const accounts = await db
  .prepare(
    `SELECT u.username,u.student_email AS registered_email,v.email AS verified_email,COALESCE(l.state,'active') AS account_state
 FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id
 WHERE u.username IN ('provest','provestx','saliii') COLLATE NOCASE ORDER BY u.username COLLATE NOCASE`,
  )
  .all();
const owners = await db
  .prepare(
    `SELECT u.username,v.email FROM verified_account_emails v JOIN auth_users u ON u.id=v.user_id
 WHERE v.email IN ('hmyzx13@nottingham.edu.cn','provestx@gmail.com') COLLATE NOCASE ORDER BY v.email,u.username`,
  )
  .all();
if (
  !accounts.success ||
  !owners.success ||
  !Array.isArray(accounts.results) ||
  !Array.isArray(owners.results)
)
  throw Error("Read unavailable");
console.log(
  JSON.stringify({
    accounts: accounts.results,
    targetEmailOwners: owners.results,
  }),
);
