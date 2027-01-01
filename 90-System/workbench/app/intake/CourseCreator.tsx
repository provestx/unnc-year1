"use client";
import { useShortFormPending } from "../../hooks/use-short-form-navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  STORAGE_UNAVAILABLE,
  useStorageSnapshot,
} from "../../hooks/use-storage-snapshot";
import {
  CONTRACT_VERSION,
  uuid,
  type CourseIdentity,
} from "../../lib/stage2-contracts";
import { createCourse } from "../../lib/materials/course-client";
import {
  courseCreationSchema,
  type CourseCreation,
} from "../../lib/materials/courses";
import { IntakeClientError } from "../../lib/intake/client";
import { ActionPendingLabel } from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import { BookOpen, RefreshCw, X } from "lucide-react";
import { actionPendingProps } from "../../lib/action-feedback";
import "./intake.css";

export function CourseCreator({
  csrfToken = "",
  accountId,
  disabled = false,
  suggestion,
  onCreated,
  onDraftChange,
  onCancel,
}: {
  csrfToken?: string;
  accountId: string;
  disabled?: boolean;
  suggestion?: {
    name?: string;
    code?: string;
    academicYear?: string | null;
    term?: CourseIdentity["term"] | null;
  };
  onCreated: (course: CourseIdentity) => void;
  onDraftChange?: (content: string) => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const markPending = useShortFormPending("course-create:" + id);
  const [name, setName] = useState(suggestion?.name ?? "");
  const [code, setCode] = useState(suggestion?.code ?? "");
  const year = new Date().getFullYear();
  const [academicYear, setAcademicYear] = useState(
    suggestion?.academicYear ?? `${year}-${year + 1}`,
  );
  const [term, setTerm] = useState<CourseIdentity["term"]>(
    suggestion?.term ?? "other",
  );
  const [pending, setPending] = useState<CourseCreation | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [journalReady, setJournalReady] = useState(false);
  const [journalBroken, setJournalBroken] = useState(false);
  const [journalUnavailable, setJournalUnavailable] = useState(false);
  const storageKey = `course-create:v1:${accountId}`;
  const snapshot = useStorageSnapshot("session", storageKey);
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  if (snapshot !== undefined && restoredKey !== storageKey) {
    setRestoredKey(storageKey);
    setJournalReady(false);
    setJournalBroken(false);
    setJournalUnavailable(false);
    setPending(null);
    setName(suggestion?.name ?? "");
    setCode(suggestion?.code ?? "");
    setAcademicYear(suggestion?.academicYear ?? `${year}-${year + 1}`);
    setTerm(suggestion?.term ?? "other");
    try {
      if (snapshot === STORAGE_UNAVAILABLE)
        throw new Error("Storage unavailable");
      const saved = snapshot;
      if (saved) {
        const parsed = courseCreationSchema.safeParse(JSON.parse(saved));
        if (!parsed.success) {
          setJournalBroken(true);
        } else {
          setPending(parsed.data);
          setName(parsed.data.name);
          setCode(parsed.data.code ?? "");
          setAcademicYear(parsed.data.academicYear);
          setTerm(parsed.data.term);
          setMessage("创建状态确认中，请刷新列表核对。");
        }
      }
    } catch (error) {
      if (error instanceof SyntaxError) setJournalBroken(true);
      else setJournalUnavailable(true);
    }
    setJournalReady(true);
  }
  useLayoutEffect(() => {
    markPending(Boolean(pending));
  }, [pending, storageKey, markPending]);
  useLayoutEffect(() => {
    onDraftChange?.(
      name ||
        code ||
        pending ||
        academicYear !== (suggestion?.academicYear ?? `${year}-${year + 1}`) ||
        term !== (suggestion?.term ?? "other")
        ? JSON.stringify({ name, code, academicYear, term, pending })
        : "",
    );
  }, [
    name,
    code,
    academicYear,
    term,
    pending,
    onDraftChange,
    suggestion?.academicYear,
    suggestion?.term,
    year,
  ]);
  useEffect(() => () => onDraftChange?.(""), [onDraftChange]);
  function resetPending() {
    if (
      lock.current ||
      busy ||
      !window.confirm(
        "请先核对课程列表，避免重复创建。放弃本地重试记录并保留已填写的内容？",
      )
    )
      return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw !== null) {
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          value = null;
        }
        const result = courseCreationSchema.safeParse(value);
        if (
          result.success
            ? result.data.operationId !== pending?.operationId
            : !journalBroken || raw !== snapshot
        ) {
          setMessage("创建记录已变化，请刷新并核对课程列表。");
          return;
        }
        sessionStorage.removeItem(storageKey);
      }
      markPending(false);
      setPending(null);
      setJournalBroken(false);
      setJournalUnavailable(false);
      setMessage("已清除本地重试记录。填写内容已保留。");
    } catch {
      setMessage("浏览器存储不可用，请允许访问后重试。");
    }
  }
  const create = async () => {
    if (
      lock.current ||
      disabled ||
      !uuid.safeParse(accountId).success ||
      !journalReady ||
      journalBroken ||
      !name.trim()
    )
      return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    const input = pending ?? {
      contractVersion: CONTRACT_VERSION,
      operationId: crypto.randomUUID(),
      name: name.trim(),
      code: code.trim(),
      academicYear,
      term,
    };
    if (!courseCreationSchema.safeParse(input).success) {
      setMessage("请填写课程名称，课程代码只用英文字母和数字，并核对学年。");
      lock.current = false;
      setBusy(false);
      return;
    }
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const existing = courseCreationSchema.safeParse(JSON.parse(raw));
        if (!existing.success) {
          setJournalBroken(true);
          lock.current = false;
          setBusy(false);
          return;
        }
        if (existing.data.operationId !== input.operationId) {
          setPending(existing.data);
          markPending(true);
          setName(existing.data.name);
          setCode(existing.data.code ?? "");
          setAcademicYear(existing.data.academicYear);
          setTerm(existing.data.term);
          setMessage("请先确认上一次课程创建，再创建新课程。");
          lock.current = false;
          setBusy(false);
          return;
        }
        if (
          existing.data.name !== input.name ||
          existing.data.code !== input.code ||
          existing.data.academicYear !== input.academicYear ||
          existing.data.term !== input.term
        ) {
          setJournalBroken(true);
          lock.current = false;
          setBusy(false);
          return;
        }
      }
      sessionStorage.setItem(storageKey, JSON.stringify(input));
    } catch (error) {
      if (error instanceof SyntaxError) {
        setJournalBroken(true);
        lock.current = false;
        setBusy(false);
        return;
      }
      setJournalUnavailable(true);
    }
    setPending(input);
    markPending(true);
    try {
      const course = await createCourse(input, csrfToken);
      try {
        const saved = courseCreationSchema.safeParse(
          JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
        );
        if (saved.success && saved.data.operationId === input.operationId)
          sessionStorage.removeItem(storageKey);
      } catch {
        /* Keep any unreadable record for later checking. */
      }
      if (!alive.current) return;
      setPending(null);
      markPending(false);
      setName("");
      setCode("");
      setMessage(`已创建课程：${course.name}`);
      onCreated(course);
    } catch (failure) {
      if (!alive.current) return;
      const retry =
        pending !== null ||
        (failure instanceof IntakeClientError &&
          (failure.retryable ||
            ["NETWORK_ERROR", "INVALID_RESPONSE"].includes(failure.code)));
      if (!retry) {
        try {
          const saved = courseCreationSchema.safeParse(
            JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
          );
          if (saved.success && saved.data.operationId === input.operationId)
            sessionStorage.removeItem(storageKey);
        } catch {
          /* Keep any unreadable record for later checking. */
        }
        setPending(null);
        markPending(false);
      }
      setMessage(
        retry
          ? "网络不稳定，请点击“重试”以完成创建。"
          : failure instanceof IntakeClientError &&
              failure.code === "INVALID_INPUT"
            ? "请填写课程名称，课程代码只用英文字母和数字，并核对学年。"
            : "课程未创建，请确认登录状态后重试。输入仍在本页。",
      );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return (
    <section
      className="course-creator intake-panel"
      data-first-practice="create-course"
      aria-label="新建课程"
    >
      <form
        aria-label="创建课程表单"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <h3>新建课程</h3>
        <p className="intake-help">
          输入课程名称即可新建。内容仅个人可见。
          {suggestion?.name && " AI 建议已填入，请核对后再创建。"}
        </p>
        <fieldset disabled={disabled || busy || Boolean(pending)}>
          <legend>课程信息</legend>
          <div className="intake-fields">
            <label htmlFor={`${id}-name`}>
              课程名称
              <input
                id={`${id}-name`}
                value={name}
                maxLength={200}
                placeholder="例如：微积分"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label htmlFor={`${id}-code`}>
              课程代码（选填）
              <input
                id={`${id}-code`}
                value={code}
                maxLength={40}
                placeholder="例如：CALC"
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          </div>
          <div>
            <p className="intake-help">
              请核对学年与学期；默认学年可能不适用于这门课程。
            </p>
            <div className="intake-fields">
              <label htmlFor={`${id}-year`}>
                学年
                <input
                  id={`${id}-year`}
                  value={academicYear}
                  maxLength={9}
                  onChange={(event) => setAcademicYear(event.target.value)}
                />
              </label>
              <label htmlFor={`${id}-term`}>
                学期
                <select
                  id={`${id}-term`}
                  value={term}
                  onChange={(event) =>
                    setTerm(event.target.value as CourseIdentity["term"])
                  }
                >
                  <option value="other">暂不指定</option>
                  <option value="semester_1">第一学期</option>
                  <option value="semester_2">第二学期</option>
                  <option value="summer">暑期</option>
                </select>
              </label>
            </div>
          </div>
        </fieldset>
        <div className="course-create-actions">
          <button
            type="submit"
            disabled={
              disabled ||
              busy ||
              !uuid.safeParse(accountId).success ||
              !journalReady ||
              journalBroken ||
              !name.trim()
            }
            {...actionPendingProps(busy)}
          >
            <ControlIcon icon={pending ? RefreshCw : BookOpen} />
            <ActionPendingLabel pending={busy} pendingLabel="正在创建…">
              {pending ? "重试" : "创建课程"}
            </ActionPendingLabel>
          </button>
          {(pending || journalBroken || journalUnavailable) && (
            <button
              type="button"
              data-pending-reset=""
              disabled={busy}
              onClick={resetPending}
            >
              放弃并重置
            </button>
          )}
          {onCancel && !pending && !journalBroken && (
            <button type="button" onClick={onCancel}>
              <ControlIcon icon={X} />
              取消新建
            </button>
          )}
        </div>
        {!name.trim() && <p className="intake-help">先填写课程名称。</p>}
        {journalBroken && <p role="alert">创建状态确认中，请刷新列表核对。</p>}
        {journalUnavailable && (
          <p role="status">网络不稳定，请点击“重试”以完成创建。</p>
        )}
        {message && (
          <p role="status" className="intake-notice">
            {message}
          </p>
        )}
      </form>
    </section>
  );
}
