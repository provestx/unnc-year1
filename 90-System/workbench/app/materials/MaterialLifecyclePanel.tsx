"use client";
import { useMaterialImpact } from "./MaterialImpactDialog";
import { MaterialNameEditor } from "./MaterialNameEditor";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  Lock,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import { ActionPendingLabel } from "../../components/action-control";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import type {
  MaterialLifecycleAction,
  MaterialLifecycleView,
  TrashCursor,
} from "../../lib/materials/lifecycle";
import {
  canUseMaterialLifecycle,
  createMaterialLifecycleClient,
  MaterialLifecycleClientError,
  MaterialLifecycleMutationQueue,
} from "../../lib/materials/lifecycle-client";
import { MaterialBatchList } from "./MaterialBatchList";
import "./material-lifecycle.css";

export type MaterialWithdrawResult = Awaited<
  ReturnType<MaterialLifecycleMutationQueue["retry"]>
>;
type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  materialVersionId?: string;
  materialName?: string;
  compact?: boolean;
  active?: boolean;
  externallyLocked?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onTrashCountChange?: (count: string) => void;
  getWithdrawWarning?: () => string;
  onChange: (change: {
    materialVersionId: string;
    action: MaterialLifecycleAction;
  }) => void;
  onProtectionChange: (
    protectedState: boolean,
    contents: Array<{ id: string; content: string }>,
  ) => void;
  onReconciled: (view: MaterialLifecycleView) => void;
  onBeforeWithdraw: (materialVersionId: string) => Promise<boolean>;
  onWithdraw?: (
    material: MaterialLifecycleView,
  ) => Promise<MaterialWithdrawResult>;
};
type Scope = {
  controller: AbortController;
  client: ReturnType<typeof createMaterialLifecycleClient>;
  queue: MaterialLifecycleMutationQueue;
  currentRead: number;
  trashRead: number;
};
const COMPACT_LIFECYCLE_READ_MS = 4000;
function lifecycleReadError(error: unknown) {
  return error instanceof MaterialLifecycleClientError &&
    error.code === "TIMEOUT"
    ? "资料状态确认超时，请重试。"
    : "资料状态读取失败，请重试。";
}
export function MaterialLifecyclePanel(props: Props) {
  if (
    !canUseMaterialLifecycle(props.principal) ||
    props.principal.kind !== "account" ||
    !props.csrfToken
  )
    return null;
  return (
    <BoundMaterialLifecyclePanel
      key={[
        props.principal.accountId,
        props.principal.grantRevision,
        props.csrfToken,
        props.materialVersionId ?? "",
      ].join(":")}
      {...props}
      accountId={props.principal.accountId}
    />
  );
}
function BoundMaterialLifecyclePanel({
  accountId,
  csrfToken,
  materialVersionId,
  materialName,
  compact = false,
  active = true,
  externallyLocked = false,
  onBusyChange,
  onTrashCountChange,
  getWithdrawWarning,
  onChange,
  onProtectionChange,
  onReconciled,
  onBeforeWithdraw,
  onWithdraw,
}: Props & { accountId: string }) {
  const scopeRef = useRef<Scope | null>(null);
  const impact = useMaterialImpact(
    active && !externallyLocked,
    materialVersionId ?? "",
  );
  const reconciled = useRef(onReconciled);
  useLayoutEffect(() => {
    reconciled.current = onReconciled;
  }, [onReconciled]);
  const mutationInProgress = useRef(false);
  const protectionVersion = useRef(0);
  const [protectionId] = useState(
    () => "material-lifecycle:" + crypto.randomUUID(),
  );
  const [currentStatus, setCurrentStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [backgroundWithdraw, setBackgroundWithdraw] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [current, setCurrent] = useState<MaterialLifecycleView | null>(null);
  const [trash, setTrash] = useState<MaterialLifecycleView[]>([]);
  // Re-evaluate the displayed retention limit even if the open list is idle.
  const [retentionTime, setRetentionTime] = useState(Date.now);
  useEffect(() => {
    if (!trash.length) return;
    let timer: number | undefined;
    function refreshTime() {
      window.clearTimeout(timer);
      const now = Date.now();
      setRetentionTime(now);
      const next = trash.reduce((earliest, item) => {
        const end = Date.parse(item.retentionUntil ?? "");
        return end > now ? Math.min(end, earliest) : earliest;
      }, Infinity);
      if (Number.isFinite(next))
        timer = window.setTimeout(
          refreshTime,
          Math.min(next - now, 2_147_483_647),
        );
    }
    refreshTime();
    document.addEventListener("visibilitychange", refreshTime);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshTime);
    };
  }, [trash]);
  const [trashCursor, setTrashCursor] = useState<TrashCursor | null>(null);
  const [trashStatus, setTrashStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  useEffect(() => {
    if (compact || !active) return;
    onTrashCountChange?.(
      trashStatus === "ready"
        ? String(trash.length) + (trashCursor ? "+" : "")
        : trashStatus === "error"
          ? "待核对"
          : "读取中",
    );
  }, [
    active,
    compact,
    onTrashCountChange,
    trash.length,
    trashCursor,
    trashStatus,
  ]);
  const [previousCompact, setPreviousCompact] = useState(compact);
  if (previousCompact !== compact) {
    setPreviousCompact(compact);
    setTrash([]);
    setTrashCursor(null);
    if (!compact) setTrashStatus("loading");
  }
  const nameProtections = useRef(new Set<string>());
  const [namesLocked, setNamesLocked] = useState(false);
  const protectName = useCallback(
    (active: boolean, contents: Array<{ id: string; content: string }>) => {
      for (const item of contents) {
        if (active) nameProtections.current.add(item.id);
        else nameProtections.current.delete(item.id);
      }
      setNamesLocked(nameProtections.current.size > 0);
      onProtectionChange(active, contents);
    },
    [onProtectionChange],
  );
  const [batchLocked, setBatchLocked] = useState(false);
  const [trashPage, setTrashPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  useLayoutEffect(() => {
    onBusyChange?.(busy || pending || batchLocked || namesLocked);
  }, [busy, pending, batchLocked, namesLocked, onBusyChange]);
  useLayoutEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const [rejected, setRejected] = useState<
    MaterialLifecycleMutationQueue["rejectedOperations"]
  >([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    onProtectionChange(busy || pending, [
      {
        id: protectionId,
        content: JSON.stringify([
          materialVersionId ?? null,
          protectionVersion.current,
        ]),
      },
    ]);
  }, [busy, pending, onProtectionChange, protectionId, materialVersionId]);
  useLayoutEffect(
    () => () => {
      // A release identifies only this instance. The host must remove by id;
      // an old instance cannot clear a newly mounted scope's protection.
      onProtectionChange(false, [
        {
          id: protectionId,
          content: JSON.stringify([
            materialVersionId ?? null,
            protectionVersion.current,
          ]),
        },
      ]);
    },
    [onProtectionChange, protectionId, materialVersionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const client = createMaterialLifecycleClient({
      accountId,
      csrfToken,
      signal,
    });
    const scope = {
      controller,
      client,
      queue: new MaterialLifecycleMutationQueue(client),
      currentRead: 0,
      trashRead: 0,
    };
    scopeRef.current = scope;
    if (!compact)
      void client
        .trashPage(null)
        .then((page) => {
          if (!signal.aborted && scope.trashRead === 0) {
            setTrash(page.materials);
            setTrashCursor(page.nextCursor);
            setTrashStatus("ready");
          }
        })
        .catch(() => {
          if (!signal.aborted && scope.trashRead === 0) {
            setTrashStatus("error");
            setError("本人回收站读取未完成，请重试。");
          }
        });
    if (materialVersionId && uuid.safeParse(materialVersionId).success)
      void client
        .lifecycle(
          materialVersionId,
          compact
            ? { timeoutMs: COMPACT_LIFECYCLE_READ_MS, preview: true }
            : undefined,
        )
        .then((view) => {
          if (!signal.aborted && scope.currentRead === 0) {
            setCurrent(view);
            setCurrentStatus("ready");
            reconciled.current(view);
          }
        })
        .catch((error) => {
          if (!signal.aborted && scope.currentRead === 0) {
            setCurrentStatus("error");
            setError(lifecycleReadError(error));
          }
        });
    return () => {
      controller.abort();
      if (scopeRef.current === scope) scopeRef.current = null;
    };
  }, [accountId, csrfToken, materialVersionId, compact]);
  const refreshTrash = async () => {
    const scope = scopeRef.current;
    if (
      !scope ||
      busy ||
      pending ||
      batchLocked ||
      namesLocked ||
      externallyLocked
    )
      return;
    protectionVersion.current++;
    beginPending(() => {
      setBusy(true);
      setError("");
    });
    const read = ++scope.trashRead;
    try {
      const page = await scope.client.trashPage(null);
      if (!scope.controller.signal.aborted && scope.trashRead === read) {
        setTrash(page.materials);
        setTrashCursor(page.nextCursor);
        setTrashStatus("ready");
      }
    } catch {
      if (!scope.controller.signal.aborted && scope.trashRead === read) {
        setTrashStatus("error");
        setError("本人回收站读取未完成，请重试。");
      }
    } finally {
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const loadMoreTrash = async () => {
    const scope = scopeRef.current;
    if (
      !scope ||
      !trashCursor ||
      busy ||
      pending ||
      batchLocked ||
      namesLocked ||
      externallyLocked
    )
      return;
    setBusy(true);
    setError("");
    const read = ++scope.trashRead;
    try {
      const page = await scope.client.trashPage(trashCursor);
      if (!scope.controller.signal.aborted && scope.trashRead === read) {
        setTrash((items) => {
          const seen = new Set(items.map((item) => item.materialVersionId));
          return [
            ...items,
            ...page.materials.filter(
              (item) => !seen.has(item.materialVersionId),
            ),
          ];
        });
        setTrashCursor(page.nextCursor);
      }
    } catch {
      if (!scope.controller.signal.aborted && scope.trashRead === read)
        setError("更多回收站资料读取未完成，请重试。");
    } finally {
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const refreshCurrent = async () => {
    const scope = scopeRef.current;
    if (
      !scope ||
      busy ||
      pending ||
      batchLocked ||
      externallyLocked ||
      !materialVersionId ||
      !uuid.safeParse(materialVersionId).success
    )
      return;
    protectionVersion.current++;
    beginPending(() => {
      setBusy(true);
      setError("");
      setCurrentStatus("loading");
    });
    const read = ++scope.currentRead;
    try {
      const view = await scope.client.lifecycle(
        materialVersionId,
        compact
          ? { timeoutMs: COMPACT_LIFECYCLE_READ_MS, preview: true }
          : undefined,
      );
      if (!scope.controller.signal.aborted && scope.currentRead === read) {
        setCurrent(view);
        setCurrentStatus("ready");
        onReconciled(view);
      }
    } catch (error) {
      if (!scope.controller.signal.aborted && scope.currentRead === read) {
        setCurrent(null);
        setCurrentStatus("error");
        setError(lifecycleReadError(error));
      }
    } finally {
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const showLifecycle = (view: MaterialLifecycleView) => {
    if (view.materialVersionId === materialVersionId) {
      setCurrent(view);
      setCurrentStatus("ready");
    }
    setTrash((materials) => {
      const remaining = materials.filter(
        (m) => m.materialVersionId !== view.materialVersionId,
      );
      return view.state === "withdrawn" ? [view, ...remaining] : remaining;
    });
  };
  const refreshRejected = async (versionId: string) => {
    const scope = scopeRef.current;
    if (
      !scope ||
      busy ||
      pending ||
      batchLocked ||
      namesLocked ||
      externallyLocked
    )
      return;
    protectionVersion.current++;
    setBusy(true);
    setError("");
    setNotice("");
    scope.currentRead++;
    scope.trashRead++;
    setTrashStatus((status) => (status === "loading" ? "error" : status));
    try {
      const view = await scope.queue.refreshRejected(versionId);
      if (scope.controller.signal.aborted) return;
      setRejected(scope.queue.rejectedOperations);
      showLifecycle(view);
      setNotice(
        view.state === "active"
          ? view.receiptIds.length
            ? "资料仍在列表中，如需移入回收站，请再次选择。"
            : "已核对最新状态：当前没有可移入回收站的上传记录。"
          : view.canRestore
            ? "已核对最新状态：此资料已在回收站。如需恢复，请再次选择恢复。"
            : "已核对最新状态：此资料当前不能恢复，请核对保留期限与本人上传记录。",
      );
      onReconciled(view);
    } catch {
      if (!scope.controller.signal.aborted)
        setError("冲突资料的最新状态尚未核对完成，请重试核对。");
    } finally {
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const change = async (
    action?: MaterialLifecycleAction,
    material?: MaterialLifecycleView,
  ) => {
    const scope = scopeRef.current;
    if (
      !scope ||
      busy ||
      batchLocked ||
      externallyLocked ||
      mutationInProgress.current ||
      (pending && action)
    )
      return;
    mutationInProgress.current = true;
    if (action && material) protectionVersion.current++;
    const delegated = action === "withdraw" && Boolean(onWithdraw);
    setBusy(!delegated);
    setError("");
    setNotice("");
    try {
      if (action === "withdraw" && material) {
        const approved = await impact.ask({
          names: [materialName || "当前资料"],
          questions: material.affectedQuestionCount ?? null,
          warning: getWithdrawWarning?.(),
        });
        if (!approved || scope.controller.signal.aborted) return;
        setDeleting(true);
        const allowed = await onBeforeWithdraw(material.materialVersionId);
        if (scope.controller.signal.aborted) return;
        if (!allowed) {
          setNotice("本次没有发送移入回收站的请求，当前练习内容保留。");
          return;
        }
      }
      // Older initial reads must not overwrite a subsequently confirmed write.
      scope.currentRead++;
      scope.trashRead++;
      setTrashStatus((status) => (status === "loading" ? "error" : status));
      if (delegated) setBackgroundWithdraw(true);
      const result =
        delegated && material
          ? await onWithdraw!(material)
          : action && material
            ? await scope.queue.perform(action, {
                materialVersionId: material.materialVersionId,
                expectedRevision: material.revision,
              })
            : await scope.queue.retry();
      if (scope.controller.signal.aborted) return;
      setPending(false);
      setRejected(scope.queue.rejectedOperations);
      showLifecycle(result.lifecycle);
      setNotice(
        result.receipt.action === "withdraw"
          ? "资料已移入回收站，关联练习题及仅属于此资料的任务和复测已隐藏，作答与评分历史保留。可在 30 天内恢复。"
          : "恢复已确认，已刷新资料状态。",
      );
      if (!delegated) {
        onReconciled(result.lifecycle);
        onChange({
          materialVersionId: result.receipt.material.materialVersionId,
          action: result.receipt.action,
        });
      }
    } catch {
      if (!scope.controller.signal.aborted) {
        setPending(scope.queue.hasPending);
        setRejected(scope.queue.rejectedOperations);
        if (
          !scope.queue.hasPending &&
          material &&
          scope.queue.rejectedOperations.some(
            (op) => op.materialVersionId === material.materialVersionId,
          )
        ) {
          await refreshRejected(material.materialVersionId);
          return;
        }
        setError(
          scope.queue.hasPending
            ? "此次资料操作尚未核对完成。请继续核对原操作，完成前暂不能将其他资料移入回收站或恢复。"
            : scope.queue.rejectedOperations.length
              ? "此次资料请求已被拒绝。请核对冲突资料最新状态后，再选择移入回收站或恢复。"
              : "资料操作未完成，请刷新核对。",
        );
      }
    } finally {
      mutationInProgress.current = false;
      if (!scope.controller.signal.aborted) {
        setBusy(false);
        setBackgroundWithdraw(false);
        setDeleting(false);
      }
    }
  };
  const locked =
    busy ||
    backgroundWithdraw ||
    pending ||
    batchLocked ||
    namesLocked ||
    externallyLocked;
  const trashPages = Math.max(1, Math.ceil(trash.length / 10));
  const currentTrashPage = Math.min(trashPage, trashPages);
  if (trashPage !== currentTrashPage) setTrashPage(currentTrashPage);
  const pagedTrash = trash.slice(
    (currentTrashPage - 1) * 10,
    currentTrashPage * 10,
  );
  const needsReconciliation = (versionId: string) =>
    rejected.some((operation) => operation.materialVersionId === versionId);
  const checking = compact && currentStatus === "loading" && !current;
  const canDelete = Boolean(
    current &&
    current.state === "active" &&
    current.receiptIds.length &&
    !needsReconciliation(current.materialVersionId) &&
    !locked &&
    !deleting,
  );
  const showLock =
    !checking &&
    !deleting &&
    !canDelete &&
    (pending ||
      externallyLocked ||
      Boolean(
        current &&
        (needsReconciliation(current.materialVersionId) ||
          current.receiptIds.length === 0),
      ));
  const compactHint = deleting
    ? "正在移入回收站…"
    : checking
      ? "正在确认能否移入回收站…"
      : error && !current
        ? error
        : pending
          ? "上次操作还没确认，请先继续核对。"
          : externallyLocked
            ? "请先保存或取消名称编辑。"
            : current && needsReconciliation(current.materialVersionId)
              ? "请先核对资料状态。"
              : current && current.receiptIds.length === 0
                ? "没有可移入回收站的上传记录。"
                : current?.state === "active"
                  ? "确认后移入回收站，30 天内可恢复"
                  : !current
                    ? "资料状态尚未确认，请重试。"
                    : "";
  return (
    <section
      className={
        compact ? "material-lifecycle-action" : "material-lifecycle-panel"
      }
      aria-label="资料与回收站"
    >
      {impact.dialog}
      {!compact && (
        <>
          <h3>资料管理与回收站</h3>
          <p>移入回收站后，原件、已保存的作答与评分历史仍保留。</p>
          <p>放入回收站的课件将保留 30 天，期间可随时恢复。</p>
        </>
      )}
      {error && !compact && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {pending && (
        <div>
          <p>上次操作结果尚未确认，请点击下方按钮核对。</p>
          <button type="button" disabled={busy} onClick={() => void change()}>
            <ControlIcon icon={RefreshCw} />
            继续核对原资料操作
          </button>
        </div>
      )}
      {rejected.map((operation, index) => (
        <div key={operation.materialVersionId} aria-label="待核对资料冲突">
          <p>
            资料 {index + 1} 的
            {operation.action === "withdraw" ? "移入回收站" : "恢复"}
            请求被拒绝。
            {operation.code === "RECLAIMED"
              ? "原件或保留期限当前不支持恢复。"
              : "资料状态已变化。"}
            核对只读取最新状态，之后请重新选择需要的操作。
          </p>
          <button
            type="button"
            disabled={locked}
            onClick={() => void refreshRejected(operation.materialVersionId)}
          >
            <ControlIcon icon={RefreshCw} />
            {rejected.length === 1
              ? "核对冲突资料最新状态"
              : `核对冲突资料 ${index + 1} 最新状态`}
          </button>
        </div>
      ))}
      {materialVersionId && (
        <div aria-label="当前资料上传状态">
          {!compact && current?.state === "active" && (
            <p>
              {current.affectedQuestionCount == null
                ? "关联练习题数量尚未核对。移入回收站后会隐藏仅属于此资料的题目，已保存作答保留。"
                : `此资料关联 ${current.affectedQuestionCount} 道练习题。移入回收站后会隐藏这些题目，已保存的作答与评分历史仍保留。`}
            </p>
          )}
          {(!current && compact) || current?.state === "active" ? (
            <Button
              type="button"
              variant="outline"
              className="material-delete-trigger"
              disabled={!canDelete}
              title={
                showLock || !canDelete ? compactHint || undefined : undefined
              }
              onClick={() => current && void change("withdraw", current)}
            >
              {showLock && (
                <Lock
                  aria-hidden="true"
                  size={14}
                  className="material-delete-lock"
                />
              )}
              移入回收站
            </Button>
          ) : current?.state === "withdrawn" ? (
            <div>
              <p>此资料已移入回收站。</p>
              <button
                type="button"
                disabled={
                  locked ||
                  !current.canRestore ||
                  needsReconciliation(current.materialVersionId)
                }
                onClick={() => void change("restore", current)}
              >
                <ControlIcon icon={RotateCcw} />
                恢复此资料
              </button>
            </div>
          ) : (
            <p>当前资料的上传状态尚未确认。</p>
          )}
          {(!compact || currentStatus === "error" || error) && (
            <button
              type="button"
              disabled={locked || deleting}
              onClick={() => void refreshCurrent()}
            >
              <ControlIcon icon={RefreshCw} />
              重试
            </button>
          )}
          {compact && compactHint && (
            <small
              role={
                error && !current ? "alert" : deleting ? "status" : undefined
              }
            >
              {compactHint}
            </small>
          )}
        </div>
      )}
      {!compact && (
        <div aria-label="回收站">
          <h4>回收站资料</h4>
          <button
            type="button"
            disabled={locked}
            {...actionPendingProps(busy)}
            onClick={() => void refreshTrash()}
          >
            <ControlIcon icon={RefreshCw} />
            <ActionPendingLabel pending={busy} pendingLabel="正在刷新…">
              刷新本人回收站
            </ActionPendingLabel>
          </button>
          {trashStatus === "loading" && <p>正在读取本人回收站。</p>}
          {trashStatus === "error" && (
            <p>回收站完整列表尚未核对，请刷新重试。</p>
          )}
          {trashStatus === "ready" && trash.length === 0 && !trashCursor && (
            <p>回收站里还没有资料。</p>
          )}
          {trashStatus !== "ready" && trash.length > 0 && (
            <p>以下仅显示已核对资料，完整列表请刷新本人回收站。</p>
          )}
          {trash.length > 0 && (
            <>
              <MaterialBatchList
                accountId={accountId}
                csrfToken={csrfToken}
                action="restore"
                active={active}
                rows={pagedTrash.map((material, index) => ({
                  materialVersionId: material.materialVersionId,
                  name:
                    material.displayName ??
                    `回收站资料 ${(currentTrashPage - 1) * 10 + index + 1}`,
                }))}
                selectionRows={trash.map((material, index) => ({
                  materialVersionId: material.materialVersionId,
                  name: material.displayName ?? `回收站资料 ${index + 1}`,
                }))}
                selectionScope="trash"
                disabled={
                  busy ||
                  pending ||
                  externallyLocked ||
                  namesLocked ||
                  trashStatus !== "ready" ||
                  rejected.length > 0
                }
                retryDisabled={
                  busy || pending || namesLocked || externallyLocked
                }
                onLockChange={setBatchLocked}
                onProtectionChange={onProtectionChange}
                onBeforeWithdraw={onBeforeWithdraw}
                onReconciled={(view) => {
                  showLifecycle(view);
                  onReconciled(view);
                }}
                onResult={({ receipt, lifecycle }) => {
                  scopeRef.current!.trashRead++;
                  scopeRef.current!.currentRead++;
                  showLifecycle(lifecycle);
                  onChange({
                    materialVersionId: receipt.material.materialVersionId,
                    action: receipt.action,
                  });
                  onReconciled(lifecycle);
                }}
              >
                {(row, batchBusy) => {
                  const material = pagedTrash.find(
                    (item) => item.materialVersionId === row.materialVersionId,
                  )!;
                  const retentionExpired =
                    !material.canRestore ||
                    (Boolean(material.retentionUntil) &&
                      Number.isFinite(Date.parse(material.retentionUntil!)) &&
                      retentionTime >= Date.parse(material.retentionUntil!));
                  return (
                    <div
                      className="material-trash-card"
                      data-expired={retentionExpired ? "true" : undefined}
                    >
                      <div className="material-trash-header">
                        <div className="material-trash-info">
                          <h4 className="material-trash-name">
                            <ControlIcon icon={FileText} />
                            <span>
                              {row.name} ·{" "}
                              <time className="material-trash-date">
                                {new Date(material.withdrawnAt!).toLocaleString(
                                  "zh-CN",
                                  { timeZone: "Asia/Shanghai" },
                                )}
                                （北京时间）
                              </time>
                            </span>
                          </h4>
                          <p className="material-trash-meta">
                            恢复期限：
                            {new Date(material.retentionUntil!).toLocaleString(
                              "zh-CN",
                              { timeZone: "Asia/Shanghai" },
                            )}
                            （北京时间）。
                            {retentionExpired
                              ? "已超过 30 天保留期，无法恢复。"
                              : "保留期内可恢复到资料。"}
                          </p>
                        </div>
                        <div className="material-trash-actions">
                          <MaterialNameEditor
                            materialVersionId={row.materialVersionId}
                            csrfToken={csrfToken}
                            scopeKey={accountId}
                            disabled={
                              batchLocked || busy || pending || externallyLocked
                            }
                            onProtectionChange={protectName}
                            onChanged={(view) =>
                              setTrash((items) =>
                                items.map((item) =>
                                  item.materialVersionId ===
                                  view.materialVersionId
                                    ? { ...item, displayName: view.displayName }
                                    : item,
                                ),
                              )
                            }
                          />
                          <button
                            type="button"
                            className="material-restore-button"
                            disabled={
                              locked ||
                              batchBusy ||
                              needsReconciliation(material.materialVersionId) ||
                              retentionExpired
                            }
                            title={
                              retentionExpired
                                ? "已超过 30 天保留期，无法恢复"
                                : undefined
                            }
                            onClick={() => void change("restore", material)}
                          >
                            <ControlIcon icon={RotateCcw} />
                            {retentionExpired ? "保留期已过" : "恢复到资料"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }}
              </MaterialBatchList>
              <nav aria-label="回收站分页">
                <p>
                  {trashCursor ? "已加载" : "共"} {trash.length} 份 · 第{" "}
                  {currentTrashPage} / {trashPages} 页
                </p>
                <div className="material-trash-pagination-buttons">
                  <button
                    type="button"
                    disabled={locked || currentTrashPage <= 1}
                    onClick={() => setTrashPage(currentTrashPage - 1)}
                  >
                    <ControlIcon icon={ArrowLeft} />
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={locked || currentTrashPage >= trashPages}
                    onClick={() => setTrashPage(currentTrashPage + 1)}
                  >
                    <ControlIcon icon={ArrowRight} />
                    下一页
                  </button>
                </div>
              </nav>
            </>
          )}
          {trashCursor && (
            <button
              type="button"
              disabled={locked}
              onClick={() => void loadMoreTrash()}
            >
              <ControlIcon icon={RefreshCw} />
              加载更多资料
            </button>
          )}
        </div>
      )}
    </section>
  );
}
