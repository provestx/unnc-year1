"use client";
import { useState, useEffect, useRef } from "react";
import {
  adminTargetResponseSchema,
  isLegacyOwnerPrincipal,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  AdminAssignmentView,
  type AdminAssignmentTarget,
} from "./assignment-view";

export function AdminTargetView({
  principal,
  csrfToken,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  return (
    <TargetPanel
      key={
        principal.kind === "account" || isLegacyOwnerPrincipal(principal)
          ? `${principal.accountId}:${principal.grantRevision}`
          : "denied"
      }
      principal={principal}
      csrfToken={csrfToken}
    />
  );
}
function TargetPanel({
  principal,
  csrfToken,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  const [username, setUsername] = useState("");
  const [target, setTarget] = useState<AdminAssignmentTarget | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  if (
    (principal.kind !== "account" && !isLegacyOwnerPrincipal(principal)) ||
    principal.role !== "platform_owner" ||
    !principal.capabilities.includes("platform:admins:assign")
  )
    return null;
  const lookup = async () => {
    const requestGeneration = ++generation.current;
    setTarget(null);
    setMessage("");
    setBusy(true);
    try {
      const response = await fetch(
        "/api/local/v2/admins/target?username=" + encodeURIComponent(username),
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw Error();
      const value = adminTargetResponseSchema.parse(await response.json());
      if (generation.current !== requestGeneration) return;
      setTarget(value.target);
      if (!value.target) setMessage("没有匹配的可任免账号，请核对完整用户名。");
    } catch {
      if (generation.current === requestGeneration)
        setMessage("账号查询未完成，请刷新权限后重试。");
    } finally {
      if (generation.current === requestGeneration) setBusy(false);
    }
  };
  return (
    <section aria-label="管理员账号查询">
      <h3>平台管理员账号查询</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void lookup();
        }}
      >
        <label>
          完整用户名
          <input
            value={username}
            maxLength={32}
            disabled={busy}
            autoComplete="off"
            onChange={(event) => {
              setUsername(event.target.value);
              setTarget(null);
            }}
          />
        </label>
        <button disabled={busy || !/^[A-Za-z0-9_]{1,32}$/.test(username)}>
          查询账号
        </button>
      </form>
      {message && <p role="status">{message}</p>}
      {target && (
        <p>
          已核对账号：{target.username} · {target.accountId}
        </p>
      )}
      <AdminAssignmentView
        principal={principal}
        selectedTarget={target}
        assign={(input) =>
          fetch("/api/local/v2/admins/assign", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-Workbench-CSRF": csrfToken,
            },
            body: JSON.stringify(input),
          })
        }
        onAssigned={() => lookup()}
      />
    </section>
  );
}
