import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bindingDeclarations,
  candidateConfiguration,
} from "../scripts/release-candidate-config.mjs";
const recipient = "test@synthetic.invalid";
const email = {
    name: "EMAIL",
    type: "send_email",
    allowed_sender_addresses: ["noreply@unncstudy.online"],
    allowed_destination_addresses: [recipient],
  },
  from = {
    name: "EMAIL_FROM",
    type: "plain_text",
    text: "noreply@unncstudy.online",
  };
const flags = [
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_ACCESS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "false" },
];
const version = (bindings) => ({
  resources: {
    bindings,
    script_runtime: { assets: { run_worker_first: true } },
  },
});
test("preserved maintenance must match the previous plain-text binding", () => {
  const before = flags.map((row) =>
    row.name === "STAGE2_MAINTENANCE_ENABLED" ? { ...row, text: "true" } : row,
  );
  const unchanged = structuredClone(before);
  const changed = flags;
  assert.equal(
    candidateConfiguration(version(before), version(unchanged), {
      preserveMaintenance: true,
    }).valid,
    true,
  );
  assert.equal(
    candidateConfiguration(version(before), version(changed), {
      preserveMaintenance: true,
    }).valid,
    false,
  );
  assert.equal(
    candidateConfiguration(version(before), version(unchanged)).valid,
    false,
  );
  assert.equal(
    candidateConfiguration(
      version(before),
      version(
        before.filter((row) => row.name !== "STAGE2_MAINTENANCE_ENABLED"),
      ),
      { preserveMaintenance: true },
    ).valid,
    false,
  );
  const malformed = before.map((row) =>
    row.name === "STAGE2_MAINTENANCE_ENABLED"
      ? { ...row, type: "secret_text" }
      : row,
  );
  assert.equal(
    candidateConfiguration(version(malformed), version(malformed), {
      preserveMaintenance: true,
    }).valid,
    false,
  );
});
test("restricted sender binding is opt-in and existing bindings are not overwritten", () => {
  const old = [
    { name: "DB", type: "d1", id: "synthetic-db", database_id: "synthetic-db" },
    ...flags,
  ];
  assert.equal(
    bindingDeclarations(old).some((x) => x.name === "EMAIL"),
    false,
  );
  const result = bindingDeclarations(old, {
    addEmailBinding: true,
    emailRecipient: recipient,
  });
  assert.deepEqual(
    result.find((x) => x.name === "EMAIL"),
    email,
  );
  assert.deepEqual(
    result.find((x) => x.name === "EMAIL_FROM"),
    from,
  );
  assert.equal(
    candidateConfiguration(version(old), version([...old, email, from]), {
      addEmailBinding: true,
      emailRecipient: recipient,
    }).valid,
    true,
  );
  assert.equal(
    candidateConfiguration(
      version(old),
      version([
        ...old,
        { ...email, allowed_sender_addresses: ["other@unncstudy.online"] },
        from,
      ]),
      { addEmailBinding: true, emailRecipient: recipient },
    ).valid,
    false,
  );
  assert.throws(() =>
    bindingDeclarations(
      [
        ...old,
        {
          name: "EMAIL_VERIFICATION_ENABLED",
          type: "plain_text",
          text: "true",
        },
      ],
      { addEmailBinding: true, emailRecipient: recipient },
    ),
  );
  assert.throws(() =>
    bindingDeclarations([...old, { name: "EMAIL", type: "service" }], {
      addEmailBinding: true,
      emailRecipient: recipient,
    }),
  );
  assert.throws(() =>
    bindingDeclarations([...old, { ...from, text: "other@unncstudy.online" }], {
      addEmailBinding: true,
      emailRecipient: recipient,
    }),
  );
});

test("default inherited email binding preserves addresses and enable flag exactly", () => {
  const before = [
    { name: "DB", type: "d1", id: "synthetic-db", database_id: "synthetic-db" },
    ...flags,
    email,
    from,
    { name: "EMAIL_VERIFICATION_ENABLED", type: "plain_text", text: "false" },
  ];
  assert.equal(
    candidateConfiguration(version(before), version(structuredClone(before)))
      .valid,
    true,
  );
  const redacted = before.map((row) =>
    row.name === "EMAIL_VERIFICATION_ENABLED"
      ? { name: row.name, type: "secret_text" }
      : row,
  );
  assert.equal(
    candidateConfiguration(version(redacted), version(redacted)).valid,
    false,
  );
  for (const changed of [
    before.map((row) =>
      row.name === "EMAIL"
        ? { ...row, allowed_destination_addresses: ["other@synthetic.invalid"] }
        : row,
    ),
    before.map((row) =>
      row.name === "EMAIL"
        ? { ...row, allowed_sender_addresses: ["other@unncstudy.online"] }
        : row,
    ),
    before.map((row) =>
      row.name === "EMAIL_FROM"
        ? { ...row, text: "other@unncstudy.online" }
        : row,
    ),
    before.map((row) =>
      row.name === "EMAIL_VERIFICATION_ENABLED"
        ? { ...row, text: "true" }
        : row,
    ),
  ])
    assert.equal(
      candidateConfiguration(version(before), version(changed)).valid,
      false,
    );
});

test("a site domain change never switches From or expands a sender allowlist", () => {
  const address = "noreply@salistudy.com";
  const nextEmail = { ...email, allowed_sender_addresses: [address] };
  const nextFrom = { ...from, text: address };
  const explicit = { addEmailBinding: true, emailRecipient: recipient };
  for (const [mail, identity] of [
    [email, from],
    [nextEmail, nextFrom],
  ]) {
    const current = [...flags, mail, identity];
    const declarations = bindingDeclarations(current);
    assert.deepEqual(
      declarations.filter((r) => ["EMAIL", "EMAIL_FROM"].includes(r.name)),
      [
        { name: "EMAIL", type: "inherit" },
        { name: "EMAIL_FROM", type: "inherit" },
      ],
    );
    assert.equal(
      candidateConfiguration(version(current), version(current), explicit)
        .valid,
      true,
    );
    assert.equal(
      bindingDeclarations(current, explicit).find(
        (r) => r.name === "EMAIL_FROM",
      ).type,
      "inherit",
    );
  }
  for (const pair of [
    [email, nextFrom],
    [nextEmail, from],
    [{ ...email, allowed_sender_addresses: [from.text, address] }, nextFrom],
  ])
    assert.throws(
      () => bindingDeclarations([...flags, ...pair], explicit),
      /conflicts/,
    );
  assert.equal(
    candidateConfiguration(
      version([...flags, email, from]),
      version([...flags, nextEmail, nextFrom]),
    ).valid,
    false,
  );
});
