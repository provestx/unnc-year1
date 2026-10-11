"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@/lib/workbench-types";
import { PracticeLifecycle } from "@/lib/practice-lifecycle.mjs";

type WriteInput = Session & { finish?: boolean; advanceDrill?: boolean };
export function useDraftSave(
  session: Session | null,
  answer: string,
  enabled: boolean,
  onSaved: (s: Session) => void,
) {
  const latest = useRef(session),
    queue = useRef<Promise<unknown>>(Promise.resolve()),
    pending = useRef<(WriteInput & { requestId: string }) | null>(null);
  const lifecycle = useRef(new PracticeLifecycle()),
    controllers = useRef(new Map<AbortController, string>()),
    active = useRef(new Map<symbol, string>());
  const onSavedRef = useRef(onSaved);
  const [saving, setSaving] = useState(false),
    [failureState, setFailure] = useState<{
      id?: string;
      message: string;
    } | null>(null),
    [retry, setRetry] = useState(0);
  const failure =
    failureState?.id === session?.id ? failureState?.message || "" : "";
  useEffect(() => {
    latest.current = session;
    onSavedRef.current = onSaved;
  }, [session, onSaved]);
  const invalidate = useCallback((id: string) => {
    lifecycle.current.invalidate(id);
    if (latest.current?.id === id) latest.current = null;
    if (pending.current?.id === id) pending.current = null;
    for (const [controller, sessionId] of controllers.current)
      if (sessionId === id) controller.abort();
    for (const [token, sessionId] of active.current)
      if (sessionId === id) active.current.delete(token);
    setSaving(active.current.size > 0);
    setFailure((old) => (old?.id === id ? null : old));
  }, []);
  const allow = useCallback((id: string) => lifecycle.current.allow(id), []);
  useEffect(
    () => () => {
      for (const controller of controllers.current.keys()) controller.abort();
    },
    [],
  );
  const write = useCallback((input: WriteInput) => {
    const ticket = lifecycle.current.capture(input.id),
      token = Symbol();
    const ensureCurrent = () => {
      if (!lifecycle.current.current(ticket))
        throw new DOMException("练习编辑器已关闭", "AbortError");
    };
    if (!lifecycle.current.current(ticket))
      return Promise.reject(new DOMException("练习编辑器已关闭", "AbortError"));
    active.current.set(token, input.id || "");
    setSaving(true);
    setFailure(null);
    async function send(body: WriteInput & { requestId: string }) {
      ensureCurrent();
      pending.current = body;
      const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 20000);
      controllers.current.set(controller, input.id || "");
      try {
        const r = await fetch("/api/local/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const result = (await r.json()) as Session & { error?: string };
        ensureCurrent();
        if (!r.ok) {
          pending.current = null;
          throw new Error(result.error || "保存失败");
        }
        pending.current = null;
        latest.current = result;
        onSavedRef.current(result);
        return result;
      } finally {
        clearTimeout(timeout);
        controllers.current.delete(controller);
      }
    }
    const operation = queue.current
      .catch(() => {})
      .then(async () => {
        ensureCurrent();
        const oldPending = pending.current;
        if (oldPending) {
          if (oldPending.id === input.id) await send(oldPending);
          else pending.current = null;
        }
        ensureCurrent();
        const previous =
          latest.current?.id === input.id ? latest.current : null;
        if (previous?.status === "awaiting-review") return previous;
        return send({
          ...input,
          updatedAt: previous?.updatedAt || input.updatedAt,
          requestId: crypto.randomUUID(),
        });
      });
    queue.current = operation;
    void operation
      .catch((e) => {
        if (lifecycle.current.current(ticket))
          setFailure({
            id: input.id,
            message:
              e instanceof Error && e.name !== "AbortError"
                ? e.message
                : "保存连接中断，回答仍在本页，请重试。",
          });
      })
      .finally(() => {
        active.current.delete(token);
        setSaving(active.current.size > 0);
      });
    return operation;
  }, []);
  const dirty =
    !!session &&
    session.status !== "awaiting-review" &&
    answer !== (session.items[session.index]?.answer || "");
  useEffect(() => {
    if (!enabled || !session || !dirty || saving || failure) return;
    const timer = setTimeout(() => {
      const items = session.items.map((i, n) =>
        n === session.index ? { ...i, answer } : i,
      );
      void write({
        ...session,
        items: items.map((i) => {
          const copy = { ...i };
          delete copy.drillAttempts;
          return copy;
        }),
      }).catch(() => {});
    }, 900);
    return () => clearTimeout(timer);
  }, [session, answer, enabled, dirty, saving, failure, retry, write]);
  return {
    write,
    saving,
    dirty,
    failure,
    invalidate,
    allow,
    retry: () => {
      setFailure(null);
      setRetry((n) => n + 1);
    },
  };
}
