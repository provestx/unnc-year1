"use client";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  CONTRACT_VERSION,
  capabilities,
  uuid,
  type TrustedPrincipal,
} from "../lib/stage2-contracts";

const principalSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    kind: z.literal("account"),
    accountId: uuid,
    dataOwner: uuid,
    username: z.string().min(1).max(32),
    role: z.enum(["user", "administrator", "platform_owner"]),
    capabilities: z.array(z.enum(capabilities)).max(capabilities.length),
    grantRevision: z.string().min(1).max(120),
  })
  .strict();
export function useStage2Access(
  accountId: string | undefined,
  enabled: boolean,
  refreshKey: unknown,
) {
  const [state, setState] = useState<{
    owner: string;
    principal: TrustedPrincipal;
    mode: "disabled" | "synthetic";
  } | null>(null);
  useEffect(() => {
    if (!enabled || !uuid.safeParse(accountId).success) return;
    const controller = new AbortController();
    let alive = true;
    const timer = setTimeout(() => controller.abort(), 10000);
    void fetch("/api/local/v2/me", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const parsed = principalSchema.safeParse(await response.json());
        if (
          !alive ||
          !parsed.success ||
          parsed.data.accountId !== accountId ||
          parsed.data.dataOwner !== accountId
        )
          return;
        const { contractVersion: _version, ...principal } = parsed.data;
        void _version;
        setState({
          owner: accountId!,
          principal,
          mode:
            response.headers.get("X-Stage2-Model-Mode") === "synthetic"
              ? "synthetic"
              : "disabled",
        });
      })
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [accountId, enabled, refreshKey]);
  return enabled && state?.owner === accountId ? state : null;
}
