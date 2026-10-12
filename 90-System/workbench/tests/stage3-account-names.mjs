// Synthetic server policies only; no account, credential or network I/O.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-account-names-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/access/account-names.ts"; export {createIdentityNamePolicy} from "./lib/access/identity-names.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "names.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "names.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const FORMER = "11111111-1111-4111-8111-111111111111";
const DESTINY = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const policy = () =>
  a.createIdentityNamePolicy({
    formerProvestAccountId: FORMER,
    destinyAccountId: DESTINY,
  });
const row = (accountId, usernameNormalized, usernameDisplay = null) => ({
  accountId,
  usernameNormalized,
  usernameDisplay,
});

test("unbound environments preserve ASCII display, fallback and stable identity", () => {
  const env = { DESTINY_ACCOUNT_ID: DESTINY };
  const input = row(DESTINY, "destinyrr", "DestinyRR");
  assert.deepEqual(a.accountDisplayNames(env, input), input);
  assert.deepEqual(a.accountDisplayNames(env, row(OTHER, "other_1")), {
    accountId: OTHER,
    usernameNormalized: "other_1",
    usernameDisplay: "other_1",
  });
  assert.throws(() => a.accountDisplayNames(env, row("legacy:admin", "admin")));
  assert.throws(() =>
    a.accountDisplayNames(env, row(OTHER, "other_1", "Someone1")),
  );
});

test("the same environment binding selects only the exact destiny stable ID", () => {
  const env = {};
  a.bindAccountNamePolicy(env, policy());
  const input = row(DESTINY, "destinyrr", "DestinyRR");
  const first = a.accountDisplayNames(env, input);
  assert.deepEqual(first, { ...input, usernameDisplay: "⁺destinyRR₊" });
  assert.deepEqual(a.accountDisplayNames(env, input), first);
  assert.equal(Object.isFrozen(first), true);
  assert.deepEqual(Object.keys(first).sort(), [
    "accountId",
    "usernameDisplay",
    "usernameNormalized",
  ]);
  assert.equal(
    a.accountDisplayNames(env, row(OTHER, "destinyrr", "DestinyRR"))
      .usernameDisplay,
    "DestinyRR",
  );
  assert.equal(
    a.accountDisplayNames(env, row(DESTINY, "changed1", "Changed1"))
      .usernameDisplay,
    "Changed1",
  );
});

test("copying an environment never copies its server policy binding", () => {
  const env = { ACCOUNT_PREVIEW: "isolated-local" };
  a.bindAccountNamePolicy(env, policy());
  const input = row(DESTINY, "destinyrr", "DestinyRR");
  assert.equal(
    a.accountDisplayNames({ ...env }, input).usernameDisplay,
    "DestinyRR",
  );
});

test("display resolvers cannot rewrite identity, login or attach authority", () => {
  const input = row(DESTINY, "destinyrr", "DestinyRR");
  for (const result of [
    { ...input, accountId: OTHER },
    { ...input, usernameNormalized: "other_1" },
    { ...input, role: "platform_owner" },
    { ...input, usernameDisplay: null },
    { ...input, usernameDisplay: "bad\nname" },
  ]) {
    const env = {};
    a.bindAccountNamePolicy(env, { ...policy(), resolve: () => result });
    assert.throws(
      () => a.accountDisplayNames(env, input),
      /INVALID_IDENTITY_NAME_POLICY/,
    );
  }
  const env = {};
  a.bindAccountNamePolicy(env, {
    ...policy(),
    resolve(record) {
      record.accountId = OTHER;
      return record;
    },
  });
  assert.throws(() => a.accountDisplayNames(env, input));
  assert.equal(input.accountId, DESTINY);
});

test("binding snapshots policy methods instead of following later replacements", () => {
  const env = {};
  const mutablePolicy = { ...policy() };
  a.bindAccountNamePolicy(env, mutablePolicy);
  mutablePolicy.resolve = (record) => ({ ...record, accountId: OTHER });
  mutablePolicy.registrationNames = () => ({
    usernameNormalized: "rewritten",
    usernameDisplay: "Rewritten",
  });
  assert.equal(
    a.accountDisplayNames(env, row(DESTINY, "destinyrr", "DestinyRR"))
      .usernameDisplay,
    "⁺destinyRR₊",
  );
  assert.deepEqual(a.accountRegistrationNames(env, "MiXeD_1"), {
    usernameNormalized: "mixed_1",
    usernameDisplay: "MiXeD_1",
  });
});

test("registration preserves 5–15 ASCII input and canonical case-insensitive keys", () => {
  for (const env of [
    {},
    (() => {
      const bound = {};
      a.bindAccountNamePolicy(bound, policy());
      return bound;
    })(),
  ]) {
    assert.deepEqual(a.accountRegistrationNames(env, "MiXeD_1"), {
      usernameNormalized: "mixed_1",
      usernameDisplay: "MiXeD_1",
    });
    assert.equal(
      a.accountRegistrationNames(env, "MIXED_1").usernameNormalized,
      a.accountRegistrationNames(env, "mixed_1").usernameNormalized,
    );
    for (const raw of [
      "abcd",
      "a".repeat(16),
      " mixed_1 ",
      "Keeper",
      "⁺destinyRR₊",
      "ＰＲＯＶＥＳＴ",
      "\u00a0provest\u00a0",
      "provest\u200b",
    ])
      assert.throws(() => a.accountRegistrationNames(env, raw));
  }
});

test("provest remains reserved in every ASCII case with or without a binding", () => {
  const unbound = {};
  const bound = {};
  a.bindAccountNamePolicy(bound, policy());
  for (const env of [unbound, bound]) {
    for (const raw of ["provest", "ProVest", "PROVEST"])
      assert.throws(
        () => a.accountRegistrationNames(env, raw),
        /RESERVED_IDENTITY_LOGIN/,
      );
    assert.deepEqual(a.accountRegistrationNames(env, "Provestx"), {
      usernameNormalized: "provestx",
      usernameDisplay: "Provestx",
    });
  }
});

test("registration policies cannot alter validated names or add authority", () => {
  for (const result of [
    null,
    { usernameNormalized: "other_1", usernameDisplay: "MiXeD_1" },
    { usernameNormalized: "mixed_1", usernameDisplay: "MIXED_1" },
    {
      usernameNormalized: "mixed_1",
      usernameDisplay: "MiXeD_1",
      capabilities: ["platform:admins:assign"],
    },
  ]) {
    const env = {};
    a.bindAccountNamePolicy(env, {
      ...policy(),
      registrationNames: () => result,
    });
    assert.throws(
      () => a.accountRegistrationNames(env, "MiXeD_1"),
      /INVALID_IDENTITY_NAME_POLICY/,
    );
  }
});
