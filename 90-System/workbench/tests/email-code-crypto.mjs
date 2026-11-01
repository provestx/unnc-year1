import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createEmailCode,
  emailCodeDigest,
  matchesEmailCode,
  registrationInviteDigest,
} from "../cloud/email-code-crypto.mjs";

const secret = "synthetic-fixture-only-key-not-for-deployment";
const challenge = {
  challengeId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  emailRevision: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  purpose: "bind-email",
  code: "123456",
};

test("generated codes have six digits", () => {
  for (let i = 0; i < 100; i++) assert.match(createEmailCode(), /^\d{6}$/);
});

test("invite digests are keyed and stop matching after key rotation", async () => {
  const token = "a".repeat(64);
  const one = await registrationInviteDigest(secret, token);
  assert.match(one, /^[a-f0-9]{64}$/);
  assert.notEqual(
    one,
    await registrationInviteDigest(
      "synthetic-replacement-key-for-fixtures-only",
      token,
    ),
  );
  await assert.rejects(registrationInviteDigest("", token));
});

test("HMAC separates challenge, account, email revision, purpose and code", async () => {
  const digest = await emailCodeDigest(secret, challenge);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(await matchesEmailCode(secret, challenge, digest), true);
  for (const change of [
    { challengeId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    { userId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    { emailRevision: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    { purpose: "reset-password" },
    { code: "123457" },
  ])
    assert.equal(
      await matchesEmailCode(secret, { ...challenge, ...change }, digest),
      false,
    );
  assert.equal(await matchesEmailCode(secret, challenge, "invalid"), false);
});

test("missing key and malformed challenges fail closed", async () => {
  await assert.rejects(emailCodeDigest("", challenge));
  await assert.rejects(
    emailCodeDigest(secret, { ...challenge, purpose: "other" }),
  );
  await assert.rejects(emailCodeDigest(secret, { ...challenge, code: "1" }));
});
