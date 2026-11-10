// Same confirmed account and role may rotate CSRF or display name during a
// silent recheck. That is not a different person and must not restart login.
export function confirmedAccountStillOwnsSession(
  previous: { account: { id: string; role: string } },
  next: { account: { id: string; role: string } },
): boolean {
  return (
    previous.account.id === next.account.id &&
    previous.account.role === next.account.role
  );
}
