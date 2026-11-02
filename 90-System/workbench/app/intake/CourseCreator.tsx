"use client";
import { useShortFormPending } from "../../hooks/use-short-form-navigation";
import { useEffect, useId, useRef, useState } from "react";
import {
  CONTRACT_VERSION,
  type CourseIdentity,
} from "../../lib/stage2-contracts";
import { createCourse } from "../../lib/materials/course-client";
import { type CourseCreation } from "../../lib/materials/courses";
import { IntakeClientError } from "../../lib/intake/client";
import "./intake.css";

export function CourseCreator({
  csrfToken = "",
  disabled = false,
  suggestion,
  onCreated,
  onDraftChange,
  onCancel,
}: {
  csrfToken?: string;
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
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    onDraftChange?.(
      name || code || pending
        ? JSON.stringify({ name, code, academicYear, term, pending })
        : "",
    );
  }, [name, code, academicYear, term, pending, onDraftChange]);
  useEffect(() => () => onDraftChange?.(""), [onDraftChange]);
  const create = async () => {
    if (lock.current || disabled || !name.trim()) return;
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
    setPending(input);
    markPending(true);
    try {
      const course = await createCourse(input, csrfToken);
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
        failure instanceof IntakeClientError &&
        (failure.retryable ||
          ["NETWORK_ERROR", "INVALID_RESPONSE"].includes(failure.code));
      if (!retry) {
        setPending(null);
        markPending(false);
      }
      setMessage(
        retry
          ? "暂未确认是否创建成功。输入已保留，请重试同一次创建。"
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
          填写课程名称即可开始。课程和上传资料只保存在你的账号中；管理员按审计规则查看。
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
          <details>
            <summary>学年与学期（可修改）</summary>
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
          </details>
        </fieldset>
        <div className="course-create-actions">
          <button type="submit" disabled={disabled || busy || !name.trim()}>
            {busy ? "正在创建…" : pending ? "重试同一次创建" : "创建课程"}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              取消新建
            </button>
          )}
        </div>
        {!name.trim() && <p className="intake-help">先填写课程名称。</p>}
        {message && (
          <p role="status" className="intake-notice">
            {message}
          </p>
        )}
      </form>
    </section>
  );
}
