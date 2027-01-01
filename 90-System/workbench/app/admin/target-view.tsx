"use client";
import { useState, useLayoutEffect, useRef, useCallback, useId } from "react";
import {
  adminTargetResponseSchema,
  CONTRACT_VERSION,
  deactivationReceiptSchema,
  isLegacyOwnerPrincipal,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  AdminAssignmentView,
  type AdminAssignmentReceipt,
  type AdminAssignmentInput,
  type AdminAssignmentTarget,
} from "./assignment-view";
import { Search } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps } from "../../lib/action-feedback";
import "./target-view.css";

export function AdminTargetView({
  principal,
  csrfToken,
  onVerified,
}: {
  onVerified?: (name: string) => void;
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  // Losing permission unmounts the entire lookup scope, including pending reads.
  if (
    (principal.kind !== "account" && !isLegacyOwnerPrincipal(principal)) ||
    principal.role !== "platform_owner" ||
    !principal.capabilities.includes("platform:admins:assign")
  )
    return null;
  return (
    <TargetPanel
      onVerified={onVerified}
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
  onVerified,
}: {
  onVerified?: (name: string) => void;
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  const [lastReceipt, setLastReceipt] = useState<AdminAssignmentReceipt | null>(
    null,
  );
  const [username, setUsername] = useState("");
  const [target, setTarget] = useState<AdminAssignmentTarget | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const generation = useRef(0);
  const id = useId();
  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const lookup = useCallback(async () => {
    if (busy || !/^[A-Za-z0-9_]{1,32}$/.test(username)) return;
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
      onVerified?.(value.target?.username ?? "");
      if (!value.target) setMessage("没有匹配的可任免账号，请核对完整用户名。");
    } catch {
      if (generation.current === requestGeneration)
        setMessage("账号查询未完成，请刷新权限后重试。");
    } finally {
      if (generation.current === requestGeneration) setBusy(false);
    }
  }, [username, busy, onVerified]);
  const assigned = useCallback(
    (receipt: AdminAssignmentReceipt) => {
      setLastReceipt(receipt);
      return lookup();
    },
    [lookup],
  );
  // AssignmentPanel deliberately resets on transport/host callback changes.
  // Ordinary host renders must retain the original operation and retry scope.
  const assign = useCallback(
    (input: AdminAssignmentInput) =>
      fetch("/api/local/v2/admins/assign", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify(input),
      }),
    [csrfToken],
  );
  return (
    <section className="admin-target-view" aria-label="管理员账号查询">
      <h3>平台管理员账号查询</h3>
      <p id={id + "-help"} className="admin-target-help">
        输入完整用户名，核对账号后可管理权限或注销普通账号。 用户名支持 1–32
        位英文字母、数字和下划线。
      </p>
      <form
        className="admin-target-query"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void lookup();
        }}
      >
        <label>
          <span>完整用户名</span>
          <input
            value={username}
            aria-describedby={id + "-help"}
            maxLength={32}
            disabled={busy || closing}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => {
              setUsername(event.target.value);
              setLastReceipt(null);
              onVerified?.("");
              setTarget(null);
              setMessage("");
            }}
          />
        </label>
        <button
          type="submit"
          disabled={busy || closing || !/^[A-Za-z0-9_]{1,32}$/.test(username)}
          {...actionPendingProps(busy)}
        >
          <ControlIcon icon={Search} />
          <ActionPendingLabel pending={busy} pendingLabel="正在查询…">
            查询账号
          </ActionPendingLabel>
        </button>
      </form>
      {busy && <p role="status">正在查询账号，查询完成前无法选择任免动作。</p>}
      {message && <p role="status">{message}</p>}
      {target && (
        <p className="admin-target-result">
          已核对账号：{target.username} · {target.accountId}
        </p>
      )}
      {lastReceipt && (
        <p role="status" className="admin-assignment-result">
          对 {username} 的{lastReceipt.administrator ? "任命" : "撤权"}
          操作已确认。当前权限以服务器重新读取为准。
        </p>
      )}
      {!closing && !target?.grantRevision.startsWith("erasing:") && (
        <AdminAssignmentView
          principal={principal}
          selectedTarget={target}
          assign={assign}
          onAssigned={assigned}
        />
      )}
      {principal.kind === "account" &&
        target?.role === "user" &&
        (closing ? (
          <CloseAccount
            key={target.accountId}
            target={target}
            csrf={csrfToken}
            cancel={() => setClosing(false)}
            done={() => {
              setClosing(false);
              setLastReceipt(null);
              setTarget(null);
              onVerified?.("");
              setMessage(
                target.username + " 已注销。原邮箱可重新验证并注册新账号。",
              );
            }}
          />
        ) : (
          <button
            className="account-close-start"
            type="button"
            onClick={() => setClosing(true)}
          >
            {target.grantRevision.startsWith("erasing:")
              ? "继续清理文件"
              : "注销账号"}
          </button>
        ))}
    </section>
  );
}

function CloseAccount({
  target,
  csrf,
  cancel,
  done,
}: {
  target: AdminAssignmentTarget;
  csrf: string;
  cancel: () => void;
  done: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef(
    target.grantRevision.startsWith("erasing:")
      ? target.grantRevision.slice(8)
      : "",
  );
  const sending = useRef(false);
  const title = useId();
  async function submit() {
    if (sending.current || typed !== target.username) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      operation.current ||= crypto.randomUUID();
      const reply = await fetch("/api/local/v2/admins/deactivate", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrf,
        },
        body: JSON.stringify({
          contractVersion: CONTRACT_VERSION,
          operationId: operation.current,
          targetAccountId: target.accountId,
          expectedRevision: target.grantRevision,
          confirmUsername: typed,
        }),
      });
      if ([401, 403, 409, 422].includes(reply.status)) {
        setError("账号状态或权限已变化，请取消并重新查询。");
        return;
      }
      if (!reply.ok) throw Error();
      const result = deactivationReceiptSchema.parse(await reply.json());
      if (
        result.operationId !== operation.current ||
        result.targetAccountId !== target.accountId
      )
        throw Error();
      done();
    } catch {
      setError(
        "清理结果未确认，请重试同一次操作。若已离开此页，请重新查询用户名以继续清理。",
      );
    } finally {
      sending.current = false;
      setPending(false);
    }
  }
  return (
    <form
      className="account-close"
      aria-labelledby={title}
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h4 id={title}>注销 {target.username}</h4>
      <p>
        所有设备将退出登录。课程资料、上传文件、练习作答和备考记录将永久删除，无法恢复。仅保留必要的账号停用、审计与费用记录。原邮箱可重新验证并注册，原用户名保留。
      </p>
      <label>
        输入完整用户名 {target.username} 确认
        <input
          required
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={pending}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div>
        <button type="button" disabled={pending} onClick={cancel}>
          取消
        </button>
        <button type="submit" disabled={pending || typed !== target.username}>
          {pending ? "正在注销…" : "确认注销"}
        </button>
      </div>
    </form>
  );
}
