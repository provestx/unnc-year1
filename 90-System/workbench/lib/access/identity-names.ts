import { uuid } from "../stage2-contracts";
import {
  displayUsername,
  normalizeUsername,
  registrationUsername,
} from "./username";

// Names carry no authority. This preserves the Secret-backed stable identity;
// it is deliberately not a fabricated UUID or an owner bootstrap.
export const legacyAdminIdentityNames = Object.freeze({
  accountId: "legacy:admin" as const,
  usernameNormalized: "provest",
  usernameDisplay: "Provest",
});
const specialDisplay = "⁺destinyRR₊";
type IdentityNameBindings = {
  formerProvestAccountId: string;
  destinyAccountId: string;
};
export type IdentityNames = {
  accountId: string;
  usernameNormalized: string;
  usernameDisplay: string | null;
};
export type IdentityRename = {
  accountId: string;
  before: Readonly<IdentityNames>;
  after: Readonly<IdentityNames>;
};

export function canonicalLoginUsername(value: string): string | null {
  const normalized = normalizeUsername(value);
  return /^[a-z0-9_]{1,32}$/.test(normalized) ? normalized : null;
}

// Bindings must come from an approved stable-identity record, never a request
// body or a lookup inferred from a display name. Missing bindings fail closed.
export function createIdentityNamePolicy(input: IdentityNameBindings) {
  if (
    !uuid.safeParse(input.formerProvestAccountId).success ||
    !uuid.safeParse(input.destinyAccountId).success ||
    input.formerProvestAccountId === input.destinyAccountId
  )
    throw new Error("INVALID_IDENTITY_BINDING");
  const bindings = Object.freeze({ ...input });
  const resolve = (record: IdentityNames) => {
    if (!uuid.safeParse(record.accountId).success)
      throw new Error("INVALID_IDENTITY_BINDING");
    const storedDisplay = displayUsername(
      record.usernameNormalized,
      record.usernameDisplay,
    );
    // The sole Unicode display is a trusted stable-ID overlay. Keep the
    // existing ASCII profile storage/DDL and registration rules unchanged.
    const display =
      record.accountId === bindings.destinyAccountId &&
      record.usernameNormalized === "destinyrr"
        ? specialDisplay
        : storedDisplay;
    return Object.freeze({
      accountId: record.accountId,
      usernameNormalized: record.usernameNormalized,
      usernameDisplay: display,
    });
  };
  return Object.freeze({
    resolve,
    registrationNames(value: string) {
      const names = registrationUsername(value);
      if (
        names.usernameNormalized === legacyAdminIdentityNames.usernameNormalized
      )
        throw new Error("RESERVED_IDENTITY_LOGIN");
      return Object.freeze(names);
    },
    // A bounded metadata snapshot must include both verified IDs and every
    // occupant of provest/provestx/destinyrr. This is a reviewable plan only;
    // execution requires one transaction, CAS assertions and admission fencing.
    plan(rows: readonly IdentityNames[]) {
      const ids = new Set<string>();
      const logins = new Map<string, string>();
      for (const row of rows) {
        resolve(row);
        if (ids.has(row.accountId) || logins.has(row.usernameNormalized))
          throw new Error("IDENTITY_SNAPSHOT_CONFLICT");
        ids.add(row.accountId);
        logins.set(row.usernameNormalized, row.accountId);
      }
      const former = rows.find(
        (row) => row.accountId === bindings.formerProvestAccountId,
      );
      const destiny = rows.find(
        (row) => row.accountId === bindings.destinyAccountId,
      );
      if (!former || !destiny) throw new Error("IDENTITY_NOT_FOUND");
      if (
        !["provest", "provestx"].includes(former.usernameNormalized) ||
        destiny.usernameNormalized !== "destinyrr"
      )
        throw new Error("IDENTITY_BINDING_CONFLICT");
      for (const [login, expected] of [
        ["provest", bindings.formerProvestAccountId],
        ["provestx", bindings.formerProvestAccountId],
        ["destinyrr", bindings.destinyAccountId],
      ]) {
        const occupant = logins.get(login);
        if (occupant && occupant !== expected)
          throw new Error("IDENTITY_LOGIN_CONFLICT");
      }
      const changes: Readonly<IdentityRename>[] = [];
      for (const [before, login, display] of [
        [former, "provestx", "Provestx"],
      ] as const) {
        if (
          before.usernameNormalized === login &&
          before.usernameDisplay === display
        )
          continue;
        changes.push(
          Object.freeze({
            accountId: before.accountId,
            before: Object.freeze({ ...before }),
            after: resolve({
              accountId: before.accountId,
              usernameNormalized: login,
              usernameDisplay: display,
            }),
          }),
        );
      }
      return Object.freeze({
        // Only the ordinary account rename is observed here. This status is
        // never a receipt for Secret alias, owner or deployment activation.
        status: changes.length ? "changes-required" : "already-applied",
        changes: Object.freeze(changes),
        legacyAdmin: legacyAdminIdentityNames,
        destiny: resolve(destiny),
        reservedLoginNames: Object.freeze(["provest"]),
      });
    },
  });
}
