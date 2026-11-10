"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { z } from "zod";
import {
  adminAssignmentSchema,
  CONTRACT_VERSION,
  uuid,
  isLegacyOwnerPrincipal,
} from "../../lib/stage2-contracts";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import "./assignment-view.css";

export type AdminAssignmentInput = z.infer<typeof adminAssignmentSchema>;
type AccountPrincipal = Extract<TrustedPrincipal, { kind: "account" }>;
// Both props must come from authenticated server metadata, never typed names.
export type AdminAssignmentTarget = Pick<
  AccountPrincipal,
  "kind" | "accountId" | "username" | "role" | "grantRevision"
>;

const receiptSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    targetAccountId: uuid,
    administrator: z.boolean(),
    grantRevision: z
      .string()
      .regex(/^g:[A-Za-z0-9_-]{1,50}\.o:[A-Za-z0-9_-]{1,50}$/),
    requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type AdminAssignmentReceipt = z.infer<typeof receiptSchema>;
export type AdminAssignmentViewProps = {
  principal?: TrustedPrincipal | null;
  selectedTarget?: AdminAssignmentTarget | null;
  readOnly?: boolean;
  // UI affordance only; the transport must call the guarded owner-only API.
  assign: (input: AdminAssignmentInput) => Promise<Response>;
  // A matched receipt confirms this operation, not the target's current role.
  // The host should refresh trusted target/identity metadata after this call.
  onAssigned?: (receipt: AdminAssignmentReceipt) => void | Promise<void>;
};

const failureMessage = "确认结果待核对，请检查权限后用原操作重试。";
const revisionSchema = z.string().min(1).max(120);

function ownerAllowed(principal: TrustedPrincipal | null) {
  return (
    principal !== null &&
    (isLegacyOwnerPrincipal(principal) ||
      (principal.kind === "account" &&
        uuid.safeParse(principal.accountId).success &&
        principal.dataOwner === principal.accountId)) &&
    principal.role === "platform_owner" &&
    revisionSchema.safeParse(principal.grantRevision).success &&
    Array.isArray(principal.capabilities) &&
    principal.capabilities.includes("platform:admins:assign")
  );
}

function validTarget(
  target: AdminAssignmentTarget | null,
  principal: TrustedPrincipal | null,
) {
  return (
    target?.kind === "account" &&
    (target.role === "user" || target.role === "administrator") &&
    uuid.safeParse(target.accountId).success &&
    revisionSchema.safeParse(target.grantRevision).success &&
    typeof target.username === "string" &&
    target.username.length > 0 &&
    target.username.length <= 200 &&
    target.accountId !== principal?.accountId
  );
}

async function requestHash(input: AdminAssignmentInput) {
  // This flat schema's canonical hash is checked locally, never sent as authority.
  const canonical = Object.fromEntries(
    Object.keys(input)
      .sort()
      .map((key) => [key, input[key as keyof AdminAssignmentInput]]),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(canonical)),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function AdminAssignmentView({
  principal = null,
  selectedTarget = null,
  readOnly = false,
  assign,
  onAssigned,
}: AdminAssignmentViewProps) {
  const [callbacks, setCallbacks] = useState({
    assign,
    onAssigned,
    generation: 0,
  });
  const changed =
    callbacks.assign !== assign || callbacks.onAssigned !== onAssigned;
  const generation = callbacks.generation + (changed ? 1 : 0);
  if (changed) setCallbacks({ assign, onAssigned, generation });

  // Switching account, grant, target, revision or callback discards the memory
  // scope before an old response can display or notify a previous host callback.
  return (
    <AssignmentPanel
      key={JSON.stringify([principal, selectedTarget, readOnly, generation])}
      principal={principal}
      selectedTarget={selectedTarget}
      readOnly={readOnly}
      assign={assign}
      onAssigned={onAssigned}
    />
  );
}

function AssignmentPanel({
  principal,
  selectedTarget,
  readOnly,
  assign,
  onAssigned,
}: Required<
  Pick<AdminAssignmentViewProps, "principal" | "selectedTarget" | "readOnly">
> &
  Pick<AdminAssignmentViewProps, "assign" | "onAssigned">) {
  const [action, setAction] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<AdminAssignmentInput | null>(null);
  const [receipt, setReceipt] = useState<AdminAssignmentReceipt | null>(null);
  const [message, setMessage] = useState("");
  const requestGeneration = useRef(0);
  const active = useRef(false);
  const id = useId();
  const allowed = ownerAllowed(principal ?? null);
  const targetReady = validTarget(selectedTarget ?? null, principal ?? null);
  const ready = allowed && targetReady && !readOnly;
  const actionReady = action === "appoint" || action === "dismiss";
  const actionLabel = action === "appoint" ? "任命为管理员" : "撤销管理员权限";

  useLayoutEffect(() => {
    return () => {
      requestGeneration.current += 1;
      active.current = false;
    };
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !ready ||
      !selectedTarget ||
      active.current ||
      !confirmed ||
      !actionReady ||
      receipt
    )
      return;
    const generation = requestGeneration.current;
    active.current = true;
    setBusy(true);
    setMessage("");
    setConfirmed(false);
    try {
      const input =
        operation ??
        Object.freeze(
          adminAssignmentSchema.parse({
            contractVersion: CONTRACT_VERSION,
            operationId: crypto.randomUUID(),
            expectedRevision: selectedTarget.grantRevision,
            targetAccountId: selectedTarget.accountId,
            administrator: action === "appoint",
          }),
        );
      setOperation(input);
      const hash = await requestHash(input);
      if (generation !== requestGeneration.current) return;
      const response = await assign(input);
      if (
        generation !== requestGeneration.current ||
        (response.status !== 200 && response.status !== 201)
      ) {
        await response.body?.cancel().catch(() => undefined);
        if (generation !== requestGeneration.current) return;
        throw new Error();
      }
      const mediaType = (response.headers.get("Content-Type") || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
      if (mediaType !== "application/json" && !mediaType.endsWith("+json")) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error();
      }
      const raw = await response.json();
      if (generation !== requestGeneration.current) return;
      const parsed = receiptSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.operationId !== input.operationId ||
        parsed.data.targetAccountId !== input.targetAccountId ||
        parsed.data.administrator !== input.administrator ||
        parsed.data.requestHash !== hash
      )
        throw new Error();
      setReceipt(parsed.data);
      // A host refresh failure cannot undo an already matched operation receipt.
      try {
        void Promise.resolve(onAssigned?.(parsed.data)).catch(() => undefined);
      } catch {
        // Keep host errors private and let a trusted metadata refresh be retried.
      }
    } catch {
      if (generation === requestGeneration.current) setMessage(failureMessage);
    } finally {
      if (generation === requestGeneration.current) {
        active.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <section className="admin-assignment-view" aria-label="管理员任免">
      <h2>管理员任免</h2>
      <p id={id + "-disclosure"} className="admin-assignment-disclosure">
        只有平台所有者可任免管理员。此次操作会记录操作者、目标与任免结果。
      </p>
      {!allowed && <p role="status">当前账号无管理员任免权限。</p>}
      {allowed && readOnly && <p role="status">当前为只读模式。</p>}
      {allowed && !targetReady && (
        <p role="status">请选择可任免的可信账号目标。</p>
      )}
      {selectedTarget && (
        <dl className="admin-assignment-target" aria-label="所选账号">
          <div>
            <dt>账号显示名</dt>
            <dd>{selectedTarget.username}</dd>
          </div>
          <div>
            <dt>目标账号 UUID</dt>
            <dd>{selectedTarget.accountId}</dd>
          </div>
        </dl>
      )}
      <form onSubmit={submit} aria-describedby={id + "-disclosure"}>
        <fieldset disabled={!ready}>
          <legend>确认任免</legend>
          <label htmlFor={id + "-action"}>任免动作</label>
          <select
            id={id + "-action"}
            value={action}
            disabled={busy || Boolean(operation)}
            onChange={(event) => {
              setAction(event.target.value);
              setConfirmed(false);
              setMessage("");
            }}
            required
          >
            <option value="">请选择任免动作</option>
            <option value="appoint">任命为管理员</option>
            <option value="dismiss">撤销管理员权限</option>
          </select>
          <label className="admin-assignment-confirmation">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={busy || !actionReady || Boolean(receipt)}
              required
            />
            我已核对上述 UUID、账号显示名与任免动作，同意记录此次操作
          </label>
          {actionReady && (
            <p className="admin-assignment-action" aria-label="待确认动作">
              对 {selectedTarget?.username} {actionLabel}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !confirmed || !actionReady || Boolean(receipt)}
          >
            <ControlIcon icon={operation ? RefreshCw : Check} />
            {busy ? "正在确认…" : operation ? "用原操作重试" : "确认任免"}
          </button>
        </fieldset>
      </form>
      {busy && <p role="status">正在核对所选账号的任免结果。</p>}
      {message && <p role="alert">{message}</p>}
      {receipt && (
        <p role="status" className="admin-assignment-result">
          此次{receipt.administrator ? "任命" : "撤权"}
          操作已确认。当前权限以服务器重新读取为准。
        </p>
      )}
    </section>
  );
}
