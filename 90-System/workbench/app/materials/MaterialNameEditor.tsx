"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { useShortFormPending } from "../../hooks/use-short-form-navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  materialDisplayNameSchema,
  materialNameRequestHash,
  materialNameRejectionSchema,
  materialNameReceiptSchema,
  materialNameViewSchema,
  type MaterialNameView,
} from "../../lib/materials/names";
import {
  deviceReadEpoch,
  revalidateResultQueries,
} from "../../lib/device-result-cache";
import { Pencil, Save, X } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { NearLimitHint } from "../../components/near-limit-hint";
import { Popover, PopoverTrigger } from "../../components/ui/popover";
import { Popover as PopoverPrimitive } from "radix-ui";
import "../short-form-cards.css";

import type { OwnedMaterial } from "../../lib/materials/display";
type Props = {
  initialMaterial?: Pick<
    OwnedMaterial,
    "materialVersionId" | "displayName" | "filename" | "nameRevision"
  >;
  materialVersionId: string;
  csrfToken: string;
  scopeKey: string;
  disabled?: boolean;
  onChanged?: (view: MaterialNameView) => void;
  onProtectionChange?: (
    active: boolean,
    contents: Array<{ id: string; content: string }>,
  ) => void;
};
export function MaterialNameEditor(props: Props) {
  return (
    <Editor
      key={JSON.stringify([
        props.materialVersionId,
        props.csrfToken,
        props.scopeKey,
      ])}
      {...props}
    />
  );
}
function Editor({
  initialMaterial,
  materialVersionId,
  csrfToken,
  scopeKey,
  disabled,
  onChanged,
  onProtectionChange,
}: Props) {
  const [portalContainer, setPortalContainer] = useState<
    HTMLElement | undefined
  >(undefined);
  const [editing, setEditing] = useState(false),
    [input, setInput] = useState(""),
    [view, setView] = useState<MaterialNameView | null>(null),
    [busy, setBusy] = useState(false),
    [pendingKind, setPendingKind] = useState<"read" | "save" | "verify" | null>(
      null,
    ),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const scope = useRef(new AbortController()),
    running = useRef(false),
    sequence = useRef(0);
  const [checked, setChecked] = useState<{
    current: MaterialNameView;
    epoch: number;
  } | null>();
  const [verifiedElsewhere, setVerifiedElsewhere] = useState(false);
  const mustRead = useRef(false);
  const receiptConfirmed = useRef(false);
  const mutation = useRef<{
    operationId: string;
    materialVersionId: string;
    expectedRevision: string | null;
    displayName: string;
  } | null>(null);
  const inputElement = useRef<HTMLInputElement>(null),
    editButton = useRef<HTMLButtonElement>(null),
    wasEditing = useRef(false),
    composingName = useRef(false);
  useLayoutEffect(() => {
    if (editing) inputElement.current?.focus({ preventScroll: true });
    else if (wasEditing.current)
      editButton.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);
  const [protectionId] = useState(
    () => "material-name:" + materialVersionId + ":" + crypto.randomUUID(),
  );
  const markPending = useShortFormPending(protectionId);
  const protect = useRef(onProtectionChange);
  useLayoutEffect(() => {
    protect.current = onProtectionChange;
  }, [onProtectionChange]);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => {
      controller.abort();
    };
  }, []);
  useEffect(() => {
    protect.current?.(editing || pending, [
      { id: protectionId, content: JSON.stringify([input, pending]) },
    ]);
  }, [editing, input, pending, protectionId]);
  useEffect(() => {
    const id = protectionId;
    return () => protect.current?.(false, [{ id, content: "" }]);
  }, [protectionId]);
  const read = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const epoch = deviceReadEpoch(scopeKey);
      const response = await fetch(
        "/api/local/v2/materials/name?materialVersionId=" +
          encodeURIComponent(materialVersionId),
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            scope.current.signal,
            AbortSignal.timeout(30000),
          ]),
        },
      );
      if (!response.ok) throw Error();
      const current = materialNameViewSchema.parse(await response.json());
      if (current.materialVersionId !== materialVersionId) throw Error();
      if (scope.current.signal.aborted) throw Error();
      // A verified receipt is immutable; its follow-up descriptor is a read.
      // Another write may supersede that GET before JSON consumption finishes.
      if (deviceReadEpoch(scopeKey) !== epoch) continue;
      return { current, epoch };
    }
    throw Error("Name verification superseded");
  };
  const begin = async () => {
    if (running.current || disabled) return;
    setPortalContainer(
      editButton.current?.closest<HTMLDialogElement>("dialog[open]") ??
        undefined,
    );
    const initial = materialNameViewSchema.safeParse({
      materialVersionId: initialMaterial?.materialVersionId,
      displayName: initialMaterial?.displayName ?? initialMaterial?.filename,
      originalFilename: initialMaterial?.filename,
      revision: initialMaterial?.nameRevision,
    });
    if (
      !mustRead.current &&
      initial.success &&
      initial.data.materialVersionId === materialVersionId
    ) {
      setView(initial.data);
      setInput(initial.data.displayName);
      setEditing(true);
      setError("");
      return;
    }
    running.current = true;
    beginPending(() => {
      setBusy(true);
      setPendingKind("read");
      setError("");
    });
    const request = ++sequence.current;
    try {
      const { current, epoch } = await read();
      if (scope.current.signal.aborted || request !== sequence.current) return;
      if (deviceReadEpoch(scopeKey) !== epoch) throw Error();
      setView(current);
      setInput(current.displayName);
      setEditing(true);
    } catch {
      if (!scope.current.signal.aborted) setError("资料名称读取失败，请重试。");
    } finally {
      running.current = false;
      if (!scope.current.signal.aborted) {
        setBusy(false);
        setPendingKind(null);
      }
    }
  };
  const checkName = async () => {
    if (running.current || !mutation.current) return;
    running.current = true;
    setBusy(true);
    setPendingKind("verify");
    setChecked(undefined);
    setVerifiedElsewhere(false);
    const request = ++sequence.current;
    try {
      const latest = await read();
      if (scope.current.signal.aborted || sequence.current !== request) return;
      if (deviceReadEpoch(scopeKey) !== latest.epoch) throw Error();
      setChecked(latest);
    } catch {
      if (!scope.current.signal.aborted && sequence.current === request)
        setChecked(null);
    } finally {
      running.current = false;
      if (!scope.current.signal.aborted) {
        setBusy(false);
        setPendingKind(null);
      }
    }
  };
  const stopRetrying = () => {
    if (
      running.current ||
      !mutation.current ||
      (!checked && !verifiedElsewhere)
    )
      return;
    if (checked && deviceReadEpoch(scopeKey) !== checked.epoch) {
      setChecked(undefined);
      setError("资料可能已变化，请重新查看当前名称。");
      return;
    }
    // A read describes the latest name, not whether this particular write committed.
    // Drop only the user's local retry intent, never manufacture a save receipt.
    sequence.current++;
    mutation.current = null;
    receiptConfirmed.current = false;
    mustRead.current = true;
    setPending(false);
    markPending(false);
    setChecked(undefined);
    setVerifiedElsewhere(false);
    setEditing(false);
    setInput("");
    setError("");
    revalidateResultQueries(scopeKey, [
      "materials:",
      "followup:",
      "reports:",
      "learning:reports:",
      "learning:history",
    ]);
    if (checked) onChanged?.(checked.current);
  };
  const save = async () => {
    if (running.current || disabled || !view) return;
    const retrying = !!mutation.current;
    const canUseReceipt =
      !retrying &&
      initialMaterial?.materialVersionId === materialVersionId &&
      initialMaterial.nameRevision !== undefined;
    let concurrent = false;
    const checkActivity = (event: Event) => {
      const activity = (event as CustomEvent).detail;
      if (activity?.accountId === scopeKey && activity.active)
        concurrent = true;
    };
    if (!mutation.current) {
      const valid = materialDisplayNameSchema.safeParse(input);
      if (!valid.success) {
        setError("名称需为 1–200 个字符，不能只包含空格。");
        return;
      }
      receiptConfirmed.current = false;
      mutation.current = {
        operationId: crypto.randomUUID(),
        materialVersionId,
        expectedRevision: view.revision,
        displayName: valid.data,
      };
    }
    const operation = mutation.current;
    running.current = true;
    beginPending(() => {
      setBusy(true);
      setPendingKind("save");
      setChecked(undefined);
      setVerifiedElsewhere(false);
      setPending(true);
      markPending(true);
      setError("");
    });
    const request = ++sequence.current;
    try {
      const responsePromise = fetch("/api/local/v2/materials/name", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.any([
          scope.current.signal,
          AbortSignal.timeout(30000),
        ]),
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          ...operation,
        }),
      });
      // The fetch guard has synchronously registered this write. A further
      // active event means another write overlapped it.
      window.addEventListener("workbench-write-activity", checkActivity);
      const response = await responsePromise;
      const responseEpoch = deviceReadEpoch(scopeKey);
      if (!response.ok) {
        const rejection = materialNameRejectionSchema.safeParse(
          await response.json().catch(() => null),
        );
        const definite =
          rejection.success &&
          !receiptConfirmed.current &&
          ((response.status === 409 &&
            ["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT"].includes(
              rejection.data.error.code,
            )) ||
            (response.status === 422 &&
              rejection.data.error.code === "INVALID_INPUT") ||
            (response.status === 403 &&
              rejection.data.error.code === "FORBIDDEN") ||
            (response.status === 404 &&
              rejection.data.error.code === "NOT_FOUND"));
        if (definite) {
          mutation.current = null;
          setPending(false);
          markPending(false);
          if (response.status === 409) {
            try {
              const { current, epoch } = await read();
              if (
                request === sequence.current &&
                !scope.current.signal.aborted &&
                deviceReadEpoch(scopeKey) === epoch
              )
                setView(current);
            } catch {
              /* Keep the user's input and the definite rejection. */
            }
          }
          if (response.status === 403 || response.status === 404) {
            mustRead.current = true;
            setError(
              (response.status === 403
                ? "没有修改此资料名称的权限。"
                : "未找到此资料，请核对课程资料列表。") +
                (retrying
                  ? "本次重试已被拒绝，上次保存结果仍未确认。"
                  : "输入已保留，可以取消编辑。"),
            );
            return;
          }
          throw Error("rejected");
        }
        throw Error();
      }
      const receipt = materialNameReceiptSchema.parse(await response.json());
      if (
        receipt.operationId !== operation.operationId ||
        receipt.requestHash !==
          (await materialNameRequestHash(scopeKey, operation)) ||
        receipt.material.materialVersionId !== materialVersionId ||
        receipt.material.displayName !== operation.displayName
      )
        throw Error();
      receiptConfirmed.current = true;
      // Replays, older descriptors and overlapping writes still require verification.
      const { current, epoch } =
        canUseReceipt &&
        !concurrent &&
        deviceReadEpoch(scopeKey) === responseEpoch
          ? { current: receipt.material, epoch: responseEpoch }
          : await read();
      if (scope.current.signal.aborted || request !== sequence.current) return;
      if (deviceReadEpoch(scopeKey) !== epoch) throw Error();
      mutation.current = null;
      mustRead.current = false;
      setPending(false);
      markPending(false);
      setView(current);
      setInput(current.displayName);
      setEditing(false);
      onChanged?.(current);
      revalidateResultQueries(scopeKey, [
        "materials:",
        "followup:",
        "reports:",
        "learning:reports:",
        "learning:history",
      ]);
      window.dispatchEvent(
        new CustomEvent("material-name-changed", {
          detail: { accountId: scopeKey, material: current },
        }),
      );
    } catch (e) {
      if (!scope.current.signal.aborted && request === sequence.current)
        setError(
          e instanceof Error && e.message === "rejected"
            ? "名称未保存，已保留输入；请核对后重试。"
            : "保存结果尚未核对。输入已保留，请重试同一次保存。",
        );
    } finally {
      window.removeEventListener("workbench-write-activity", checkActivity);
      running.current = false;
      if (!scope.current.signal.aborted) {
        setBusy(false);
        setPendingKind(null);
      }
    }
  };
  const close = () => {
    if (busy || pending) {
      setError("保存结果尚未核对。请查看当前名称后退出，或重试本次保存。");
      return;
    }
    if (
      input !== (view?.displayName ?? "") &&
      !window.confirm("资料名称尚未保存。关闭会丢弃本次修改，是否关闭？")
    )
      return;
    sequence.current++;
    setEditing(false);
    setInput(view?.displayName ?? "");
    setError("");
  };
  return (
    <div className="material-name-editor">
      <Popover
        open={editing}
        onOpenChange={(open) => {
          if (open) void begin();
          else close();
        }}
      >
        <PopoverTrigger asChild>
          <Button
            ref={editButton}
            type="button"
            variant="outline"
            disabled={disabled || busy}
            {...actionPendingProps(pendingKind === "read")}
          >
            <ControlIcon icon={Pencil} />
            <ActionPendingLabel
              pending={busy && !editing}
              pendingLabel="正在读取名称…"
            >
              编辑资料名称
            </ActionPendingLabel>
          </Button>
        </PopoverTrigger>
        <PopoverPrimitive.Portal container={portalContainer}>
          <PopoverPrimitive.Content
            className="paper-workbench short-form-card material-name-popover"
            align="start"
            sideOffset={8}
            collisionPadding={16}
            aria-label="编辑资料名称"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              inputElement.current?.focus({ preventScroll: true });
            }}
            onInteractOutside={(event) => {
              event.preventDefault();
              close();
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              close();
            }}
          >
            <h3>编辑资料名称</h3>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (composingName.current || running.current) return;
                void save();
              }}
            >
              <label>
                资料显示名称
                <input
                  ref={inputElement}
                  aria-label="资料显示名称"
                  value={input}
                  disabled={busy || pending || disabled}
                  maxLength={200}
                  onChange={(e) => setInput(e.target.value)}
                  onCompositionStart={() => {
                    composingName.current = true;
                  }}
                  onCompositionEnd={() => {
                    composingName.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (event.nativeEvent.isComposing || event.keyCode === 229)
                    )
                      event.stopPropagation();
                  }}
                />
              </label>
              <NearLimitHint value={input} max={200} />
              <details>
                <DisclosureSummary>查看原始文件名</DisclosureSummary>
                <p>{view?.originalFilename}</p>
              </details>
              {error && (
                <p className="short-form-notice" role="alert">
                  {error}
                </p>
              )}
              {pending && (
                <div className="grid gap-2 text-sm">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void checkName()}
                  >
                    {pendingKind === "verify"
                      ? "正在读取名称…"
                      : "查看当前名称"}
                  </Button>
                  {checked && (
                    <p role="status">
                      当前名称为“{checked.current.displayName}
                      ”。退出会放弃本地重试，无法撤销已发送的保存请求。
                    </p>
                  )}
                  {checked === null && (
                    <>
                      <p role="status">
                        暂时无法读取名称。可在另一标签页核对后退出。退出会放弃本地重试，无法撤销已发出的请求。
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          checked={verifiedElsewhere}
                          onChange={(e) =>
                            setVerifiedElsewhere(e.target.checked)
                          }
                        />{" "}
                        我已在课程资料中核对当前名称
                      </label>
                    </>
                  )}
                  {checked !== undefined && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy || (!checked && !verifiedElsewhere)}
                      onClick={stopRetrying}
                    >
                      已核对，退出编辑
                    </Button>
                  )}
                </div>
              )}
              <div className="short-form-actions">
                <Button
                  type="submit"
                  data-pending-reset={pending ? "" : undefined}
                  disabled={busy || disabled}
                  {...actionPendingProps(pendingKind === "save")}
                >
                  <ControlIcon icon={Save} />
                  <ActionPendingLabel
                    pending={pendingKind === "save"}
                    pendingLabel="正在核对保存…"
                  >
                    {pending ? "核对并重试本次保存" : "保存名称"}
                  </ActionPendingLabel>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy || pending}
                  onClick={close}
                >
                  <ControlIcon icon={X} />
                  取消编辑
                </Button>
              </div>
            </form>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </Popover>
      {!editing && error && <p role="alert">{error}</p>}
    </div>
  );
}
