"use client";
import { useEffect, useRef, useState } from "react";
import {
  createMaterialLifecycleClient,
  MaterialLifecycleMutationQueue,
} from "../../lib/materials/lifecycle-client";
import type { MaterialLifecycleView } from "../../lib/materials/lifecycle";
import { useRetainedOperation } from "../../hooks/use-retained-state";

function sourceScope(accountId: string, csrfToken: string) {
  const controller = new AbortController();
  const client = createMaterialLifecycleClient({
    accountId,
    csrfToken,
    signal: controller.signal,
  });
  return {
    client,
    controller,
    queue: new MaterialLifecycleMutationQueue(client),
  };
}
const dispose = (scope: ReturnType<typeof sourceScope>) =>
  scope.controller.abort();
export function RestorePracticeSource({
  accountId,
  csrfToken,
  materialVersionId,
  disabled,
  onRestore,
  onMaterial,
}: {
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
  disabled: boolean;
  onRestore: () => void;
  onMaterial?: (id: string) => void;
}) {
  const scope = useRetainedOperation(
    `learning:restore-source:${accountId}:${csrfToken}:${materialVersionId}`,
    () => sourceScope(accountId, csrfToken),
    dispose,
  );
  const [source, setSource] = useState<MaterialLifecycleView | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    void scope.client.lifecycle(materialVersionId).then(
      (view) => {
        if (live.current) setSource(view);
      },
      () => {
        if (live.current) setSource(null);
      },
    );
    return () => {
      live.current = false;
    };
  }, [scope, materialVersionId, live]);
  const restore = async () => {
    if (
      busy ||
      disabled ||
      (!scope.queue.hasPending &&
        (!source?.canRestore || source.state !== "withdrawn"))
    )
      return;
    setBusy(true);
    setError("");
    try {
      const result = scope.queue.hasPending
        ? await scope.queue.retry()
        : await scope.queue.perform("restore", {
            materialVersionId,
            expectedRevision: source!.revision,
          });
      if (!live.current || scope.controller.signal.aborted) return;
      setSource(result.lifecycle);
      if (result.lifecycle.state === "active") onRestore();
      else setError("资料状态已变化，请到课程资料的回收站查看。");
    } catch {
      if (live.current)
        setError(
          scope.queue.hasPending
            ? "资料恢复结果尚未确认，练习仍在回收站。"
            : "资料暂时无法恢复，练习仍在回收站。请前往课程资料核对。",
        );
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return (
    <div>
      {scope.queue.hasPending ||
      (source?.state === "withdrawn" &&
        source.canRestore &&
        !scope.queue.rejectedOperations.length) ? (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => void restore()}
        >
          {busy
            ? "正在恢复资料…"
            : scope.queue.hasPending
              ? "核对资料恢复并继续"
              : "同时恢复关联资料与练习"}
        </button>
      ) : source === undefined ? (
        <p role="status">正在查看原资料状态…</p>
      ) : (
        <p>请在课程资料的回收站核对原资料，再重新打开这份练习。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {onMaterial && source?.state === "active" && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => onMaterial(materialVersionId)}
        >
          查看关联资料
        </button>
      )}
    </div>
  );
}
