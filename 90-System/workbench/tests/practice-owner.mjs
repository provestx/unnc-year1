import { test } from "node:test";
import assert from "node:assert/strict";
import { practiceOwnerIdentity } from "../lib/practice-owner.mjs";

test("sid-only discovery and a root resume keep the same operation owner", () => {
  const target = { sessionId: "round-a", requestId: 0 };
  const ownerIdentity = practiceOwnerIdentity(undefined, target);
  assert.equal(ownerIdentity, "session:round-a");
  const read = { ...target, materialId: "material-a", ownerIdentity };
  assert.equal(
    practiceOwnerIdentity({ ...target, ownerIdentity }, read),
    ownerIdentity,
  );
  assert.equal(
    practiceOwnerIdentity(read, { ...read, requestId: 4 }),
    ownerIdentity,
  );
});

test("mid-first open binds its confirmed session without replacing its owner", () => {
  const target = { materialId: "material-a", requestId: 2 };
  const ownerIdentity = practiceOwnerIdentity(undefined, target);
  assert.equal(
    practiceOwnerIdentity(
      { ...target, ownerIdentity },
      { ...target, sessionId: "round-a" },
    ),
    ownerIdentity,
  );
  assert.equal(
    practiceOwnerIdentity(
      { ...target, sessionId: "round-a", ownerIdentity },
      { ...target, sessionId: "round-a", requestId: 3 },
    ),
    ownerIdentity,
  );
});

test("an explicit new material, new preparation request or new round uses its own owner", () => {
  const previous = {
    materialId: "material-a",
    requestId: 2,
    ownerIdentity: "material:material-a:request:2",
  };
  assert.notEqual(
    practiceOwnerIdentity(previous, { materialId: "material-b", requestId: 3 }),
    previous.ownerIdentity,
  );
  assert.notEqual(
    practiceOwnerIdentity(previous, { materialId: "material-a", requestId: 3 }),
    previous.ownerIdentity,
  );
  const saved = { ...previous, sessionId: "round-a" };
  assert.equal(
    practiceOwnerIdentity(saved, {
      materialId: "material-a",
      sessionId: "round-b",
      requestId: 2,
    }),
    "session:round-b",
  );
});
