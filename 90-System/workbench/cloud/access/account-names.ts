import {
  type createIdentityNamePolicy,
  type IdentityNames,
  legacyAdminIdentityNames,
} from "../../lib/access/identity-names";
import {
  displayUsername,
  registrationUsername,
} from "../../lib/access/username";
import { uuid } from "../../lib/stage2-contracts";

type NamePolicy = ReturnType<typeof createIdentityNamePolicy>;
type BoundNamePolicy = Pick<NamePolicy, "resolve" | "registrationNames">;
const policies = new WeakMap<object, BoundNamePolicy>();
const invalidPolicy = () => new Error("INVALID_IDENTITY_NAME_POLICY");

// Only trusted server construction binds a policy. Environment strings and
// request names never select an identity or grant authority.
export function bindAccountNamePolicy(env: object, policy: NamePolicy): void {
  if (
    !policy ||
    typeof policy.resolve !== "function" ||
    typeof policy.registrationNames !== "function"
  )
    throw invalidPolicy();
  const resolve = policy.resolve;
  const registrationNames = policy.registrationNames;
  policies.set(
    env,
    Object.freeze({
      resolve: (record: IdentityNames) => resolve(record),
      registrationNames: (raw: string) => registrationNames(raw),
    }),
  );
}

export function accountDisplayNames(
  env: object,
  record: IdentityNames,
): IdentityNames {
  if (!uuid.safeParse(record.accountId).success)
    throw new Error("INVALID_IDENTITY_BINDING");
  const input = Object.freeze({
    accountId: record.accountId,
    usernameNormalized: record.usernameNormalized,
    usernameDisplay: record.usernameDisplay,
  });
  const fallbackDisplay = displayUsername(
    input.usernameNormalized,
    input.usernameDisplay,
  );
  const policy = policies.get(env);
  if (!policy)
    return Object.freeze({ ...input, usernameDisplay: fallbackDisplay });
  const names = policy.resolve(input);
  if (
    !names ||
    typeof names !== "object" ||
    Object.keys(names).length !== 3 ||
    Object.keys(names).some(
      (key) =>
        !["accountId", "usernameNormalized", "usernameDisplay"].includes(key),
    ) ||
    names.accountId !== input.accountId ||
    names.usernameNormalized !== input.usernameNormalized ||
    typeof names.usernameDisplay !== "string" ||
    !names.usernameDisplay.length ||
    names.usernameDisplay.length > 64 ||
    /[\u0000-\u001f\u007f]/.test(names.usernameDisplay)
  )
    throw invalidPolicy();
  // Return names only: no role, owner, capabilities or other policy metadata.
  return Object.freeze({
    accountId: input.accountId,
    usernameNormalized: input.usernameNormalized,
    usernameDisplay: names.usernameDisplay,
  });
}

export function accountRegistrationNames(
  env: object,
  raw: string,
): { usernameNormalized: string; usernameDisplay: string } {
  const expected = registrationUsername(raw);
  if (
    expected.usernameNormalized === legacyAdminIdentityNames.usernameNormalized
  )
    throw new Error("RESERVED_IDENTITY_LOGIN");
  const policy = policies.get(env);
  const names = policy ? policy.registrationNames(raw) : expected;
  if (
    !names ||
    typeof names !== "object" ||
    Object.keys(names).length !== 2 ||
    Object.keys(names).some(
      (key) => !["usernameNormalized", "usernameDisplay"].includes(key),
    ) ||
    names.usernameNormalized !== expected.usernameNormalized ||
    names.usernameDisplay !== expected.usernameDisplay
  )
    throw invalidPolicy();
  return Object.freeze({ ...expected });
}
