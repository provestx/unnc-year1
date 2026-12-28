"use client";
import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { z } from "zod";
import {
  CONTRACT_VERSION,
  uuid,
  type CourseIdentity,
} from "../../lib/stage2-contracts";
import { IntakeClientError } from "../../lib/intake/client";
import {
  readCoursePreferences,
  saveCoursePreference,
  type CoursePreference,
  type PreferenceRequest,
} from "../../lib/materials/course-preferences-client";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";

const journalSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    courseId: uuid,
    expectedRevision: uuid.nullable(),
    name: z.string().min(1).max(200),
    code: z.string().max(40),
    academicYear: z.string().max(9),
    term: z.enum(["semester_1", "semester_2", "summer", "other"]),
    hidden: z.boolean(),
  })
  .strict();
export function CoursePreferencesPanel({
  accountId,
  csrfToken,
  refreshKey,
  onPreferences,
  onSaved,
}: {
  accountId: string;
  csrfToken: string;
  refreshKey: string;
  onPreferences: (value: CoursePreference[] | null) => void;
  onSaved?: () => void;
}) {
  const [preferences, setPreferences] = useState<CoursePreference[] | null>(
    null,
  );
  const [courses, setCourses] = useState<CourseIdentity[]>([]);
  const [selected, setSelected] = useState("");
  const [form, setForm] = useState<{
    name: string;
    code: string;
    academicYear: string;
    term: CourseIdentity["term"];
  }>({ name: "", code: "", academicYear: "", term: "other" });
  const [pending, setPending] = useState<PreferenceRequest | null>(null);
  const [journalError, setJournalError] = useState(false);
  const brokenRecord = useRef<string | null>(null);
  const [journalReload, setJournalReload] = useState(0);
  const [journalReady, setJournalReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewReady, setReviewReady] = useState(false);
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const alive = useRef(true),
    lock = useRef(false),
    readVersion = useRef(0);
  const key = `course-preference-pending:${accountId}`;
  useEffect(() => {
    alive.current = true;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      try {
        const stored = sessionStorage.getItem(key);
        brokenRecord.current = stored;
        if (stored !== null) {
          const parsed = journalSchema.safeParse(JSON.parse(stored));
          if (!parsed.success) throw new Error();
          setPending(parsed.data);
          setSelected(parsed.data.courseId);
          const { name, code, academicYear, term } = parsed.data;
          setForm({ name, code, academicYear, term });
        }
        brokenRecord.current = null;
        setJournalError(false);
      } catch {
        setJournalError(true);
      }
      setJournalReady(true);
    });
    return () => {
      current = false;
      alive.current = false;
    };
  }, [key, journalReload]);
  useEffect(() => {
    let current = true;
    const version = ++readVersion.current;
    readCoursePreferences()
      .then((value) => {
        if (current && version === readVersion.current) {
          setCourses(value.courses);
          if (needsReview) {
            setReviewReady(true);
            setMessage("课程信息已更新，已保留你的输入。");
          }
          setPreferences(value.preferences);
          onPreferences(value.preferences);
        }
      })
      .catch(() => {
        if (current && version === readVersion.current) {
          setPreferences(null);
          onPreferences(null);
          setMessage(
            "课程管理状态读取失败，课程列表可能包含已隐藏项目；请重试读取。",
          );
        }
      });
    return () => {
      current = false;
    };
  }, [accountId, onPreferences, reload, refreshKey, needsReview]);
  const choose = (course: CourseIdentity) => {
    const value =
      preferences?.find((item) => item.course.courseId === course.courseId)
        ?.course ?? course;
    setSelected(course.courseId);
    setNeedsReview(false);
    setReviewReady(false);
    setForm({
      name: value.name,
      code: value.code,
      academicYear: value.academicYear,
      term: value.term,
    });
    setMessage("");
  };
  const current = preferences?.find(
    (value) => value.course.courseId === selected,
  );
  const latestCourse =
    current?.course ?? courses.find((course) => course.courseId === selected);
  const send = async (hidden: boolean, useSaved = false) => {
    if (
      lock.current ||
      !selected ||
      (needsReview && (!reviewReady || !latestCourse)) ||
      !preferences ||
      journalError ||
      !journalReady
    )
      return;
    const savedCourse =
      current?.course ?? courses.find((course) => course.courseId === selected);
    if (useSaved && !pending && !savedCourse) return;
    const metadata =
      useSaved && savedCourse
        ? {
            name: savedCourse.name,
            code: savedCourse.code,
            academicYear: savedCourse.academicYear,
            term: savedCourse.term,
          }
        : form;
    const input: PreferenceRequest = pending ?? {
      contractVersion: CONTRACT_VERSION,
      operationId: crypto.randomUUID(),
      courseId: selected,
      expectedRevision: current?.revision ?? null,
      ...metadata,
      hidden,
    };
    if (!pending) {
      try {
        sessionStorage.setItem(key, JSON.stringify(input));
      } catch {
        setMessage("无法保留操作状态，请启用浏览器存储后重试；本次没有发送。");
        return;
      }
      setPending(input);
    }
    lock.current = true;
    readVersion.current++;
    setBusy(true);
    setMessage("");
    try {
      const result = await saveCoursePreference(input, csrfToken);
      if (!alive.current) return;
      sessionStorage.removeItem(key);
      setPending(null);
      setNeedsReview(false);
      setReviewReady(false);
      onSaved?.();
      try {
        const next = await readCoursePreferences();
        if (!alive.current) return;
        setCourses(next.courses);
        setPreferences(next.preferences);
        onPreferences(next.preferences);
        const latest = next.preferences.find(
          (value) => value.course.courseId === result.course.courseId,
        );
        setMessage(
          latest?.revision === result.revision
            ? result.hidden
              ? "已在课程页隐藏，可在此恢复。"
              : "已保存课程信息。"
            : "操作已确认，课程后来又有更改；请核对当前信息。",
        );
      } catch {
        if (!alive.current) return;
        setPreferences(null);
        onPreferences(null);
        setMessage("操作已确认，但当前课程状态读取失败；请重新读取。");
      }
    } catch (error) {
      if (!alive.current) return;
      if (
        error instanceof IntakeClientError &&
        !error.retryable &&
        !["NETWORK_ERROR", "INVALID_RESPONSE"].includes(error.code)
      ) {
        sessionStorage.removeItem(key);
        setPending(null);
        if (error.code === "REVISION_CONFLICT") {
          setReviewReady(false);
          setNeedsReview(true);
          setReload((n) => n + 1);
        }
        setMessage(
          error.code === "REVISION_CONFLICT"
            ? "课程信息已在别处更改，正在读取最新信息。"
            : "本次更改未保存，请核对信息和登录状态。",
        );
      } else setMessage("保存未成功，当前内容已保留，请点击重试。");
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <Settings2 size={16} aria-hidden="true" />
          管理课程
        </Button>
      </DialogTrigger>
      <DialogContent
        className="paper-workbench short-form-card course-manage-dialog"
        closeButtonLabel="关闭课程管理"
      >
        <DialogHeader>
          <DialogTitle>管理课程</DialogTitle>
          <DialogDescription>
            隐藏只影响课程页；资料、任务和练习记录保留，可在此恢复。
          </DialogDescription>
        </DialogHeader>
        {preferences === null ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setReload((n) => n + 1)}
          >
            <ControlIcon icon={RefreshCw} />
            重新读取课程管理状态
          </Button>
        ) : (
          <>
            <label>
              选择本人课程
              <select
                value={selected}
                disabled={
                  busy ||
                  !!pending ||
                  journalError ||
                  !journalReady ||
                  (needsReview && !reviewReady)
                }
                onChange={(e) => {
                  const course = courses.find(
                    (item) => item.courseId === e.target.value,
                  );
                  if (course) choose(course);
                }}
              >
                <option value="">请选择</option>
                {courses.map((course) => {
                  const pref = preferences.find(
                    (value) => value.course.courseId === course.courseId,
                  );
                  return (
                    <option key={course.courseId} value={course.courseId}>
                      {pref?.course.name ?? course.name}
                      {pref?.hidden ? "（已隐藏）" : ""}
                    </option>
                  );
                })}
              </select>
            </label>
            {needsReview && reviewReady && (
              <p role="status">
                {latestCourse ? (
                  <>
                    网站最新信息为 {latestCourse.name} ·{" "}
                    {latestCourse.code || "无课程代码"} ·{" "}
                    {latestCourse.academicYear || "学年未设置"} ·{" "}
                    {
                      {
                        semester_1: "第一学期",
                        semester_2: "第二学期",
                        summer: "暑期",
                        other: "学期未设置",
                      }[latestCourse.term]
                    }{" "}
                    · {current?.hidden ? "已隐藏" : "已显示"}。
                  </>
                ) : (
                  "原课程不可用，请选择其他课程。"
                )}
              </p>
            )}
            {needsReview && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || !reviewReady || !latestCourse || !!pending}
                onClick={() => {
                  const course = courses.find(
                    (value) => value.courseId === selected,
                  );
                  if (course) choose(course);
                }}
              >
                <ControlIcon icon={BookOpen} />
                放弃修改，使用最新信息
              </Button>
            )}
            {selected && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(current?.hidden ?? false);
                }}
              >
                <fieldset
                  disabled={
                    busy ||
                    !!pending ||
                    journalError ||
                    !journalReady ||
                    (needsReview && !reviewReady)
                  }
                >
                  <legend>课程信息</legend>
                  <label>
                    课程名称
                    <input
                      value={form.name}
                      maxLength={200}
                      onChange={(e) =>
                        setForm({ ...form, name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    课程代码
                    <input
                      value={form.code}
                      maxLength={40}
                      onChange={(e) =>
                        setForm({ ...form, code: e.target.value })
                      }
                    />
                  </label>
                  <div className="course-manage-row">
                    <label>
                      学年
                      <input
                        value={form.academicYear}
                        maxLength={9}
                        onChange={(e) =>
                          setForm({ ...form, academicYear: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      学期
                      <select
                        value={form.term}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            term: e.target.value as CourseIdentity["term"],
                          })
                        }
                      >
                        <option value="other">暂不指定</option>
                        <option value="semester_1">第一学期</option>
                        <option value="semester_2">第二学期</option>
                        <option value="summer">暑期</option>
                      </select>
                    </label>
                  </div>
                </fieldset>
                <div className="course-manage-actions">
                  {pending ? (
                    <Button
                      type="button"
                      variant="default"
                      disabled={busy}
                      onClick={() => void send(pending.hidden)}
                    >
                      <ControlIcon icon={RefreshCw} />
                      重新提交
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="submit"
                        variant="default"
                        disabled={
                          busy ||
                          journalError ||
                          (needsReview && (!reviewReady || !latestCourse)) ||
                          !form.name.trim()
                        }
                      >
                        <ControlIcon icon={Save} />
                        {needsReview ? "确认覆盖课程信息" : "保存课程信息"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          busy ||
                          journalError ||
                          (needsReview && (!reviewReady || !latestCourse))
                        }
                        onClick={() =>
                          void send(!(current?.hidden ?? false), true)
                        }
                      >
                        <ControlIcon
                          icon={current?.hidden ? RotateCcw : EyeOff}
                        />
                        {current?.hidden ? "恢复显示" : "在课程页隐藏"}
                      </Button>
                    </>
                  )}
                </div>
              </form>
            )}
          </>
        )}
        {preferences !== null && !pending && (
          <div className="course-manage-footer">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setReload((n) => n + 1)}
            >
              <ControlIcon icon={RefreshCw} />
              重新读取课程管理状态
            </Button>
          </div>
        )}
        {!journalReady && <p role="status">正在同步…</p>}
        {journalError && (
          <div role="alert">
            <p>
              课程偏好的本地记录无法读取。重置会放弃损坏的记录并重新核对网站信息。
            </p>
            <Button
              type="button"
              disabled={busy || !journalReady}
              onClick={() => {
                try {
                  if (
                    brokenRecord.current !== null &&
                    sessionStorage.getItem(key) === brokenRecord.current
                  )
                    sessionStorage.removeItem(key);
                  setJournalReady(false);
                  setJournalReload((n) => n + 1);
                  setReload((n) => n + 1);
                } catch {
                  setMessage("请检查浏览器存储权限后重试。");
                }
              }}
            >
              放弃损坏记录并重置
            </Button>
          </div>
        )}
        {message && <p role="status">{message}</p>}
      </DialogContent>
    </Dialog>
  );
}
