"use client";
import { useEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { z } from "zod";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import { CONTRACT_VERSION, uuid } from "../../lib/stage2-contracts";
import { confirmedSiteTask } from "../../lib/site-task-save";
import type { ReviewItem } from "../account/TodayCalendar";

const pendingSchema = z
  .object({
    itemId: z.string().min(1).max(512),
    materialVersionId: z.string().min(1).max(512),
    payload: z
      .object({
        contractVersion: z.literal(CONTRACT_VERSION),
        operationId: uuid,
        sessionId: uuid,
        answerId: uuid,
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        shortReviewId: uuid.optional(),
      })
      .strict(),
  })
  .strict();
type Pending = z.infer<typeof pendingSchema>;
// Report rows and the calendar may mount separate hooks in the same document.
const inFlightAccounts = new Set<string>();
const accountActivity = new Map<string, "saving" | "checking">();
function announceActivity(accountId: string, phase?: "saving" | "checking") {
  if (phase) accountActivity.set(accountId, phase);
  else accountActivity.delete(accountId);
  window.dispatchEvent(new Event("workbench-arrange-activity"));
}
export type ArrangeResult = "saved" | "not-sent" | "rejected" | "unknown";

async function operationId(
  accountId: string,
  item: Pick<ReviewItem, "sessionId" | "answerId">,
  date: string,
) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        `unnc-arrange-review-v1:${accountId}:${item.sessionId}:${item.answerId}:${date}`,
      ),
    ),
  );
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes.slice(0, 16)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
}
export function useArrangeReview({
  accountId,
  csrfToken,
  onSaved,
}: {
  accountId: string;
  csrfToken: string;
  onSaved: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false),
    [activeItemId, setActiveItemId] = useState<string | null>(null),
    [activeDate, setActiveDate] = useState<string | null>(null),
    [error, setError] = useState("");
  const [activity, setActivity] = useState<"saving" | "checking" | null>(
    () => accountActivity.get(accountId) ?? null,
  );
  const [verification, setVerification] = useState<"unknown" | "absent">(
    "unknown",
  );
  const [pendingState, setPendingState] = useState<{
    owner: string;
    row: Pending | null;
  }>({ owner: accountId, row: null });
  const pendingRef = useRef<Pending | null>(null);
  const storageFailed = useRef(false);
  const key = `review-arrange-pending:v1:${accountId}`;
  const loaded = useRef(false);
  const scope = useRef(accountId);
  const previousActivity = useRef(accountActivity.get(accountId) ?? null);
  function load(force = false) {
    if (scope.current !== accountId) {
      request.current?.abort();
      request.current = null;
      scope.current = accountId;
      loaded.current = false;
      pendingRef.current = null;
      storageFailed.current = false;
      setBusy(false);
      setActiveItemId(null);
      setActiveDate(null);
      setError("");
    }
    if (loaded.current && !force) return;
    loaded.current = true;
    try {
      const recoveringStorage = storageFailed.current;
      const raw = sessionStorage.getItem(key);
      if (raw !== null) {
        const row = pendingSchema.parse(JSON.parse(raw));
        if (!validDate(row.payload.date)) throw Error();
        pendingRef.current = row;
        setPendingState({ owner: accountId, row });
      } else {
        const hadPending = pendingRef.current !== null;
        pendingRef.current = null;
        setPendingState({ owner: accountId, row: null });
        if (hadPending) {
          setError("");
          setVerification("unknown");
        }
      }
      storageFailed.current = false;
      if (recoveringStorage) setError("");
    } catch {
      storageFailed.current = true;
      setError(
        "待确认安排的本地记录不可读取，请勿重复安排，先核对浏览器存储。",
      );
    }
  }
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        load(true);
        if (pendingRef.current && !inFlightAccounts.has(accountId))
          void verify(pendingRef.current);
      }
    });
    const refresh = () => load(true);
    const refreshActivity = () => {
      const next = accountActivity.get(accountId) ?? null;
      const wasSaving = previousActivity.current === "saving";
      previousActivity.current = next;
      setActivity(next);
      if (wasSaving && !next && pendingRef.current)
        queueMicrotask(() => {
          if (active && pendingRef.current) void verify(pendingRef.current);
        });
    };
    window.addEventListener("workbench-arrange-pending", refresh);
    window.addEventListener("workbench-arrange-activity", refreshActivity);
    return () => {
      active = false;
      window.removeEventListener("workbench-arrange-pending", refresh);
      window.removeEventListener("workbench-arrange-activity", refreshActivity);
      request.current?.abort();
    };
  }, [accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  function persist(row: Pending | null, expected?: Pending) {
    try {
      if (row) sessionStorage.setItem(key, JSON.stringify(row));
      else if (
        !expected ||
        sessionStorage.getItem(key) === JSON.stringify(expected)
      )
        sessionStorage.removeItem(key);
      else {
        load(true);
        return true;
      }
      pendingRef.current = row;
      setPendingState({ owner: accountId, row });
      window.dispatchEvent(new Event("workbench-arrange-pending"));
      return true;
    } catch {
      storageFailed.current = true;
      setError("无法保存待确认安排，请检查浏览器存储后再试。");
      return false;
    }
  }
  function confirmed(row: Pending, status: number, value: unknown) {
    const task = confirmedSiteTask(
      status,
      value,
      { opId: row.payload.operationId, kind: "create", patch: {} },
      { acceptLaterTask: true },
    );
    const committed =
      (value as { committedTask?: typeof task } | null)?.committedTask ?? task;
    return task &&
      committed &&
      committed.reviewLink?.sessionId === row.payload.sessionId &&
      committed.reviewLink?.answerId === row.payload.answerId &&
      committed.due === row.payload.date &&
      committed.reviewLink?.materialVersionId === row.materialVersionId
      ? task
      : null;
  }
  function acceptReceipt(
    row: Pending,
    status: number,
    value: unknown,
    signal: AbortSignal,
  ): ArrangeResult {
    const task = confirmed(row, status, value);
    if (!task) throw Error();
    if (signal.aborted || !persist(null, row)) return "unknown";
    const committed =
      (value as { committedTask?: typeof task }).committedTask ?? task;
    // A concurrent ordinary or different short arrangement can share the
    // same answer and date. Its valid receipt resolves uncertainty but does
    // not confirm this group, nor may we overwrite subsequent edits.
    const changed =
      committed.reviewLink?.shortReviewId !== row.payload.shortReviewId ||
      (row.payload.shortReviewId !== undefined &&
        (task.reviewLink?.shortReviewId !== row.payload.shortReviewId ||
          task.reviewLink?.sessionId !== row.payload.sessionId ||
          task.reviewLink?.answerId !== row.payload.answerId ||
          task.due !== row.payload.date ||
          task.completed ||
          task.archived));
    try {
      onSaved();
    } catch {
      setError("安排已确认，请刷新任务列表查看最新状态。");
    }
    if (changed) {
      setError("这道题已有其他安排或已调整，请核对最新日程。未继续添加。");
      return "rejected";
    }
    return "saved";
  }
  async function readReceipt(row: Pending, signal: AbortSignal) {
    const { operationId, sessionId, answerId, date } = row.payload;
    const query = new URLSearchParams({
      operationId,
      sessionId,
      answerId,
      date,
    });
    const response = await fetch(
      `/api/local/v2/learning/review-arrangement-receipt?${query}`,
      { credentials: "same-origin", cache: "no-store", signal },
    );
    return { response, value: await boundedLearningJson(response) };
  }
  // An absent receipt alone never ends an uncertain operation. Another tab
  // can win the same answer on another date. Require both the exact active
  // assignment and that other operation's independently verified receipt.
  async function otherArrangement(row: Pending, signal: AbortSignal) {
    const { sessionId, answerId } = row.payload;
    const query = new URLSearchParams({ sessionId, answerId });
    const response = await fetch(
      `/api/local/v2/learning/review-result?${query}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      },
    );
    if (!response.ok) return;
    const result = z
      .object({
        result: z.object({
          state: z.literal("ready"),
          scheduled: z.literal(true),
          scheduledDate: z.string().refine(validDate),
          taskId: z.string(),
        }),
      })
      .safeParse(await boundedLearningJson(response));
    if (!result.success) return;
    const { scheduledDate: date, taskId } = result.data.result;
    if (date === row.payload.date) return;
    const id = await operationId(accountId, row.payload, date);
    if (taskId !== "site_" + id) return;
    const other = {
      ...row,
      payload: { ...row.payload, operationId: id, date },
    };
    const receipt = await readReceipt(other, signal);
    const task = confirmed(other, receipt.response.status, receipt.value);
    if (
      task &&
      !task.completed &&
      !task.archived &&
      task.due === date &&
      task.reviewLink?.sessionId === sessionId &&
      task.reviewLink?.answerId === answerId &&
      task.reviewLink?.materialVersionId === row.materialVersionId
    )
      return date;
  }
  async function verify(row: Pending): Promise<ArrangeResult> {
    if (request.current || inFlightAccounts.has(accountId)) return "not-sent";
    inFlightAccounts.add(accountId);
    announceActivity(accountId, "checking");
    const controller = new AbortController();
    request.current = controller;
    beginPending(() => {
      setBusy(true);
      setActiveItemId(row.itemId);
      setActiveDate(row.payload.date);
      setError("");
    });
    setVerification("unknown");
    let identified = false;
    try {
      const identity = await fetch("/api/local/v2/me", {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(25000),
        ]),
      });
      const body = await boundedLearningJson(identity);
      const verified = z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          kind: z.literal("account"),
          accountId: uuid,
          dataOwner: uuid,
        })
        .passthrough()
        .safeParse(body);
      if (
        !identity.ok ||
        !verified.success ||
        verified.data.accountId !== accountId ||
        verified.data.dataOwner !== accountId
      ) {
        if (identity.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        throw Error();
      }
      identified = true;
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(30000),
      ]);
      const { response, value } = await readReceipt(row, signal);
      if (
        response.ok &&
        z
          .object({ saved: z.literal(false) })
          .strict()
          .safeParse(value).success
      ) {
        const date = await otherArrangement(row, signal).catch(() => undefined);
        if (controller.signal.aborted) return "unknown";
        if (date) {
          if (!persist(null, row)) return "unknown";
          setError(`这道题已在另一处安排到 ${date}，无需重复添加。`);
          try {
            onSaved();
          } catch {
            setError(`这道题已安排到 ${date}，请刷新查看最新任务。`);
          }
          return "rejected";
        }
        setVerification("absent");
        setError(
          "还没查到这次安排，可能仍在保存。可稍后再核对，或按原日期重试。",
        );
        return "unknown";
      }
      return acceptReceipt(row, response.status, value, controller.signal);
    } catch {
      if (!controller.signal.aborted)
        setError(
          identified
            ? "暂时无法核对原安排，记录已保留；请稍后重试或查看任务中心。"
            : "请登录原账号后核对复习安排；原记录已保留。",
        );
      return "unknown";
    } finally {
      inFlightAccounts.delete(accountId);
      announceActivity(accountId);
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) {
          setBusy(false);
          setActiveItemId(null);
          setActiveDate(null);
        }
      }
    }
  }
  async function send(row: Pending, retry: boolean): Promise<ArrangeResult> {
    if (request.current || inFlightAccounts.has(accountId)) return "not-sent";
    inFlightAccounts.add(accountId);
    announceActivity(accountId, "saving");
    const controller = new AbortController();
    request.current = controller;
    beginPending(() => {
      setBusy(true);
      setActiveItemId(row.itemId);
      setActiveDate(row.payload.date);
      setError("");
    });
    let sent = false;
    let checkAfter = false;
    try {
      {
        const identity = await fetch("/api/local/v2/me", {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(25000),
          ]),
        });
        const body = await boundedLearningJson(identity);
        const verified = z
          .object({
            contractVersion: z.literal(CONTRACT_VERSION),
            kind: z.literal("account"),
            accountId: uuid,
            dataOwner: uuid,
          })
          .passthrough()
          .safeParse(body);
        if (
          !identity.ok ||
          !verified.success ||
          verified.data.accountId !== accountId ||
          verified.data.dataOwner !== accountId
        ) {
          if (identity.status === 401)
            window.dispatchEvent(new Event("workbench-auth-expired"));
          throw Error("请重新登录原账号后核对原安排。");
        }
      }
      sent = true;
      const response = await fetch("/api/local/v2/learning/arrange-review", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify(row.payload),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      });
      const value = await boundedLearningJson(response);
      const denial = z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          error: z
            .object({
              code: z.enum([
                "AUTH_REQUIRED",
                "FORBIDDEN",
                "INVALID_INPUT",
                "REVISION_CONFLICT",
                "IDEMPOTENCY_CONFLICT",
                "NOT_FOUND",
              ]),
              retryable: z.literal(false),
              requestId: uuid,
            })
            .strict(),
        })
        .strict()
        .safeParse(value);
      const statuses: Record<string, number[]> = {
        AUTH_REQUIRED: [401],
        FORBIDDEN: [403],
        INVALID_INPUT: [400, 422],
        REVISION_CONFLICT: [409],
        IDEMPOTENCY_CONFLICT: [409],
        NOT_FOUND: [404],
      };
      if (
        !retry &&
        denial.success &&
        statuses[denial.data.error.code].includes(response.status)
      ) {
        if (response.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        if (!persist(null, row)) return "unknown";
        setError("此次安排未保存，请核对资料和日期后重试。");
        return "rejected";
      }
      if (response.status === 401)
        window.dispatchEvent(new Event("workbench-auth-expired"));
      return acceptReceipt(row, response.status, value, controller.signal);
    } catch {
      if (!retry && !sent && !controller.signal.aborted && persist(null, row)) {
        setError("未发送安排，请登录当前账号后重试。");
        return "not-sent";
      }
      if (!controller.signal.aborted)
        setError(
          retry && !sent
            ? "请重新登录原账号后核对原安排。"
            : "尚未确认安排，请核对原操作或在任务中心查看。",
        );
      checkAfter = sent && !controller.signal.aborted;
      return "unknown";
    } finally {
      inFlightAccounts.delete(accountId);
      announceActivity(accountId);
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) {
          setBusy(false);
          if (!checkAfter) {
            setActiveItemId(null);
            setActiveDate(null);
          }
        }
      }
      if (checkAfter)
        queueMicrotask(() => {
          if (!controller.signal.aborted) void verify(row);
        });
    }
  }
  async function arrange(
    item: Pick<
      ReviewItem,
      "id" | "materialVersionId" | "sessionId" | "answerId"
    >,
    date: string,
    shortReviewId?: string,
  ): Promise<ArrangeResult> {
    load();
    if (!validDate(date)) {
      setError("请选择有效日期。");
      return "not-sent";
    }
    if (request.current || pendingRef.current || storageFailed.current) {
      setError("请先核对上次待确认安排。");
      return "not-sent";
    }
    // Lock before hashing so rapid clicks cannot start a second operation.
    const lock = new AbortController();
    request.current = lock;
    beginPending(() => {
      setBusy(true);
      setActiveItemId(item.id);
      setActiveDate(date);
      setError("");
    });
    let opId: string;
    try {
      opId = await operationId(accountId, item, date);
    } catch {
      request.current = null;
      setBusy(false);
      setActiveItemId(null);
      setActiveDate(null);
      setError("无法准备安排，请重试。");
      return "not-sent";
    }
    if (lock.signal.aborted) {
      request.current = null;
      setBusy(false);
      setActiveItemId(null);
      setActiveDate(null);
      return "not-sent";
    }
    const row: Pending = {
      itemId: item.id,
      materialVersionId: item.materialVersionId,
      payload: {
        contractVersion: CONTRACT_VERSION,
        operationId: opId,
        sessionId: item.sessionId,
        answerId: item.answerId,
        date,
        ...(shortReviewId ? { shortReviewId } : {}),
      },
    };
    // Another mounted entry point may have prepared an operation while the digest ran.
    load(true);
    const valid = pendingSchema.safeParse(row);
    if (
      !valid.success ||
      pendingRef.current ||
      storageFailed.current ||
      !persist(row)
    ) {
      request.current = null;
      setBusy(false);
      setActiveItemId(null);
      setActiveDate(null);
      return "not-sent";
    }
    request.current = null;
    return send(row, false);
  }
  const retry = async () => {
    load();
    return pendingRef.current
      ? verify(pendingRef.current)
      : ("not-sent" as ArrangeResult);
  };
  const retryOriginal = async () => {
    load();
    return pendingRef.current && verification === "absent"
      ? send(pendingRef.current, true)
      : ("not-sent" as ArrangeResult);
  };
  return {
    arrange,
    retry,
    retryOriginal,
    verification,
    activity,
    pending: pendingState.owner === accountId ? pendingState.row : null,
    busy: busy || activity !== null,
    pendingItemId:
      busy || activity !== null
        ? (activeItemId ??
          (pendingState.owner === accountId
            ? pendingState.row?.itemId
            : null) ??
          null)
        : null,
    pendingDate:
      busy || activity !== null
        ? (activeDate ??
          (pendingState.owner === accountId
            ? pendingState.row?.payload.date
            : null) ??
          null)
        : null,
    error,
  };
}
