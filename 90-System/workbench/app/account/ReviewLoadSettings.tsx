"use client";

import { useEffect, useRef, useState } from "react";
import { beginPending } from "@/hooks/use-action-pending";
import { ActionPendingLabel } from "@/components/action-control";
import { actionPendingProps } from "@/lib/action-feedback";
import { z } from "zod";
import { boundedLearningJson } from "@/lib/learning/response-capacity";
import { requestHash } from "@/lib/intake/primitives";
import "./review-load-settings.css";

const preferencesSchema = z.object({
  revision: z.string().uuid().nullable(),
  maxItems: z.number().int().min(1).max(50),
  maxMinutes: z.number().int().min(5).max(120),
});
const pendingSchema = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    operationId: z.string().uuid(),
    expectedRevision: z.string().uuid().nullable(),
    maxItems: z.number().int().min(1).max(50),
    maxMinutes: z.number().int().min(5).max(120),
  })
  .strict();
type Preferences = z.infer<typeof preferencesSchema>;
type Pending = z.infer<typeof pendingSchema>;
const draftSchema = z
  .object({ items: z.string().max(32), minutes: z.string().max(32) })
  .strict();

export function ReviewLoadSettings(props: {
  accountId: string;
  csrfToken: string;
  onSaved: () => void;
}) {
  return (
    <OwnedReviewLoadSettings
      key={JSON.stringify([props.accountId, props.csrfToken])}
      {...props}
    />
  );
}

function OwnedReviewLoadSettings({
  accountId,
  csrfToken,
  onSaved,
}: {
  accountId: string;
  csrfToken: string;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<Preferences | null>(null);
  const [items, setItems] = useState("10");
  const [minutes, setMinutes] = useState("25");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [draftState, setDraftState] = useState<
    "none" | "saved" | "unavailable"
  >("none");
  const preserveDraft = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const key = `learning:review-preferences:v1:${accountId}`;
  const draftKey = `learning:review-preferences-draft:v1:${accountId}`;
  function retainDraft(nextItems: string, nextMinutes: string) {
    try {
      draftSchema.parse({ items: nextItems, minutes: nextMinutes });
      window.sessionStorage.setItem(
        draftKey,
        JSON.stringify({ items: nextItems, minutes: nextMinutes }),
      );
      setDraftState("saved");
    } catch {
      try {
        window.sessionStorage.removeItem(draftKey);
      } catch {
        /* The warning also covers an older retained draft. */
      }
      setDraftState("unavailable");
    }
  }
  function clearDraft() {
    try {
      window.sessionStorage.removeItem(draftKey);
      setDraftState("none");
      return true;
    } catch {
      setDraftState("unavailable");
      return false;
    }
  }
  useEffect(() => {
    const abort = new AbortController();
    void fetch("/api/local/v2/learning/review-preferences", {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const value = z
          .object({ preferences: preferencesSchema })
          .parse(await boundedLearningJson(response)).preferences;
        if (abort.signal.aborted) return;
        const raw = window.localStorage.getItem(key);
        const stored = raw ? pendingSchema.parse(JSON.parse(raw)) : null;
        let draft: { items: string; minutes: string } | null = null;
        let draftUnavailable = false;
        let rawDraft: string | null = null;
        try {
          rawDraft = window.sessionStorage.getItem(draftKey);
          if (rawDraft) {
            const parsed = draftSchema.safeParse(JSON.parse(rawDraft));
            if (parsed.success) draft = parsed.data;
            else draftUnavailable = true;
          }
        } catch {
          draftUnavailable = true;
        }
        if (
          draft &&
          !stored &&
          !preserveDraft.current &&
          Number(draft.items) === value.maxItems &&
          Number(draft.minutes) === value.maxMinutes
        ) {
          try {
            if (
              !abort.signal.aborted &&
              window.sessionStorage.getItem(draftKey) === rawDraft
            )
              window.sessionStorage.removeItem(draftKey);
            draft = null;
          } catch {
            draftUnavailable = true;
            draft = null;
          }
        }
        if (!abort.signal.aborted) {
          setValues(value);
          if (!preserveDraft.current) {
            setItems(
              draft?.items ?? String(stored?.maxItems ?? value.maxItems),
            );
            setMinutes(
              draft?.minutes ?? String(stored?.maxMinutes ?? value.maxMinutes),
            );
            setDraftState(
              draftUnavailable ? "unavailable" : draft ? "saved" : "none",
            );
          } else {
            preserveDraft.current = false;
            setNeedsRefresh(false);
            setRefreshed(true);
          }
          setPending(stored);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("复习设置读取失败，请稍后重试。");
      })
      .finally(() => {
        if (!abort.signal.aborted) setRefreshing(false);
      });
    return () => {
      abort.abort();
      controller.current?.abort();
    };
  }, [accountId, key, draftKey, reload]);
  async function save() {
    if (controller.current || !values || needsRefresh || refreshing) return;
    if (
      !pending &&
      (!Number.isInteger(Number(items)) ||
        Number(items) < 1 ||
        Number(items) > 50 ||
        !Number.isInteger(Number(minutes)) ||
        Number(minutes) < 5 ||
        Number(minutes) > 120)
    ) {
      setError("请填写 1–50 题和 5–120 分钟。");
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    beginPending(() => {
      setBusy(true);
      setError("");
      setRefreshed(false);
    });
    try {
      if (!navigator.locks || !window.localStorage) throw Error("STORAGE");
      await navigator.locks.request(
        key,
        { mode: "exclusive", signal: abort.signal },
        async () => {
          const raw = window.localStorage.getItem(key);
          const operation = raw
            ? pendingSchema.parse(JSON.parse(raw))
            : (pending ??
              pendingSchema.parse({
                contractVersion: "unnc-stage2-v1",
                operationId: crypto.randomUUID(),
                expectedRevision: values.revision,
                maxItems: Number(items),
                maxMinutes: Number(minutes),
              }));
          if (raw && pending?.operationId !== operation.operationId) {
            setPending(operation);
            throw Error("OTHER_PENDING");
          }
          if (!raw) {
            window.localStorage.setItem(key, JSON.stringify(operation));
            if (window.localStorage.getItem(key) !== JSON.stringify(operation))
              throw Error("STORAGE");
          }
          setPending(operation);
          const response = await fetch(
            "/api/local/v2/learning/review-preferences",
            {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": csrfToken,
              },
              body: JSON.stringify(operation),
              signal: AbortSignal.any([
                abort.signal,
                AbortSignal.timeout(30000),
              ]),
            },
          );
          if (response.status === 409) {
            const failure = z
              .object({ error: z.object({ code: z.string() }) })
              .safeParse(await boundedLearningJson(response));
            if (
              failure.success &&
              failure.data.error.code === "REVISION_CONFLICT"
            ) {
              window.localStorage.removeItem(key);
              setPending(null);
              setNeedsRefresh(true);
              throw Error("CONFLICT");
            }
            throw Error();
          }
          if (!response.ok) throw Error();
          const value = z
            .object({
              preferences: preferencesSchema,
              receipt: z.object({
                status: z.literal("saved"),
                operationId: z.string().uuid(),
                revision: z.string().uuid(),
                requestHash: z.string().regex(/^[a-f0-9]{64}$/),
                preferences: preferencesSchema,
              }),
            })
            .parse(await boundedLearningJson(response));
          if (
            value.receipt.operationId !== operation.operationId ||
            value.receipt.requestHash !==
              (await requestHash({
                operationId: operation.operationId,
                expectedRevision: operation.expectedRevision,
                maxItems: operation.maxItems,
                maxMinutes: operation.maxMinutes,
              })) ||
            value.receipt.preferences.revision !== value.receipt.revision ||
            value.receipt.preferences.maxItems !== operation.maxItems ||
            value.receipt.preferences.maxMinutes !== operation.maxMinutes
          )
            throw Error();
          window.localStorage.removeItem(key);
          setPending(null);
          setValues(value.preferences);
          if (
            Number(items) === operation.maxItems &&
            Number(minutes) === operation.maxMinutes
          ) {
            setItems(String(value.preferences.maxItems));
            setMinutes(String(value.preferences.maxMinutes));
            if (!clearDraft())
              setError(
                "设置已保存，但旧的暂存输入无法清除。重新进入时请核对数值。",
              );
          } else {
            setError("上次设置已确认；你输入的修改尚未保存。");
          }
          onSaved();
        },
      );
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "CONFLICT"
            ? "设置已在别处更新。请读取最新设置，你的输入会保留。"
            : cause instanceof Error && cause.message === "OTHER_PENDING"
              ? "另有未确认的设置，请先确认；你输入的修改会保留。"
              : cause instanceof Error && cause.message === "STORAGE"
                ? "当前浏览器无法安全保存设置，请使用支持本地存储及跨标签锁的浏览器。"
                : "尚未确认保存结果，请重试原设置。",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        if (!abort.signal.aborted) setBusy(false);
      }
    }
  }
  return (
    <details className="review-load-settings">
      <summary>每日复习上限</summary>
      {values ? (
        <div>
          <p>
            设置每天复习的题数和时间上限。按每题约 2.5
            分钟估算，超出的建议会顺延。
          </p>
          <label>
            每天最多题数{" "}
            <input
              type="number"
              min="1"
              max="50"
              value={items}
              disabled={busy || !!pending}
              onChange={(e) => {
                setItems(e.target.value);
                retainDraft(e.target.value, minutes);
              }}
            />
          </label>{" "}
          <label>
            每天最多分钟{" "}
            <input
              type="number"
              min="5"
              max="120"
              value={minutes}
              disabled={busy || !!pending}
              onChange={(e) => {
                setMinutes(e.target.value);
                retainDraft(items, e.target.value);
              }}
            />
          </label>{" "}
          {draftState !== "none" && (
            <p role="status">
              {draftState === "saved"
                ? "尚未保存，可继续调整后一起保存。"
                : "浏览器无法暂存或清除输入；离开页面可能丢失，重新进入时也可能显示旧输入。请先保存并核对。"}
            </p>
          )}
          {pending && (
            <p role="status">
              待确认的设置：每天最多 {pending.maxItems} 题、{pending.maxMinutes}{" "}
              分钟。
            </p>
          )}
          {draftState !== "none" && !pending && !busy && !needsRefresh && (
            <button
              type="button"
              onClick={() => {
                if (clearDraft()) {
                  setItems(String(values.maxItems));
                  setMinutes(String(values.maxMinutes));
                } else setError("未能清除暂存输入，请稍后重试。");
              }}
            >
              放弃未保存的修改
            </button>
          )}
          {needsRefresh && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                preserveDraft.current = true;
                setRefreshing(true);
                setError("");
                setReload((value) => value + 1);
              }}
            >
              {refreshing ? "正在读取…" : "读取最新设置"}
            </button>
          )}
          {refreshed && (
            <p role="status">
              当前已保存：每天最多 {values.maxItems} 题、{values.maxMinutes}{" "}
              分钟。你的输入未保存，可检查后再次保存。
            </p>
          )}
          <button
            type="button"
            disabled={busy || needsRefresh || refreshing}
            {...actionPendingProps(busy)}
            onClick={() => void save()}
          >
            <ActionPendingLabel
              pending={busy}
              pendingLabel="保存中…"
            >
              {pending ? "确认上次保存" : "保存设置"}
            </ActionPendingLabel>
          </button>
        </div>
      ) : error ? (
        <button
          type="button"
          onClick={() => {
            setError("");
            setReload((value) => value + 1);
          }}
        >
          重试读取设置
        </button>
      ) : (
        <p>正在读取设置…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
