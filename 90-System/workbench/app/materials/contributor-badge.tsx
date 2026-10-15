import { uuid } from "../../lib/stage2-contracts";

export type Contributor =
  | {
      accountId: string;
      displayName: string;
      deleted?: boolean;
    }
  // Server projections can remove former identity before reaching a client.
  | { deleted: true; accountId?: undefined; displayName?: undefined };

export function ContributorBadge({
  contributor,
}: {
  contributor: Contributor | null;
}) {
  if (!contributor) return null;
  const anonymous = contributor.deleted === true;
  if (
    !anonymous &&
    (!uuid.safeParse(contributor.accountId).success ||
      typeof contributor.displayName !== "string" ||
      !contributor.displayName.trim() ||
      contributor.displayName.length > 200)
  ) {
    return null;
  }
  return (
    <span
      data-contributor-account-id={
        anonymous ? undefined : contributor.accountId
      }
      className="contributor-badge inline-flex items-center rounded-md border border-amber-400/60 bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
      title="此课件版本的首位有效贡献者"
    >
      贡献者：{anonymous ? "匿名" : contributor.displayName}
    </span>
  );
}
