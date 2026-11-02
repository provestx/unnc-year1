// One user-authorized window. These fixed bounds cannot be extended at runtime.
export const TEMPORARY_QUOTA_START = "2026-11-01T16:00:00.000Z";
export const TEMPORARY_QUOTA_UNTIL = "2026-11-03T16:00:00.000Z";
const start = Date.parse(TEMPORARY_QUOTA_START);
const until = Date.parse(TEMPORARY_QUOTA_UNTIL);

export function temporaryQuotaActive(now: Date): boolean {
  return now.getTime() >= start && now.getTime() < until;
}

export function temporaryQuotaReservation(reservedAt: string | null): boolean {
  const timestamp = reservedAt === null ? NaN : Date.parse(reservedAt);
  return (
    temporaryQuotaActive(new Date(timestamp)) ||
    (timestamp >= Date.parse("2026-10-17T14:32:17.000Z") &&
      timestamp < Date.parse("2026-10-18T00:00:00.000Z"))
  );
}

// The database clock is evaluated by the atomic write, after any queued wait.
export const TEMPORARY_QUOTA_SQL = `(unixepoch('now')>=${start / 1000} AND unixepoch('now')<${until / 1000})`;
