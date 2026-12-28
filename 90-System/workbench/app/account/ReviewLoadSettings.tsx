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
  const [otherPending, setOtherPending] = useState<Pending | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [draftState, setDraftState] = useState<
    "none" | "saved" | "unavailable"
  >("none");
  const [brokenRecord, setBrokenRecord] = useState<string | null>(null);
  const preserveDraft = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const key = `learning:review-preferences:v1:${accountId}`;
  const draftKey = `learning:review-preferences-draft:v1:${accountId}`;
  // Other tabs announce changes only. Read the scoped journal and server
  // directly, preserving this tab's input and any uncertain operation ID.
  useEffect(() => {
    const sync = (settled: boolean) => {
      try {
        const raw = window.localStorage.getItem(key);
        setOtherPending(raw ? pendingSchema.parse(JSON.parse(raw)) : null);
      } catch {
        setError("无法读取另一页的复习设置，请重新核对。");
      }
      if (settled && !controller.current) {
        // A different tab may have resolved a pending operation we loaded
        // on mount. Keep retries disabled until the server read succeeds.
        preserveDraft.current = draftState !== "none";
        setNeedsRefresh(true);
        setRefreshing(true);
        setReload((n) => n + 1);
      }
    };
    function storage(event: StorageEvent) {
      if (event.key === key) sync(event.newValue === null);
    }
    window.addEventListener("storage", storage);
    try {
      channel.current = new BroadcastChannel(key);
      channel.current.onmessage = (event) => {
        sync(event.data === "saved" || event.data === "conflict");
      };
    } catch {
      /* Storage events still update the pending summary. */
    }
    return () => {
      window.removeEventListener("storage", storage);
      channel.current?.close();
      channel.current = null;
    };
  }, [key, draftState]);
  function announce(update: "pending" | "saved" | "conflict") {
    try {
      channel.current?.postMessage(update);
    } catch {
      /* Optional cross-tab notification. */
    }
  }
  function retainDraft(nextItems: string, nextMinutes: string) {
    if (refreshing) preserveDraft.current = true;
    try {
      draftSchema.parse({ items: nextItems, minutes: nextMinutes });
      window.sessionStorage.setItem(
        draftKey,
        JSON.stringify({ items: nextItems, minutes: nextMinutes }),
      );
      setDraftState("saved");
      setSavedNotice(false);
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
        let stored: Pending | null = null;
        try {
          if (raw !== null) stored = pendingSchema.parse(JSON.parse(raw));
        } catch {
          setBrokenRecord(raw);
          setValues(null);
          setError(
            "本地保存记录损坏，无法确认上次修改。重置后将重新读取网站设置。",
          );
          return;
        }
        setBrokenRecord(null);
        setError("");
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
          setNeedsRefresh(false);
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
    if (
      controller.current ||
      !values ||
      needsRefresh ||
      refreshing ||
      brokenRecord !== null
    )
      return;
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
          // A retry may have waited for another tab's exclusive lock. Never
          // recreate an operation that was cleared while we waited.
          if (pending && raw === null) throw Error("SETTLED");
          const operation =
            raw !== null
              ? pendingSchema.parse(JSON.parse(raw))
              : pendingSchema.parse({
                  contractVersion: "unnc-stage2-v1",
                  operationId: crypto.randomUUID(),
                  expectedRevision: values.revision,
                  maxItems: Number(items),
                  maxMinutes: Number(minutes),
                });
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
          announce("pending");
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
              setOtherPending(null);
              announce("conflict");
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
          setOtherPending(null);
          announce("saved");
          if (
            Number(items) === operation.maxItems &&
            Number(minutes) === operation.maxMinutes
          ) {
            setItems(String(value.preferences.maxItems));
            setMinutes(String(value.preferences.maxMinutes));
            if (!clearDraft()) setError("已保存，但暂存输入未能清除。");
          } else {
            setError("上次设置已确认；你输入的修改尚未保存。");
          }
          setSavedNotice(true);
          onSaved();
        },
      );
    } catch (cause) {
      if (
        !abort.signal.aborted &&
        cause instanceof Error &&
        (cause.message === "CONFLICT" || cause.message === "SETTLED")
      ) {
        preserveDraft.current =
          cause.message === "CONFLICT" || draftState !== "none";
        setNeedsRefresh(true);
        setRefreshing(true);
        setReload((n) => n + 1);
      }
      if (!abort.signal.aborted)
        setError(
          cause instanceof Error &&
            (cause.message === "CONFLICT" || cause.message === "SETTLED")
            ? "设置已在别处更新，正在读取最新设置。"
            : cause instanceof Error && cause.message === "OTHER_PENDING"
              ? "另一标签页还有未确认的设置，请先核对上次提交。"
              : cause instanceof Error && cause.message === "STORAGE"
                ? "浏览器本地缓存不可用，请关闭无痕模式后重试。"
                : "保存未成功，请点击保存修改。",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        if (!abort.signal.aborted) setBusy(false);
      }
    }
  }
  const limits = preferencesSchema.safeParse({
    revision: null,
    maxItems: Number(items),
    maxMinutes: Number(minutes),
  });
  const daily = limits.success
    ? Math.min(limits.data.maxItems, Math.floor(limits.data.maxMinutes / 2.5))
    : null;
  return (
    <details className="review-load-settings">
      <summary>每日复习上限</summary>
      {values ? (
        <div>
          <p>
            按北京时间每天计算，每题约 2.5
            分钟。已安排的复习日期不变，超出上限的未安排建议会顺延。
          </p>
          <label>
            每天最多题数{" "}
            <input
              type="number"
              min="1"
              max="50"
              value={items}
              disabled={busy}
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
              disabled={busy}
              onChange={(e) => {
                setMinutes(e.target.value);
                retainDraft(items, e.target.value);
              }}
            />
          </label>{" "}
          <p role="status">
            {daily === null ? (
              "请输入 1–50 题和 5–120 分钟。"
            ) : (
              <>
                实际每日上限 {daily} 题，约 {daily * 2.5} 分钟 ·{" "}
                {Number(items) * 2.5 > Number(minutes)
                  ? "按时间上限"
                  : "按题数上限"}
              </>
            )}
          </p>
          {!pending && otherPending && (
            <p role="status">
              另一标签页提交了 {otherPending.maxItems} 题、
              {otherPending.maxMinutes} 分钟，结果待确认。本页输入已保留。
            </p>
          )}
          {(draftState !== "none" || pending || refreshed) && (
            <p role="status">
              设置未保存{draftState === "saved" && " · 草稿仅保留在当前标签页"}
            </p>
          )}
          {savedNotice && !pending && draftState === "none" && (
            <p role="status">已保存</p>
          )}
          {pending && (
            <p role="status">
              上次保存的 {pending.maxItems} 题、{pending.maxMinutes}{" "}
              分钟待确认。可继续修改，重试时仅核对上次保存。
            </p>
          )}
          {refreshed && (
            <p role="status">
              网站最新设置为 {values.maxItems} 题、{values.maxMinutes}{" "}
              分钟。已保留你的修改。
            </p>
          )}
          {(draftState !== "none" || refreshed || pending) &&
            !busy &&
            !needsRefresh && (
              <button
                type="button"
                onClick={() => {
                  if (clearDraft()) {
                    setRefreshed(false);
                    setError("");
                    setItems(String(values.maxItems));
                    setMinutes(String(values.maxMinutes));
                  } else setError("未能清除暂存输入，请稍后重试。");
                }}
              >
                {pending
                  ? "放弃草稿，保留待确认操作"
                  : refreshed
                    ? "使用最新设置"
                    : "取消"}
              </button>
            )}
          {needsRefresh && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                preserveDraft.current = draftState !== "none";
                setRefreshing(true);
                setError("");
                setReload((value) => value + 1);
              }}
            >
              {refreshing ? "正在读取…" : "读取最新设置"}
            </button>
          )}
          <button
            type="button"
            disabled={busy || needsRefresh || refreshing}
            {...actionPendingProps(busy)}
            onClick={() => void save()}
          >
            <ActionPendingLabel pending={busy} pendingLabel="保存中…">
              {pending
                ? "重试上次保存修改"
                : refreshed
                  ? "确认覆盖最新设置"
                  : "保存修改"}
            </ActionPendingLabel>
          </button>
        </div>
      ) : brokenRecord !== null ? (
        <button
          type="button"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            try {
              await navigator.locks.request(
                key,
                { mode: "exclusive" },
                async () => {
                  if (window.localStorage.getItem(key) === brokenRecord)
                    window.localStorage.removeItem(key);
                },
              );
              setReload((n) => n + 1);
            } catch {
              setRefreshing(false);
              setError("本地记录无法重置，请检查浏览器存储权限。");
            }
          }}
        >
          放弃损坏记录并重置
        </button>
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
