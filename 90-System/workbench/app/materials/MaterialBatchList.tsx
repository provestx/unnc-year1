"use client";
import { useMaterialImpact } from "./MaterialImpactDialog";
import { StudioLedger } from "@/components/ui/studio";
import { DisclosureSummary } from "../../components/disclosure-summary";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import type {
  MaterialLifecycleAction,
  MaterialLifecycleView,
} from "../../lib/materials/lifecycle";
import {
  createMaterialLifecycleClient,
  MaterialLifecycleMutationQueue,
} from "../../lib/materials/lifecycle-client";
import {
  MaterialSelectionBar,
  MaterialSelectionCheckbox,
  useMaterialSelection,
} from "./MaterialSelection";

type Row = { materialVersionId: string; name: string };
type Result = Awaited<ReturnType<MaterialLifecycleMutationQueue["retry"]>>;
type Props = {
  accountId: string;
  csrfToken: string;
  action: MaterialLifecycleAction;
  rows: Row[];
  selectionRows?: Row[];
  selectionScope: string;
  temporaryHiddenIds?: ReadonlySet<string>;
  active?: boolean;
  disabled?: boolean;
  retryDisabled?: boolean;
  className?: string;
  getWithdrawWarning?: () => string;
  onBeforeWithdraw: (id: string) => Promise<boolean>;
  onResult: (result: Result) => void;
  onReconciled: (view: MaterialLifecycleView) => void;
  onLockChange?: (locked: boolean) => void;
  onProtectionChange: (
    active: boolean,
    contents: Array<{ id: string; content: string }>,
  ) => void;
  children: (row: Row, locked: boolean) => ReactNode;
};

// Each target still uses the ordinary server-validated operation and revision.
// An uncertain outcome stops the batch; only that same queue's retry is offered.
export function MaterialBatchList(props: Props) {
  return (
    <BoundMaterialBatchList
      key={JSON.stringify([props.accountId, props.csrfToken, props.action])}
      {...props}
    />
  );
}
function BoundMaterialBatchList(props: Props) {
  const {
    rows,
    selectionRows = rows,
    selectionScope,
    action,
    onLockChange,
    onProtectionChange,
  } = props;
  const impact = useMaterialImpact(props.active !== false, selectionScope);
  const selection = useMaterialSelection(
    selectionScope,
    selectionRows.map((row) => row.materialVersionId),
    props.temporaryHiddenIds,
  );
  const scope = useRef<{
    controller: AbortController;
    client: ReturnType<typeof createMaterialLifecycleClient>;
    queue: MaterialLifecycleMutationQueue;
  } | null>(null);
  const latest = useRef(props);
  const activityEpoch = useRef(0);
  useLayoutEffect(() => {
    if (latest.current.active !== props.active) activityEpoch.current++;
    latest.current = props;
  });
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState(false);
  const [pending, setPending] = useState<Row | null>(null);
  const [results, setResults] = useState<
    Record<string, { name: string; message: string }>
  >({});
  const [notice, setNotice] = useState("");
  const resultElement = useRef<HTMLDivElement>(null);
  const [protectionId] = useState(
    () => "material-batch:" + crypto.randomUUID(),
  );
  const locked = busy || pending !== null;
  useLayoutEffect(() => {
    onLockChange?.(locked);
    onProtectionChange(locked, [
      {
        id: protectionId,
        content: JSON.stringify([action, pending?.materialVersionId, busy]),
      },
    ]);
  }, [
    locked,
    busy,
    pending,
    action,
    protectionId,
    onLockChange,
    onProtectionChange,
  ]);
  useLayoutEffect(
    () => () => {
      latest.current.onLockChange?.(false);
      latest.current.onProtectionChange(false, [
        { id: protectionId, content: "" },
      ]);
    },
    [protectionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    const client = createMaterialLifecycleClient({
      accountId: props.accountId,
      csrfToken: props.csrfToken,
      signal: controller.signal,
    });
    const current = {
      controller,
      client,
      queue: new MaterialLifecycleMutationQueue(client),
    };
    scope.current = current;
    return () => {
      controller.abort();
      if (scope.current === current) scope.current = null;
    };
  }, [props.accountId, props.csrfToken]);
  const report = (row: Row, message: string) =>
    setResults((current) => ({
      ...current,
      [row.materialVersionId]: { name: row.name, message },
    }));
  const finish = (row: Row, result: Result) => {
    selection.remove(row.materialVersionId);
    latest.current.onResult(result);
    report(
      row,
      result.lifecycle.state ===
        (action === "withdraw" ? "withdrawn" : "active")
        ? action === "withdraw"
          ? "已移入回收站，30 天内可恢复。"
          : "已恢复到资料。"
        : "原操作回执已确认；材料状态随后已变化，已按最新状态刷新。请选择后再操作。",
    );
  };
  const failed = (row: Row) => {
    const current = scope.current!;
    if (current.queue.hasPending) {
      setPending(row);
      report(
        row,
        "结果尚未确认。请继续核对原操作，未处理的资料没有继续发送请求。",
      );
    } else
      report(
        row,
        "请求被拒绝。请核对本项最新状态后重新选择操作；本项仍保留选择。",
      );
  };
  const run = async (retry = false) => {
    const current = scope.current;
    if (
      !current ||
      props.active === false ||
      running.current ||
      (retry ? props.retryDisabled : props.disabled || pending)
    )
      return;
    const targets = selectionRows.filter((row) =>
      selection.selected.includes(row.materialVersionId),
    );
    if (!retry && !targets.length) return;
    running.current = true;
    setBusy(true);
    setNotice("");
    if (!retry) setResults({});
    const stillHere = () => !current.controller.signal.aborted;
    // Hiding retains dispatched operations, but cancels admission of new ones.
    // A quick return cannot revive preflight work from before the navigation.
    const admittedAt = activityEpoch.current;
    const sameScope = () =>
      latest.current.active !== false &&
      activityEpoch.current === admittedAt &&
      latest.current.selectionScope === selectionScope &&
      latest.current.action === action;
    const stillSelected = (row: Row) =>
      (latest.current.selectionRows ?? latest.current.rows).some(
        (item) => item.materialVersionId === row.materialVersionId,
      );
    try {
      if (retry && pending) {
        try {
          const result = await current.queue.retry();
          if (!stillHere()) return;
          finish(pending, result);
          setPending(null);
        } catch {
          if (stillHere()) {
            setPending(current.queue.hasPending ? pending : null);
            failed(pending);
          }
        }
        return;
      }
      const verified: Array<{ row: Row; view: MaterialLifecycleView }> = [];
      for (const row of targets) {
        if (!stillHere() || !sameScope()) return;
        if (!stillSelected(row)) continue;
        report(row, "正在核对材料状态…");
        try {
          // A rejected target must be explicitly read before any new operation.
          if (
            current.queue.rejectedOperations.some(
              (entry) => entry.materialVersionId === row.materialVersionId,
            )
          ) {
            const view = await current.queue.refreshRejected(
              row.materialVersionId,
            );
            if (!stillHere()) return;
            latest.current.onReconciled(view);
            report(row, "最新状态已核对，本次未重发。请再次选择批量操作。");
            continue;
          }
          const view = await current.client.lifecycle(row.materialVersionId);
          if (!stillHere()) return;
          if (
            action === "withdraw"
              ? view.state !== "active" ||
                !view.receiptIds.length ||
                view.affectedQuestionCount == null
              : view.state !== "withdrawn" || !view.canRestore
          ) {
            report(
              row,
              action === "withdraw"
                ? "没有可移入回收站的上传记录或关联题数尚未核对，未移入回收站。"
                : "当前不支持恢复，未发送请求。",
            );
            continue;
          }
          verified.push({ row, view });
          report(row, "状态已核对，等待确认。");
        } catch {
          if (stillHere())
            report(row, "材料状态读取失败，未发送请求；请重试。");
        }
      }
      if (!stillHere() || !sameScope() || !verified.length) return;
      const names = verified.map(({ row }) => row.name);
      const approved =
        action === "withdraw"
          ? await impact.ask({
              names,
              questions: verified.reduce(
                (n, { view }) => n + view.affectedQuestionCount!,
                0,
              ),
              warning: latest.current.getWithdrawWarning?.(),
            })
          : window.confirm(
              `确认恢复以下 ${verified.length} 份资料？\n${names.join("\n")}`,
            );
      if (!stillHere() || !sameScope()) return;
      if (!approved) {
        for (const { row } of verified) report(row, "已取消，未发送请求。");
        return;
      }
      for (const { row, view } of verified) {
        if (!stillHere()) return;
        if (!sameScope()) {
          setNotice("当前范围已变化，剩余项目未发送请求。请重新选择资料。");
          break;
        }
        if (
          action === "withdraw" &&
          !(await latest.current.onBeforeWithdraw(row.materialVersionId))
        ) {
          report(row, "未获当前内容离开确认，未发送请求。");
          continue;
        }
        if (!stillHere() || !sameScope()) break;
        if (!stillSelected(row)) {
          report(row, "此资料已离开筛选范围，未发送请求。");
          continue;
        }
        report(row, action === "withdraw" ? "正在移入回收站…" : "正在恢复…");
        try {
          const result = await current.queue.perform(action, {
            materialVersionId: row.materialVersionId,
            expectedRevision: view.revision,
          });
          if (!stillHere()) return;
          finish(row, result);
        } catch {
          if (!stillHere()) return;
          failed(row);
          if (current.queue.hasPending) break;
        }
      }
    } finally {
      running.current = false;
      if (stillHere()) {
        setBusy(false);
        // Keep the viewport anchored while making the result reachable by keyboard.
        resultElement.current?.focus({ preventScroll: true });
      }
    }
  };
  return (
    <>
      {impact.dialog}
      <details
        className="material-batch-management"
        hidden={rows.length === 0 && !locked}
        open={managing || locked}
        onToggle={(event) => setManaging(event.currentTarget.open)}
      >
        <DisclosureSummary
          onClick={(event) => {
            if (locked) event.preventDefault();
          }}
        >
          批量管理资料
          {selection.selected.length > 0
            ? ` · 已选 ${selection.selected.length} 份`
            : ""}
        </DisclosureSummary>
        <MaterialSelectionBar
          total={selectionRows.length}
          selected={selection.selected.length}
          disabled={locked || !!props.disabled}
          onAll={selection.selectAll}
          onClear={selection.clear}
        >
          <button
            type="button"
            disabled={locked || props.disabled || !selection.selected.length}
            onClick={() => void run()}
          >
            <ControlIcon icon={action === "withdraw" ? Trash2 : RotateCcw} />
            {action === "withdraw" ? "批量移入回收站" : "批量恢复"}
          </button>
        </MaterialSelectionBar>
      </details>
      <div
        ref={resultElement}
        tabIndex={-1}
        className="material-batch-results"
        role="group"
        aria-label="批量操作结果"
        aria-busy={busy}
      >
        {busy && <p role="status">正在逐项核对和处理，请稍候…</p>}
        {notice && <p role="status">{notice}</p>}
        {pending && (
          <p role="alert">
            {pending.name}：结果尚未确认，其他批量操作已暂停。
            <button
              type="button"
              disabled={busy || props.retryDisabled}
              onClick={() => void run(true)}
            >
              <ControlIcon icon={RefreshCw} />
              继续核对原批量操作
            </button>
          </p>
        )}
        {Object.keys(results).length > 0 && (
          <ul aria-live="polite">
            {Object.entries(results).map(([id, result]) => (
              <li key={id}>
                {result.name}：{result.message}
              </li>
            ))}
          </ul>
        )}
      </div>
      <StudioLedger className={props.className}>
        {rows.map((row) => (
          <li key={row.materialVersionId} className="material-batch-row">
            {(managing || locked) && (
              <MaterialSelectionCheckbox
                name={row.name}
                checked={selection.selected.includes(row.materialVersionId)}
                disabled={locked || !!props.disabled}
                onChange={() => selection.toggle(row.materialVersionId)}
              />
            )}
            <div className="material-batch-content">
              {props.children(row, locked || !!props.disabled)}
            </div>
          </li>
        ))}
      </StudioLedger>
    </>
  );
}
