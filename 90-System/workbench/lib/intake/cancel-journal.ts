import { intakeOperationSchema } from "../stage2-contracts";
import type { IntakeClient } from "./client";

export type CancelAttempt = {
  intakeId: string;
  input?: Parameters<IntakeClient["cancel"]>[0];
  remove?: boolean;
  confirmed?: boolean;
};
type Attempts = Record<string, CancelAttempt>;
const prefix = (accountId: string) => `intake-cancel:${accountId}:`;

// Store only the frozen operation identity, never source bytes or answers.
export function readCancelJournal(accountId: string): Attempts {
  try {
    const result: Attempts = {};
    const keys = Object.keys(sessionStorage).filter((key) =>
      key.startsWith(prefix(accountId)),
    );
    for (const key of keys) {
      try {
        const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
        const input = intakeOperationSchema.safeParse(value?.input);
        if (
          input.success &&
          value.intakeId === input.data.intakeId &&
          key === prefix(accountId) + input.data.intakeId
        )
          result[input.data.intakeId] = {
            intakeId: input.data.intakeId,
            input: input.data,
            remove: value.remove === true,
            confirmed: value.confirmed === true,
          };
      } catch {
        /* One damaged entry must not hide other recovery identities. */
      }
    }
    return result;
  } catch {
    return {};
  }
}
export function writeCancelJournal(
  accountId: string,
  intakeId: string,
  attempt: CancelAttempt | null,
): boolean {
  try {
    const key = prefix(accountId) + intakeId;
    if (attempt?.input) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
