"use client";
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
export type Stage2Access = {
  owner: string;
  principal: TrustedPrincipal;
  mode: "disabled" | "synthetic" | "approved_live";
  modelCheck?: "pending" | "unavailable";
};
export class Stage2IdentityError extends Error {}

export async function readStage2ModelMode(
  response: Response,
  access: Stage2Access,
): Promise<Stage2Access["mode"]> {
  return (await readStage2ModelStatus(response, access)) ?? "disabled";
}

// Preserve an unknown result for UI copy. Feature gates still fail closed.
export async function readStage2ModelStatus(
  response: Response,
  access: Stage2Access,
): Promise<Stage2Access["mode"] | null> {
  if (response.status === 401 || response.status === 403)
    throw new Stage2IdentityError("当前资料权限已失效");
  if (!response.ok) return null;
  const body = z
    .object({
      contractVersion: z.literal(CONTRACT_VERSION),
      accountId: uuid,
      grantRevision: z.string().min(1).max(120),
      largeUploadFormats: z
        .object({ pdf: z.boolean(), office: z.boolean(), image: z.boolean() })
        .strict()
        .optional(),
    })
    .strict()
    .safeParse(await response.json().catch(() => null));
  if (!body.success) return null;
  if (
    body.data.accountId !== access.owner ||
    body.data.grantRevision !== access.principal.grantRevision
  )
    throw new Stage2IdentityError("当前资料身份已变化");
  const result = z
    .enum(["disabled", "synthetic", "approved_live"])
    .safeParse(response.headers.get("X-Stage2-Model-Mode"));
  return result.success ? result.data : null;
}

// Called inside the same account-validation epoch. An unavailable check may
// retain mounted memory behind the parent's privacy gate; it cannot reveal it.
export async function readStage2Access(
  response: Response,
  accountId: string,
): Promise<Stage2Access> {
  if (response.status === 401 || response.status === 403)
    throw new Stage2IdentityError("当前资料权限已失效");
  if (!response.ok) throw new Error("无法确认当前资料权限");
  const parsed = principalSchema.safeParse(await response.json());
  if (
    !parsed.success ||
    parsed.data.accountId !== accountId ||
    parsed.data.dataOwner !== accountId
  )
    throw new Stage2IdentityError("当前资料身份不一致");
  const { contractVersion: _version, ...principal } = parsed.data;
  void _version;
  return {
    owner: accountId,
    principal: {
      ...principal,
      capabilities: [...principal.capabilities].sort(),
    },
    mode: z
      .enum(["disabled", "synthetic", "approved_live"])
      .catch("disabled")
      .parse(response.headers.get("X-Stage2-Model-Mode")),
  };
}
export function useStage2Access(
  accountId: string | undefined,
  enabled: boolean,
  confirmed: Stage2Access | null,
) {
  return enabled &&
    uuid.safeParse(accountId).success &&
    confirmed?.owner === accountId
    ? confirmed
    : null;
}
