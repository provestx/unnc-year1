type Mail = (message: {
  email: string;
  code: string;
  purpose: string;
}) => Promise<void>;
export function issueInviteVerification(
  db: D1Database,
  args: { secret: string; send: Mail; token: string; now?: number },
): Promise<{ state: "accepted" | "unknown" }>;
export function confirmInviteVerification(
  db: D1Database,
  args: {
    secret: string;
    token: string;
    code: string;
    recoveryKey?: string;
    now?: number;
  },
): Promise<{ proof: string; email: string }>;
