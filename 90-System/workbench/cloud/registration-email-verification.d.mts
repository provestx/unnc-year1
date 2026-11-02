type Sender = (message: {
  email: string;
  code: string;
  purpose: string;
}) => Promise<void>;
export function issueRegistrationVerification(
  db: D1Database,
  args: { secret: string; send: Sender; email: string; now?: number },
): Promise<{ state: "accepted" | "unknown" }>;
export function confirmRegistrationVerification(
  db: D1Database,
  args: {
    secret: string;
    email: string;
    code: string;
    recoveryKey?: string;
    now?: number;
  },
): Promise<{ proof: string }>;
