"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { uuid } from "../lib/stage2-contracts";
import type {
  MaterialLifecycleMutation,
  MaterialLifecycleView,
} from "../lib/materials/lifecycle";
import {
  createMaterialLifecycleClient,
  MaterialLifecycleMutationQueue,
} from "../lib/materials/lifecycle-client";
import type { MaterialWithdrawResult } from "../app/materials/MaterialLifecyclePanel";

type Entry = {
  id: string;
  phase: "sending" | "unknown" | "failed" | "confirmed";
  message: string;
  operation: { action: "withdraw"; input: MaterialLifecycleMutation } | null;
};
type Transaction = {
  client: ReturnType<typeof createMaterialLifecycleClient>;
  queue: MaterialLifecycleMutationQueue;
  running: boolean;
  signal: AbortSignal;
};
function retained(key: string): Record<string, Entry> {
  if (typeof window === "undefined") return {};
  try {
    const values = JSON.parse(sessionStorage.getItem(key) || "[]");
    if (!Array.isArray(values) || values.length > 1000) return {};
    return Object.fromEntries(
      values
        .filter(
          (item) =>
            uuid.safeParse(item.id).success &&
            ["sending", "unknown", "failed", "confirmed"].includes(
              item.phase,
            ) &&
            (item.operation === null ||
              (item.operation?.action === "withdraw" &&
                uuid.safeParse(item.operation.input?.operationId).success &&
                item.operation.input.materialVersionId === item.id &&
                (item.operation.input.expectedRevision === null ||
                  uuid.safeParse(item.operation.input.expectedRevision)
                    .success))),
        )
        .map((item) => [
          item.id,
          {
            ...item,
            phase: item.phase === "sending" ? "unknown" : item.phase,
            message:
              item.phase === "failed"
                ? "未能移入回收站，资料已保留。"
                : item.phase === "confirmed"
                  ? "资料已移入回收站。"
                  : "上次移入回收站的结果待确认。",
          },
        ]),
    );
  } catch {
    return {};
  }
}
// Owns each original operation beyond the lifetime of its action card. Only ids
// and revisions survive a refresh; restored entries issue reads, never writes.
export function useMaterialWithdrawals({
  accountId,
  csrfToken,
  onConfirmed,
  onRestored,
}: {
  accountId: string;
  csrfToken: string;
  onConfirmed: (view: MaterialLifecycleView) => void;
  onRestored?: (id: string) => void;
}) {
  const key = `material-withdrawals:${accountId}`;
  const [entries, setEntries] = useState<Record<string, Entry>>(() =>
    retained(key),
  );
  const ledger = useRef(entries);
  const transactions = useRef(new Map<string, Transaction>());
  const scope = useRef({ controller: new AbortController() });
  const confirmed = useRef(onConfirmed);
  const restored = useRef(onRestored);
  useLayoutEffect(() => {
    confirmed.current = onConfirmed;
    restored.current = onRestored;
  }, [onConfirmed, onRestored]);
  const put = (entry: Entry) => {
    if (scope.current.controller.signal.aborted) return;
    ledger.current = { ...ledger.current, [entry.id]: entry };
    setEntries(ledger.current);
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify(Object.values(ledger.current)),
      );
    } catch {}
  };
  const transaction = (entry: Entry): Transaction => {
    const existing = transactions.current.get(entry.id);
    if (existing) return existing;
    const client = createMaterialLifecycleClient({
      accountId,
      csrfToken,
      signal: scope.current.controller.signal,
    });
    const result = {
      client,
      queue: new MaterialLifecycleMutationQueue(
        client,
        entry.operation ?? undefined,
      ),
      running: false,
      signal: scope.current.controller.signal,
    };
    transactions.current.set(entry.id, result);
    return result;
  };
  const readOutcome = async (entry: Entry, tx: Transaction) => {
    const expected = ledger.current[entry.id];
    try {
      const view = tx.queue.rejectedOperations.some(
        (item) => item.materialVersionId === entry.id,
      )
        ? await tx.queue.refreshRejected(entry.id)
        : await tx.client.lifecycle(entry.id);
      if (tx.signal.aborted || ledger.current[entry.id] !== expected) return;
      if (tx.queue.hasPending) {
        put({
          ...entry,
          phase: "unknown",
          message:
            view.state === "withdrawn"
              ? "资料已不在列表中，移入回收站的结果仍待确认。"
              : "移入回收站的结果待确认，原资料仍保留。",
        });
      } else if (view.state === "withdrawn") {
        put({
          ...entry,
          phase: "confirmed",
          operation: null,
          message: "资料当前已在回收站。",
        });
        confirmed.current(view);
      } else {
        put({
          ...entry,
          phase: "failed",
          operation: null,
          message:
            entry.phase === "confirmed"
              ? "资料已恢复到列表。"
              : "未能移入回收站，资料已保留。",
        });
        restored.current?.(entry.id);
      }
    } catch {
      if (tx.signal.aborted || ledger.current[entry.id] !== expected) return;
      put({
        ...entry,
        phase: "unknown",
        message: "移入回收站的结果待确认，可继续处理其他资料。",
      });
    }
  };
  const run = async (
    entry: Entry,
    tx: Transaction,
    material?: MaterialLifecycleView,
  ): Promise<MaterialWithdrawResult> => {
    if (tx.running) throw Error("DELETE_IN_PROGRESS");
    tx.running = true;
    try {
      const request = material
        ? tx.queue.perform("withdraw", {
            materialVersionId: material.materialVersionId,
            expectedRevision: material.revision,
          })
        : tx.queue.retry();
      const operation = tx.queue.pendingOperation;
      const sending: Entry = {
        ...entry,
        operation:
          operation?.action === "withdraw"
            ? { action: "withdraw", input: operation.input }
            : null,
        phase: "sending",
        message: "正在移入回收站…",
      };
      put(sending);
      const result = await request;
      if (!tx.signal.aborted) {
        put({
          ...sending,
          operation: null,
          phase:
            result.lifecycle.state === "withdrawn" ? "confirmed" : "failed",
          message:
            result.lifecycle.state === "withdrawn"
              ? "资料已移入回收站。"
              : "资料当前已恢复，仍保留在列表中。",
        });
        confirmed.current(result.lifecycle);
        if (result.lifecycle.state === "active") restored.current?.(entry.id);
      }
      return result;
    } catch (error) {
      if (tx.signal.aborted) throw error;
      const operation = tx.queue.pendingOperation;
      const uncertain: Entry = {
        ...entry,
        operation:
          operation?.action === "withdraw"
            ? { action: "withdraw", input: operation.input }
            : null,
        phase: "unknown",
        message: "移入回收站的结果待确认。",
      };
      put({
        ...uncertain,
        phase: "sending",
        message: "正在读取移入回收站的结果…",
      });
      await readOutcome(uncertain, tx);
      throw error;
    } finally {
      tx.running = false;
    }
  };
  useEffect(() => {
    if (scope.current.controller.signal.aborted) {
      scope.current.controller = new AbortController();
      transactions.current.clear();
    }
    const controller = scope.current.controller;
    for (const entry of Object.values(ledger.current)) {
      if (entry.phase === "failed") continue;
      const tx = transaction(entry);
      tx.running = true;
      if (entry.phase !== "confirmed")
        put({
          ...entry,
          phase: "sending",
          message: "正在读取移入回收站的结果…",
        });
      void readOutcome(entry, tx).finally(() => {
        tx.running = false;
      });
    }
    return () => controller.abort();
    // This owner is identity-bound by WorkspaceSession's account/grant key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    reconcile(view: MaterialLifecycleView) {
      const entry = ledger.current[view.materialVersionId];
      if (entry?.phase !== "confirmed" || view.state !== "active") return;
      const next = { ...ledger.current };
      delete next[view.materialVersionId];
      ledger.current = next;
      setEntries(next);
      transactions.current.delete(view.materialVersionId);
      try {
        sessionStorage.setItem(key, JSON.stringify(Object.values(next)));
      } catch {}
    },
    entries: Object.values(entries),
    hiddenIds: new Set(
      Object.values(entries)
        .filter((entry) => entry.phase !== "failed")
        .map((entry) => entry.id),
    ),
    async withdraw(material: MaterialLifecycleView) {
      const previous = ledger.current[material.materialVersionId];
      if (previous && previous.phase !== "failed")
        throw Error("DELETE_IN_PROGRESS");
      const entry: Entry = {
        id: material.materialVersionId,
        phase: "sending",
        message: "正在移入回收站…",
        operation: null,
      };
      transactions.current.delete(entry.id);
      put(entry);
      return run(entry, transaction(entry), material);
    },
    async retry(id: string) {
      const entry = ledger.current[id];
      if (!entry) return;
      const tx = transaction(entry);
      if (tx.running) return;
      // Only an explicit retry may replay the exact retained operation. Mount
      // and background reconciliation remain read-only.
      if (tx.queue.hasPending) {
        try {
          await run(entry, tx);
        } catch {
          /* run retains the original uncertain operation. */
        }
        return;
      }
      tx.running = true;
      put({ ...entry, phase: "sending", message: "正在读取移入回收站的结果…" });
      try {
        await readOutcome(entry, tx);
      } finally {
        tx.running = false;
      }
    },
  };
}
