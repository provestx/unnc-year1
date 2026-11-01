export function startEmailBinding(
  DB: D1Database,
  input: {
    userId: string;
    sessionHash: string;
    email: string;
    password: string;
    secret: string;
    send: (message: {
      email: string;
      code: string;
      purpose: string;
    }) => Promise<void>;
    now?: number;
  },
): Promise<{ state: string }>;
export function confirmEmailBinding(
  DB: D1Database,
  input: {
    userId: string;
    sessionHash: string;
    code: string;
    secret: string;
    now?: number;
  },
): Promise<{ ok: true }>;
