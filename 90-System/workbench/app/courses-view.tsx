"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { StudyMarkdown } from "../components/StudyMarkdown";
import {
  BookOpen,
  FileText,
  ExternalLink,
  FolderOpen,
  ArrowLeft,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import type { Data, StudyFile, Session } from "@/lib/workbench-types";
import type { WorkbenchLocation } from "@/hooks/use-workbench-location";
import {
  filterStudyFiles,
  studyFileType,
  clampPage,
} from "@/lib/workbench-state.mjs";
import { AccountTasksView } from "./account/tasks-view";
import { ListPagination } from "./list-pagination";
import { PdfReader } from "./pdf-reader";
import "./material-directory.css";
import { CourseCreator } from "./intake/CourseCreator";
import { canUseIntake } from "../lib/intake/client";
import { canUsePrivateLearning } from "../lib/learning/client";
import type { CourseIdentity, TrustedPrincipal } from "../lib/stage2-contracts";

const typeNames: Record<string, string> = {
  lecture: "课件",
  revision: "复习整理",
  transcript: "课堂转录",
  seminar: "Seminar",
  tutorial: "Tutorial",
  reading: "阅读",
  "course-guide": "课程指南",
  "coursework-brief": "作业要求",
  rubric: "评分标准",
  "my-notes": "我的笔记",
  recall: "回忆题",
  quiz: "Quiz",
  draft: "草稿",
  feedback: "反馈",
  exam: "考试",
  "formula-sheet": "公式表",
  other: "其他",
};
const sessionStatus = (s: Session) =>
  s.historyStatus ||
  (s.status === "draft"
    ? "draft"
    : s.review?.status === "graded"
      ? s.review.importedAt
        ? "imported"
        : "unimported"
      : s.review?.status === "grading"
        ? "grading"
        : s.review?.status === "failed"
          ? "failed"
          : "pending");
const statusNames: Record<string, string> = {
  draft: "草稿 · 未完成",
  pending: "待批改",
  grading: "批改中",
  failed: "批改失败",
  unimported: "已批改 · 待入账",
  imported: "已批改 · 已入账",
  "no-answer": "无有效作答 · 保持学习状态",
};
const fileUrl = (path: string) =>
  "/api/local/file?path=" + encodeURIComponent(path);
export function CoursesView({
  data: snapshot,
  privateCourses = [],
  onCourseCreated,
  principal,
  csrfToken,
  onHistory,
  location,
  navigate: navigateLocation,
  onChanged,
  onProtectionChange,
  onConfirmLeave,
  onMaterialSlot,
}: {
  data: Data;
  onMaterialSlot?: (element: HTMLDivElement | null) => void;
  privateCourses?: readonly CourseIdentity[];
  onCourseCreated?: () => void;
  principal?: TrustedPrincipal | null;
  csrfToken?: string;
  onProtectionChange?: (
    value: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
  onConfirmLeave?: (
    message: string,
    destructive: boolean,
    ids?: string[],
  ) => boolean;
  onChanged?: () => void;
  onHistory?: (course: string) => void;
  location: WorkbenchLocation;
  navigate: (
    patch: Partial<WorkbenchLocation>,
    replace?: boolean,
    check?: boolean,
  ) => boolean;
}) {
  const data: Data = {
    ...snapshot,
    courses: [
      ...snapshot.courses,
      ...privateCourses
        .filter(
          (course) =>
            !snapshot.courses.some(
              (existing) =>
                existing.id === course.courseId ||
                course.aliases.some(
                  (alias) =>
                    alias.source === "legacy" && alias.value === existing.id,
                ),
            ),
        )
        .map((course) => ({
          id: course.courseId,
          name: course.name,
          code: course.code,
          semester: course.academicYear,
          dir: "",
          notion: null,
          files: [],
          questions: 0,
          due: 0,
        })),
    ],
  };
  const accountPreview =
    data.accountPreview === true || data.userRole === "user";
  const nativeAccount =
    principal?.kind === "account" &&
    principal.dataOwner === principal.accountId;
  const learningOpen = principal ? canUsePrivateLearning(principal) : false;
  const taskWriteOpen =
    principal?.kind === "account" &&
    principal.dataOwner === principal.accountId &&
    principal.capabilities.includes("own:tasks:write");
  const historyDisabled =
    !learningOpen &&
    (data.userRole === "preview" || data.previewDisabled?.includes("history"));
  const practiceDisabled = !learningOpen && (accountPreview || historyDisabled);
  const selected =
    data.courses.find((c) => c.id === location.course) ||
    data.courses.find((c) => c.files.some((f) => f.path === location.file));
  const nativeMaterials = nativeAccount && selected?.files.length === 0;
  // A newly loaded private catalog entry has no snapshot statistics. Avoid
  // presenting its empty adapter fields as confirmed material/question counts.
  const catalogOnly = (id: string) =>
    !snapshot.courses.some((course) => course.id === id);
  const courseProtection = useRef<Array<{ id: string; content: string }>>([]);
  const [courseDraftActive, setCourseDraftActive] = useState(false);
  const [courseProtectionId] = useState(() => crypto.randomUUID());
  const taskProtection = useRef<{
      value: boolean;
      contents: Array<{ id: string; content: string }>;
    }>({ value: false, contents: [] }),
    [leaveError, setLeaveError] = useState("");
  const registerTaskProtection = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }> = []) => {
      taskProtection.current = { value, contents };
      onProtectionChange?.(value || courseProtection.current.length > 0, [
        ...contents,
        ...courseProtection.current,
      ]);
    },
    [onProtectionChange],
  );
  const registerCourseDraft = useCallback(
    (content: string) => {
      setCourseDraftActive(Boolean(content));
      courseProtection.current = content
        ? [{ id: courseProtectionId, content }]
        : [];
      onProtectionChange?.(taskProtection.current.value || Boolean(content), [
        ...taskProtection.current.contents,
        ...courseProtection.current,
      ]);
    },
    [courseProtectionId, onProtectionChange],
  );
  const navigate = useCallback(
    (patch: Partial<WorkbenchLocation>, replace = false, check = true) => {
      if (!check || !taskProtection.current.value)
        return navigateLocation(patch, replace, check);
      const next = { ...location, ...patch },
        nextCourse =
          data.courses.find((c) => c.id === next.course) ||
          data.courses.find((c) => c.files.some((f) => f.path === next.file)),
        retainsEditor =
          next.view === "courses" &&
          next.ctab === "tasks" &&
          nextCourse?.id === selected?.id;
      if (!retainsEditor) {
        const message = "课程任务修改尚未保存。继续切换会丢弃表单，是否继续？";
        const allowed = onConfirmLeave
          ? onConfirmLeave(
              message,
              true,
              taskProtection.current.contents.map(({ id }) => id),
            )
          : window.confirm(message);
        if (!allowed) {
          setLeaveError("已保留当前课程任务表单。请先保存，再切换课程或分区。");
          return false;
        }
      }
      setLeaveError("");
      // Retained filters do not destroy the form. A destructive transition has
      // already received its one approval and must not ask the router again.
      return navigateLocation(patch, replace, false);
    },
    [data.courses, location, selected?.id, navigateLocation, onConfirmLeave],
  );
  const preview = selected?.files.find((f) => f.path === location.file);
  const readerTrigger = useRef<HTMLElement | null>(null),
    readerPath = useRef("");
  useEffect(() => {
    if (preview?.path) readerPath.current = preview.path;
  }, [preview?.path]);
  const weeks = [...new Set(selected?.files.map((f) => f.week) || [])].sort();
  const types = [
    ...new Set(selected?.files.map((f) => studyFileType(f.name)) || []),
  ].sort();
  const week = weeks.includes(location.week) ? location.week : "all",
    type = types.includes(location.type) ? location.type : "all";
  const filtered: StudyFile[] = filterStudyFiles(selected?.files || [], {
    week,
    type,
    q: location.q,
  });
  const filePage = clampPage(location.fpage, Math.ceil(filtered.length / 12)),
    paged = filtered.slice((filePage - 1) * 12, filePage * 12);
  useEffect(() => {
    if (location.fpage !== filePage) navigate({ fpage: filePage }, true, false);
  }, [filePage, location.fpage, navigate]);
  const [recent, setRecent] = useState<{
      course: string;
      sessions?: Session[];
      error?: string;
    }>({ course: "" }),
    [recentRetry, setRecentRetry] = useState(0);
  useEffect(() => {
    if (
      !selected ||
      location.ctab !== "practice" ||
      data.userRole === "preview" ||
      accountPreview ||
      historyDisabled
    )
      return;
    const c = new AbortController(),
      course = selected.id;
    let current = true;
    // A new read must replace the previous course summary or retry error.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecent({ course: "" });
    const timeout = setTimeout(() => {
      c.abort();
      if (current) setRecent({ course, error: "最近练习读取超时，请重试。" });
    }, 15000);
    void fetch(
      "/api/local/history/recent?course=" +
        encodeURIComponent(course) +
        "&readAt=" +
        encodeURIComponent(data.readAt),
      { signal: c.signal },
    )
      .then(async (r) => {
        const value = (await r.json()) as {
          sessions?: Session[];
          error?: string;
        };
        if (!r.ok) throw new Error(value.error || "练习摘要读取失败");
        if (current && !c.signal.aborted)
          setRecent({ course, sessions: value.sessions || [] });
      })
      .catch((e) => {
        if (current && !c.signal.aborted)
          setRecent({ course, error: e.message });
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      current = false;
      clearTimeout(timeout);
      c.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selected?.id,
    location.ctab,
    data.readAt,
    data.userRole,
    accountPreview,
    historyDisabled,
    recentRetry,
  ]);
  const [feedbackDetail, setFeedbackDetail] = useState<
    Data["feedback"][number] | null
  >(null);
  const [content, setContent] = useState<{
      path: string;
      text?: string;
      error?: string;
    }>({ path: "" }),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!preview || !preview.name.toLowerCase().endsWith(".md")) return;
    const controller = new AbortController(),
      path = preview.path;
    let current = true;
    const timeout = setTimeout(() => {
      controller.abort();
      if (current) setContent({ path, error: "资料读取超时，请重试。" });
    }, 15000);
    void (async () => {
      try {
        const r = await fetch(fileUrl(path), {
          signal: controller.signal,
          cache: "no-store",
        });
        if (r.status === 401 && !controller.signal.aborted)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        if (!r.ok) throw new Error("资料读取失败，请重试。");
        const text = await r.text();
        if (current && !controller.signal.aborted) setContent({ path, text });
      } catch (e) {
        if (current && !controller.signal.aborted)
          setContent({
            path,
            error: e instanceof Error ? e.message : "资料读取失败",
          });
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => {
      current = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [preview, retry]);
  const markdown = !!preview?.name.toLowerCase().endsWith(".md");
  return (
    <>
      {leaveError && (
        <p className="error-box" role="alert">
          {leaveError}
        </p>
      )}
      {canUseIntake(principal ?? null, "own:uploads:write") && (
        <details
          className="course-create-disclosure"
          open={!data.courses.length || courseDraftActive || undefined}
        >
          <summary>
            <Plus size={17} aria-hidden="true" />
            新建课程
            <span>填写课程名称即可开始</span>
          </summary>
          <CourseCreator
            csrfToken={csrfToken}
            onDraftChange={registerCourseDraft}
            onCreated={(course) => {
              registerCourseDraft("");
              onCourseCreated?.();
              onChanged?.();
              navigate({
                course: course.courseId,
                ctab: "materials",
                file: "",
                page: 1,
                fpage: 1,
              });
            }}
          />
        </details>
      )}
      <div className="course-layout">
        <div className="course-grid" role="group" aria-label="选择课程">
          {data.courses.map((c) => (
            <button
              key={c.id}
              onClick={() =>
                navigate({
                  course: c.id,
                  week: "all",
                  file: "",
                  page: 1,
                  fpage: 1,
                  type: "all",
                  q: "",
                  ctab: "materials",
                  tpage: 1,
                  tdetail: "",
                })
              }
              aria-pressed={selected?.id === c.id}
              className={
                "course-card" + (selected?.id === c.id ? " selected" : "")
              }
            >
              <div className="course-card-head">
                <span>
                  {accountPreview || nativeAccount
                    ? c.code &&
                      c.code.trim().toLowerCase() !==
                        c.name.trim().toLowerCase()
                      ? c.code
                      : "我的课程"
                    : c.id}
                </span>
                <BookOpen size={20} />
              </div>
              <h2>{c.name}</h2>
              {!accountPreview && !nativeAccount && (
                <p>{c.code === "未知" ? "课程已登记" : c.code}</p>
              )}
              <div className="course-counts">
                {accountPreview || catalogOnly(c.id) ? (
                  <span>打开课程</span>
                ) : (
                  <>
                    <span>{c.files.length} 份资料</span>
                    <span>
                      {c.due
                        ? `${c.due} 题待复习`
                        : c.questions
                          ? "本轮无到期题"
                          : "尚未出回忆题"}
                    </span>
                  </>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>
      {location.file && !preview && (
        <p role="alert" className="danger">
          定位的资料不存在或当前账号无权读取。请选择现有资料。
        </p>
      )}
      {selected ? (
        <section className="files-panel">
          <div className="section-heading">
            <div>
              {selected.code?.trim().toLowerCase() !==
                selected.name.trim().toLowerCase() && (
                <div className="eyebrow">
                  {accountPreview ? selected.code || "我的课程" : selected.id}
                </div>
              )}
              <h2>{selected.name}</h2>
            </div>
            <div className="course-history-actions">
              {learningOpen &&
                privateCourses.some(
                  (course) => course.courseId === selected.id,
                ) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      navigate({
                        view: "monitor",
                        course: selected.id,
                        mid: "",
                      })
                    }
                  >
                    查看本课程掌握情况
                  </Button>
                )}
              {onHistory && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={historyDisabled}
                  title={historyDisabled ? "多用户练习记录暂未开放" : undefined}
                  onClick={() => onHistory(accountPreview ? "" : selected.id)}
                >
                  {historyDisabled
                    ? "练习记录 · 未开放"
                    : accountPreview
                      ? "全部练习记录"
                      : "练习记录"}
                  <ArrowLeft size={14} className="rotate-180" />
                </Button>
              )}
              {selected.notion && !accountPreview && (
                <a
                  className="notion-link"
                  href={selected.notion}
                  target="_blank"
                  rel="noreferrer"
                >
                  课程来源
                  <ExternalLink size={15} />
                </a>
              )}
            </div>
          </div>
          <nav className="course-tabs" aria-label="课程分区">
            {[
              ["materials", "资料"],
              ["tasks", "任务"],
              ["feedback", "反馈"],
              ["weakness", "弱项"],
              ["practice", "练习"],
            ].map(([ctab, label]) => (
              <Button
                key={ctab}
                disabled={ctab === "practice" && practiceDisabled}
                variant={location.ctab === ctab ? "default" : "outline"}
                aria-current={location.ctab === ctab ? "page" : undefined}
                onClick={() => navigate({ ctab })}
              >
                {label}
                {ctab === "practice" && practiceDisabled ? " · 未开放" : ""}
              </Button>
            ))}
          </nav>
          <div
            className="course-overview"
            hidden={
              !["feedback", "weakness", "practice"].includes(location.ctab)
            }
          >
            <div hidden={location.ctab !== "feedback"}>
              <h3>课后反馈</h3>
              {data.feedback
                .filter((f) => f.course === selected.id)
                .map((f) => (
                  <div key={f.path}>
                    <p>
                      {f.path.split("/").pop()} ·{" "}
                      {f.status === "synced" ? "已同步" : "待同步"} ·{" "}
                      {f.updatedAt || "时间未登记"}
                    </p>
                    {f.summary && (
                      <button onClick={() => setFeedbackDetail(f)}>
                        阅读课后反馈摘要 →
                      </button>
                    )}
                  </div>
                ))}
              {!data.feedback.some((f) => f.course === selected.id) && (
                <p>尚无反馈摘要</p>
              )}
            </div>
            <div hidden={location.ctab !== "weakness"}>
              <h3>弱项与复习</h3>
              {nativeAccount ? (
                <>
                  <p>
                    本页尚未汇总课程弱项数量。请到本人的练习中查看批改与补练。
                  </p>
                  <Button
                    variant="outline"
                    disabled={!learningOpen}
                    onClick={() =>
                      navigate({ view: "practice", mode: "recall" })
                    }
                  >
                    去回忆练习
                  </Button>{" "}
                  <Button
                    variant="outline"
                    disabled={!learningOpen}
                    onClick={() =>
                      navigate({ view: "practice", mode: "drill" })
                    }
                  >
                    去精细追问
                  </Button>
                </>
              ) : (
                <p>
                  {
                    data.questions.filter(
                      (q) =>
                        q.course === selected.id &&
                        q.active &&
                        ["部分正确", "错误"].includes(
                          q.drillEvidence?.verdict || "",
                        ),
                    ).length
                  }{" "}
                  道题需要巩固 · {selected.due} 道到期
                </p>
              )}
              {selected.files
                .filter(
                  (f) =>
                    f.name === "mistakes.md" || f.name === "recall-tracker.md",
                )
                .map((f) => (
                  <button
                    key={f.path}
                    data-reader-file={f.path}
                    onClick={(event) => {
                      if (!navigate({ file: f.path, page: 1 })) return;
                      readerTrigger.current = event.currentTarget;
                      if (f.path !== location.file) setContent({ path: "" });
                    }}
                  >
                    {f.name === "mistakes.md"
                      ? "查看正式错题与弱项"
                      : "查看题目状态"}
                  </button>
                ))}
            </div>
            <div hidden={location.ctab !== "practice"}>
              <h3>最近练习</h3>
              {learningOpen && (
                <p>
                  <button onClick={() => navigate({ view: "practice" })}>
                    打开本人的回忆练习 →
                  </button>
                </p>
              )}
              {data.userRole !== "preview" &&
                !accountPreview &&
                !historyDisabled &&
                (recent.course !== selected.id ? (
                  <p>正在读取最近练习…</p>
                ) : recent.error ? (
                  <div role="alert">
                    {recent.error}
                    <Button
                      variant="outline"
                      onClick={() => setRecentRetry((n) => n + 1)}
                    >
                      重试
                    </Button>
                  </div>
                ) : recent.sessions?.length ? (
                  recent.sessions.map((s) => (
                    <p key={s.id}>
                      {s.updatedAt
                        ? new Date(s.updatedAt).toLocaleString("zh-CN", {
                            timeZone: "Asia/Shanghai",
                          })
                        : ""}{" "}
                      · {s.mode === "drill" ? "精细追问" : "回忆练习"} ·{" "}
                      {statusNames[sessionStatus(s)] || "未标注状态"}
                    </p>
                  ))
                ) : (
                  <p>本课程尚无练习记录。</p>
                ))}
              {practiceDisabled && (
                <p>
                  {accountPreview
                    ? "尚未确认本人的私人练习权限，可以只读查看旧版练习记录。"
                    : "个人练习详情仅向 admin 开放"}
                </p>
              )}
              {!historyDisabled && onHistory && (
                <button
                  onClick={() => onHistory(learningOpen ? "" : selected.id)}
                >
                  {accountPreview
                    ? "查看本人的全部练习记录 →"
                    : "查看全部课程练习 →"}
                </button>
              )}
            </div>
          </div>
          {location.ctab === "tasks" && (
            <div>
              <p className="muted">
                {accountPreview && !taskWriteOpen ? (
                  "当前仅显示属于此账号的课程任务；新增、修改与同步暂未开放。"
                ) : (
                  <>
                    课程任务按网站中保存的课程关联显示。
                    {data.tasks.some((t) => t.courseMapping === "missing")
                      ? "部分旧任务尚未关联课程，可在任务中心编辑。"
                      : "没有匹配任务时，请检查作业的课程关联。"}
                  </>
                )}
              </p>
              <AccountTasksView
                key={selected.id}
                principal={principal ?? null}
                csrfToken={csrfToken ?? null}
                data={data}
                course={selected.id}
                compact
                location={location}
                navigate={navigate}
                onProtectionChange={registerTaskProtection}
                onConfirmLeave={onConfirmLeave}
                onChanged={() => onChanged?.()}
              />
            </div>
          )}
          {location.ctab === "materials" && nativeMaterials && (
            <div ref={onMaterialSlot} className="course-materials-slot" />
          )}
          {location.ctab === "materials" && !nativeMaterials && (
            <>
              <div className="files-toolbar" hidden={catalogOnly(selected.id)}>
                <span>
                  {filtered.length} / {selected.files.length} 份资料
                </span>
                <Input
                  aria-label="搜索文件名"
                  placeholder="搜索文件名关键词…"
                  value={location.q}
                  maxLength={100}
                  onChange={(e) =>
                    navigate({ q: e.target.value, fpage: 1 }, true, false)
                  }
                />
                <Select
                  value={week}
                  onValueChange={(week) => navigate({ week, fpage: 1 })}
                >
                  <SelectTrigger aria-label="按教学周查看">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部教学周</SelectItem>
                    {weeks.map((w) => (
                      <SelectItem value={w} key={w}>
                        {w === "长期资料" ? w : w.replace("Week", "官方 Week ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={type}
                  onValueChange={(type) => navigate({ type, fpage: 1 })}
                >
                  <SelectTrigger aria-label="按资料类型查看">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部资料类型</SelectItem>
                    {types.map((t) => (
                      <SelectItem key={t} value={t}>
                        {typeNames[t]} · {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {filtered.length ? (
                <div className="file-list">
                  {paged.map((f) => (
                    <button
                      className="file-row"
                      data-study-file={f.path}
                      key={f.path}
                      onClick={(event) => {
                        if (!navigate({ file: f.path, page: 1 })) return;
                        readerTrigger.current = event.currentTarget;
                        if (f.path !== location.file) setContent({ path: "" });
                      }}
                    >
                      <FileText size={19} />
                      <div>
                        <strong>{f.name}</strong>
                        <span>
                          {f.week} · {typeNames[studyFileType(f.name)]} ·{" "}
                          {f.size < 1024
                            ? `${f.size} B`
                            : `${Math.round(f.size / 1024)} KB`}
                        </span>
                      </div>
                      <span className="file-action">阅读</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  <FolderOpen />
                  <h3>
                    {selected.files.length
                      ? "没有匹配的资料"
                      : catalogOnly(selected.id)
                        ? "课程已准备好"
                        : "课程已登记，等待资料"}
                  </h3>
                  <p>
                    {selected.files.length
                      ? "调整文件名关键词、周次或资料类型。"
                      : catalogOnly(selected.id)
                        ? "上传时请核对所属课程，已保存的课件与练习可在下方查看。"
                        : "收到课程资料后，这里会显示对应文件。"}
                  </p>
                  {selected.files.length > 0 && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        navigate({
                          q: "",
                          week: "all",
                          type: "all",
                          fpage: 1,
                        })
                      }
                    >
                      清除筛选
                    </Button>
                  )}
                </div>
              )}
              <ListPagination
                page={filePage}
                total={filtered.length}
                onPage={(fpage) => navigate({ fpage })}
                label="课程资料分页"
              />
            </>
          )}
        </section>
      ) : (
        <div className="empty-state">
          <BookOpen />
          <h3>
            {accountPreview && !data.courses.length
              ? "你的课程空间还是空的"
              : "选择一门课程，打开资料"}
          </h3>
          <p>
            {accountPreview && !data.courses.length
              ? "先在上方填写课程名称。创建后上传课件并归档，再从这份资料进入练习；没有题目时可按提示生成。"
              : "课件、整理笔记和原始转录均可按文件名、周次和类型查找。"}
          </p>
        </div>
      )}
      <Dialog
        open={!!feedbackDetail}
        onOpenChange={(v) => {
          if (!v) setFeedbackDetail(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{feedbackDetail?.course} · 课后反馈</DialogTitle>
            <DialogDescription>
              来自 Git 同步摘要，最近记录：
              {feedbackDetail?.updatedAt || "未登记"}
            </DialogDescription>
          </DialogHeader>
          <div className="markdown-reader">
            <StudyMarkdown>{feedbackDetail?.summary || ""}</StudyMarkdown>
            {feedbackDetail?.summaryTruncated && (
              <p>摘要较长，更多内容请查看课程原始记录。</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open && navigate({ file: "", page: 1 }))
            setContent({ path: "" });
        }}
      >
        <DialogContent
          className="reader-dialog"
          closeButtonLabel="关闭资料"
          onCloseAutoFocus={(event) => {
            const trigger = readerTrigger.current;
            const canFocus = (element: HTMLElement | null | undefined) =>
              element?.isConnected &&
              !element.matches(':disabled, [aria-disabled="true"]') &&
              element.getClientRects().length;
            const fallback = Array.from(
              document.querySelectorAll<HTMLElement>("[data-study-file]"),
            ).find(
              (element) =>
                element.dataset.studyFile === readerPath.current &&
                canFocus(element),
            );
            const target =
              trigger?.isConnected &&
              (trigger.dataset.studyFile || trigger.dataset.readerFile) ===
                readerPath.current &&
              canFocus(trigger)
                ? trigger
                : [
                    fallback,
                    document.querySelector<HTMLElement>(
                      '.files-panel input[aria-label="搜索文件名"]',
                    ),
                    document.querySelector<HTMLElement>(
                      '.course-tabs [aria-current="page"]',
                    ),
                    ...document.querySelectorAll<HTMLElement>(
                      ".course-tabs button",
                    ),
                  ].find(canFocus);
            if (target?.getClientRects().length) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
        >
          <DialogHeader className="pr-10">
            <DialogTitle>{preview?.name}</DialogTitle>
            <DialogDescription>
              {preview?.week} · 原始资料按原文件展示
            </DialogDescription>
          </DialogHeader>
          {markdown ? (
            content.path !== preview?.path ? (
              <p>正在读取…</p>
            ) : content.error ? (
              <div>
                <p role="alert">{content.error}</p>
                <Button
                  onClick={() => {
                    setContent({ path: "" });
                    setRetry((n) => n + 1);
                  }}
                >
                  重试读取
                </Button>
              </div>
            ) : (
              <div className="markdown-reader">
                <StudyMarkdown
                  components={{
                    a: ({ href, children }) => {
                      let url = href || "";
                      if (
                        url &&
                        !/^https?:/.test(url) &&
                        !url.startsWith("#")
                      ) {
                        const resolved: string[] = [];
                        for (const part of (
                          preview!.path.split("/").slice(0, -1).join("/") +
                          "/" +
                          url
                        ).split("/")) {
                          if (part === "..") resolved.pop();
                          else if (part !== ".") resolved.push(part);
                        }
                        url = fileUrl(resolved.join("/"));
                      }
                      return (
                        <a href={url} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      );
                    },
                  }}
                >
                  {content.text || ""}
                </StudyMarkdown>
              </div>
            )
          ) : preview?.name.toLowerCase().endsWith(".pdf") ? (
            <PdfReader
              key={preview.path}
              url={fileUrl(preview.path)}
              name={preview.name}
              expectedOwner={data.account?.id}
              page={location.page}
              onPageChange={(page, replace) => navigate({ page }, replace)}
            />
          ) : preview && /\.(png|jpe?g)$/i.test(preview.name) ? (
            <img
              className="image-reader"
              src={fileUrl(preview.path)}
              alt={preview.name}
            />
          ) : (
            <p>此格式可以下载后用对应应用打开。</p>
          )}
          {preview && (
            <a
              className="reader-open"
              href={fileUrl(preview.path)}
              target="_blank"
              rel="noreferrer"
            >
              在新标签页打开原文件
              <ExternalLink size={15} />
            </a>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
