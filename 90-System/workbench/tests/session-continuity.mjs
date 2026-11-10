import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { confirmedAccountStillOwnsSession } from "../lib/session-continuity.ts";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-session-continuity-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  stdin: {
    contents:
      'export { isPrivateMaterialAccessFailure } from "./lib/learning/access-failure.ts"; export { LearningClientError, LearningIdentityMismatchError } from "./lib/learning/client.ts";',
    resolveDir: app,
    sourcefile: "session-continuity-access.ts",
  },
  outfile: path.join(temp, "access.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  isPrivateMaterialAccessFailure,
  LearningClientError,
  LearningIdentityMismatchError,
} = await import(pathToFileURL(path.join(temp, "access.mjs")));

const account = { id: "11111111-1111-4111-8111-111111111111", role: "user" };

test("silent revalidation keeps the same account when only CSRF or username rotated", () => {
  assert.equal(
    confirmedAccountStillOwnsSession(
      { account, csrfToken: "old" },
      { account, csrfToken: "new" },
    ),
    true,
  );
  assert.equal(
    confirmedAccountStillOwnsSession(
      { account },
      { account: { ...account, username: "alice" } },
    ),
    true,
  );
  assert.equal(
    confirmedAccountStillOwnsSession(
      { account },
      { account: { ...account, role: "admin" } },
    ),
    false,
  );
  assert.equal(
    confirmedAccountStillOwnsSession(
      { account },
      {
        account: {
          id: "22222222-2222-4222-8222-222222222222",
          role: "user",
        },
      },
    ),
    false,
  );
});

test("source-unavailable 403 is not treated as a login or permission hide", () => {
  assert.equal(
    isPrivateMaterialAccessFailure(
      new LearningClientError("SOURCE_UNAVAILABLE", 403, false),
    ),
    false,
  );
  assert.equal(
    isPrivateMaterialAccessFailure(
      new LearningClientError("FORBIDDEN", 403, false),
    ),
    true,
  );
  assert.equal(
    isPrivateMaterialAccessFailure(
      new LearningClientError("AUTH_REQUIRED", 401, false),
    ),
    true,
  );
  assert.equal(
    isPrivateMaterialAccessFailure(new LearningIdentityMismatchError()),
    true,
  );
});
