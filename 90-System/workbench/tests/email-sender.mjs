import { test } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("production email requires explicit complete configuration and calls only its bound sender", async (t) => {
  const { emailSender } = await stage2Api(t, {
    additionalExports: 'export {emailSender} from "./cloud/email-sender.ts";',
  });
  const request = new Request("https://unncstudy.online/auth/email-binding");
  const sent = [];
  const env = {
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "fixture-configuration-not-a-real-secret-123",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        sent.push(message);
      },
    },
  };
  for (const patch of [
    { EMAIL_VERIFICATION_ENABLED: undefined },
    { EMAIL_CODE_SECRET: undefined },
    { EMAIL_CODE_SECRET: "synthetic-fixture-configuration-secret" },
    { EMAIL_FROM: "sender@other.invalid" },
    { EMAIL_FROM: "noreply@salistudy.com.invalid" },
    { EMAIL_FROM: "other@salistudy.com" },
    { EMAIL: undefined },
    { ACCOUNT_PREVIEW: "isolated-local" },
  ])
    assert.equal(emailSender({ ...env, ...patch }, request), null);
  const sender = emailSender(env, request);
  await sender.send({
    email: "person@synthetic.invalid",
    code: "123456",
    purpose: "bind-email",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "person@synthetic.invalid");
  assert.equal(sent[0].subject, "SaliStudy 验证邮箱验证码");
  assert.equal(sent[0].from, "noreply@unncstudy.online");
  assert.match(sent[0].text, /123456/);
  await assert.rejects(
    sender.send({ email: "x@invalid", code: "123456", purpose: "bind-email" }),
  );
  assert.equal(sent.length, 1);
  await emailSender(
    { ...env, EMAIL_FROM: "noreply@salistudy.com" },
    new Request("https://salistudy.com/auth/reset"),
  ).send({
    email: "person@synthetic.invalid",
    code: "123456",
    purpose: "reset-password",
  });
  assert.equal(sent[1].subject, "SaliStudy 重置密码验证码");
  assert.equal(sent[1].from, "noreply@salistudy.com");
  env.EMAIL.send = async () => {
    throw Error("synthetic unknown");
  };
  await assert.rejects(
    sender.send({
      email: "person@synthetic.invalid",
      code: "123456",
      purpose: "reset-password",
    }),
  );
});
