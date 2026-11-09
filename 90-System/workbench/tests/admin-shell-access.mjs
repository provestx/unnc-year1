import assert from "node:assert/strict";
import test from "node:test";
import { canOpenAdminShell } from "../lib/admin-shell-access.ts";

const account = "11111111-1111-4111-8111-111111111111";
const own = [
  "own:tasks:write",
  "own:uploads:write",
  "own:intake:confirm",
  "own:learning:read",
  "own:learning:write",
  "own:learning:grade",
];

test("ordinary accounts do not open the admin shell", () => {
  assert.equal(canOpenAdminShell(null), false);
  assert.equal(
    canOpenAdminShell({
      kind: "account",
      accountId: account,
      dataOwner: account,
      username: "alice_demo",
      role: "user",
      capabilities: own,
      grantRevision: "g:ungranted.o:-",
    }),
    false,
  );
});

test("owner and existing staff capabilities keep the admin shell", () => {
  assert.equal(
    canOpenAdminShell({
      kind: "account",
      accountId: account,
      dataOwner: account,
      username: "provest",
      role: "platform_owner",
      capabilities: [
        ...own,
        "business:manage",
        "business:body:read",
        "platform:admins:assign",
      ],
      grantRevision: "g:ungranted.o:rev",
    }),
    true,
  );
  assert.equal(
    canOpenAdminShell({
      kind: "account",
      accountId: account,
      dataOwner: account,
      username: "staff",
      role: "administrator",
      capabilities: [...own, "business:body:read"],
      grantRevision: "g:rev.o:-",
    }),
    true,
  );
});
