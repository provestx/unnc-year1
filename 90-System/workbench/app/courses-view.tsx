"use client";
import { StudioCompanionDrawer } from "@/components/ui/studio";
import { coursePeriod } from "../lib/materials/course-display";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMemoryRead, useRetainedState } from "../hooks/use-retained-state";
import { CourseSprig, courseTone } from "../components/course-sprig";
import { DisclosureSummary } from "../components/disclosure-summary";
import { CoursePicker } from "../components/course-picker";
import { lazyView } from "../components/lazy-view";
import { StudyMarkdown } from "../components/lazy-study-markdown";
import { ControlIcon } from "../components/control-icon";
import {
  BookOpen,
  ChartColumn,
  ScrollText,
  ExternalLink,
  FilterX,
  FolderOpen,
  History,
  ArrowLeft,
  ListTodo,
  Plus,
  RefreshCw,
  Ellipsis,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DebouncedSearchInput } from "@/components/debounced-search-input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import type { Data, StudyFile } from "@/lib/workbench-types";
import type { WorkbenchLocation } from "@/hooks/use-workbench-location";
import {
  filterStudyFiles,
  studyFileType,
  clampPage,
} from "@/lib/workbench-state.mjs";
import { ListPagination } from "./list-pagination";
import "./material-directory.css";
import { CourseCreator } from "./intake/CourseCreator";
import { CoursePreferencesPanel } from "./intake/CoursePreferencesPanel";
import type { CoursePreference } from "../lib/materials/course-preferences-client";
import { canUseIntake, createIntakeClient } from "../lib/intake/client";
import { queueItemNeedsAttention } from "../lib/intake/queue-presentation";
import { canUsePrivateLearning } from "../lib/learning/client";
import type { CourseIdentity, TrustedPrincipal } from "../lib/stage2-contracts";

const AccountTasksView = lazyView<
  Parameters<typeof import("./tasks-view").AccountTasksView>[0]
>(() => import("./tasks-view").then((m) => ({ default: m.AccountTasksView })), {
  retryImport: true,
});
const PdfReader = lazyView<
  Parameters<typeof import("./pdf-reader").PdfReader>[0]
>(() => import("./pdf-reader").then((m) => ({ default: m.PdfReader })), {
  retryImport: true,
});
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
const fileUrl = (path: string) =>
  "/api/local/file?path=" + encodeURIComponent(path);
export function CoursesView({
  data: snapshot,
  onCreateTask,
  privateCourses = [],
  onCourseCreated,
  onCoursePreferenceSaved,
  principal,
  csrfToken,
  onHistory,
  location,
  navigate: navigateLocation,
  onChanged,
  onProtectionChange,
  onConfirmLeave,
  onMaterialSlot,
  onProcessing,
  onMonitor,
  onExams,
}: {
  data: Data;
  onCreateTask?: (course: string) => void;
  onMaterialSlot?: (element: HTMLDivElement | null) => void;
  onProcessing?: () => void;
  onMonitor?: () => void;
  onExams?: () => void;
  privateCourses?: readonly CourseIdentity[];
  onCourseCreated?: () => void;
  onCoursePreferenceSaved?: () => void;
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
  const accountId = principal?.kind === "account" ? principal.accountId : "";
  const [preferenceState, setPreferenceState] = useState<{
    accountId: string;
    value: CoursePreference[] | null;
  } | null>(null);
  const onPreferences = useCallback(
    (value: CoursePreference[] | null) =>
      setPreferenceState({ accountId, value }),
    [accountId],
  );
  const preferences =
    preferenceState?.accountId === accountId ? preferenceState.value : null;
  const preferenceFor = (id: string) =>
    preferences?.find((item) => item.course.courseId === id);
  const data: Data = {
    ...snapshot,
    courses: [
      ...snapshot.courses
        .filter((course) => !preferenceFor(course.id)?.hidden)
        .map((course) => {
          const value = preferenceFor(course.id);
          return value
            ? {
                ...course,
                name: value.course.name,
                code: value.course.code,
                semester: coursePeriod(value.course),
              }
            : course;
        }),
      ...privateCourses
        .filter(
          (course) =>
            !preferenceFor(course.courseId)?.hidden &&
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
          name: preferenceFor(course.courseId)?.course.name ?? course.name,
          code: preferenceFor(course.courseId)?.course.code ?? course.code,
          semester: coursePeriod(
            preferenceFor(course.courseId)?.course ?? course,
          ),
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
  const [courseCreateOpen, setCourseCreateOpen] = useState(false);
  const [courseCloseNotice, setCourseCloseNotice] = useState("");
  const courseDraftContent = useRef("");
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
      courseDraftContent.current = content;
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
  const closeCourseCreator = () => {
    let pending = false;
    try {
      pending = Boolean(
        JSON.parse(courseDraftContent.current || "null")?.pending,
      );
    } catch {}
    if (pending) {
      setCourseCloseNotice("网络不稳定，请点击“重试”以完成创建。");
      return;
    }
    if (courseProtection.current.length) {
      const message = "新建课程的输入尚未保存。关闭会丢弃本次输入，是否关闭？";
      const allowed = onConfirmLeave
        ? onConfirmLeave(message, true, [courseProtectionId])
        : window.confirm(message);
      if (!allowed) return;
    }
    registerCourseDraft("");
    setCourseCloseNotice("");
    setCourseCreateOpen(false);
  };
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
  const catalogSearch = useId();
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useRetainedState("ui:catalog:search", "");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchVisible = Boolean(query) || searchOpen;
  const secondaryId = useId();
  const moreToggle = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const canManage =
    canUseIntake(principal ?? null, "own:uploads:write") &&
    accountId &&
    csrfToken;
  const queueDescription = useId();
  // Read one bounded page only. Never run the queue's background processing
  // or imply that a partial window is a total. Retain just the count in memory.
  const queueRead = useMemoryRead(
    `queue:catalog:${accountId}:${principal?.grantRevision}`,
    async (signal) => {
      const client = createIntakeClient({
        accountId,
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: init?.signal
              ? AbortSignal.any([signal, init.signal])
              : signal,
          }),
      });
      const page = await client.queue();
      return {
        count: page.items.filter(queueItemNeedsAttention).length,
        partial: Boolean(page.nextCursor),
      };
    },
    {
      enabled: Boolean(!selected && onProcessing && canManage),
      timeoutMs: 15_000,
      discardOnError: () => true,
    },
  );
  const pending =
    !queueRead.error && !queueRead.loading && queueRead.value?.count
      ? queueRead.value
      : null;
  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    searchToggle.current?.focus();
  };
  const CourseActions = selected ? "details" : "div";
  const toolbar = (
    <div className="course-browser-toolbar">
      {selected ? (
        <>
          <h1 className="selected-course-title">
            <CourseSprig tone={courseTone(selected.id)} />
            <span>{selected.name}</span>
          </h1>
          <CoursePicker
            courses={data.courses}
            selectedId={selected.id}
            onSelect={(course) =>
              navigate({
                course,
                file: "",
                mid: "",
                ctab: "materials",
                week: "all",
                type: "all",
                tpage: 1,
                tdetail: "",
                q: "",
                page: 1,
                fpage: 1,
              })
            }
          />
        </>
      ) : (
        <h2>{data.courses.length ? "选择课程" : "建一门课，开始整理资料"}</h2>
      )}
      <CourseActions className="course-actions">
        {selected && <DisclosureSummary>更多操作</DisclosureSummary>}
        {selected && (
          <div className="course-dossier-top">
            <div className="course-dossier-badges">
              {selected.code?.trim().toLowerCase() !==
                selected.name.trim().toLowerCase() && (
                <span className="course-dossier-code">
                  {accountPreview ? selected.code || "我的课程" : selected.id}
                </span>
              )}
              {selected.semester && (
                <span className="course-dossier-semester">
                  {/^\d+$/.test(selected.semester.trim())
                    ? `第 ${selected.semester.trim()} 学期`
                    : selected.semester}
                </span>
              )}
            </div>
          </div>
        )}
        <div
          className="course-toolbar-row"
          onKeyDown={(event) => {
            if (
              event.key !== "Escape" ||
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              !moreOpen ||
              !event.currentTarget.contains(event.target as Node)
            )
              return;
            event.preventDefault();
            setMoreOpen(false);
            moreToggle.current?.focus();
          }}
        >
          {selected && (
            <Button
              variant="ghost"
              onClick={() =>
                navigate({ course: "", file: "", ctab: "materials", mid: "" })
              }
            >
              <ArrowLeft size={16} aria-hidden="true" />
              所有课程
            </Button>
          )}

          {selected && onCreateTask && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => onCreateTask(selected.id)}
            >
              <Plus size={16} aria-hidden="true" />
              新增待办
            </Button>
          )}
          {canUseIntake(principal ?? null, "own:uploads:write") && (
            <div className="course-create-disclosure">
              <Dialog
                open={courseCreateOpen}
                onOpenChange={(open) => {
                  if (open) {
                    setCourseCloseNotice("");
                    setCourseCreateOpen(true);
                  } else closeCourseCreator();
                }}
              >
                <DialogTrigger asChild>
                  <Button
                    type="button"
                    variant="default"
                    data-first-practice="open-course"
                  >
                    <Plus size={16} aria-hidden="true" />
                    新建课程
                  </Button>
                </DialogTrigger>
                <DialogContent
                  className="paper-workbench short-form-card course-create-dialog"
                  closeButtonLabel="关闭新建课程"
                  aria-describedby={undefined}
                >
                  <DialogHeader>
                    <DialogTitle>新建课程</DialogTitle>
                  </DialogHeader>
                  <CourseCreator
                    key={principal?.accountId ?? "no-account"}
                    accountId={principal?.accountId ?? ""}
                    csrfToken={csrfToken}
                    onDraftChange={registerCourseDraft}
                    onCancel={closeCourseCreator}
                    onCreated={(course) => {
                      registerCourseDraft("");
                      setCourseCloseNotice("");
                      setCourseCreateOpen(false);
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
                  {courseCloseNotice && (
                    <p className="short-form-notice" role="status">
                      {courseCloseNotice}
                    </p>
                  )}
                </DialogContent>
              </Dialog>
            </div>
          )}
          {onExams && (
            <Button type="button" variant="outline" onClick={onExams}>
              <ScrollText size={16} aria-hidden="true" />
              备考
            </Button>
          )}
          {onProcessing && (
            <Button
              type="button"
              variant="outline"
              onClick={onProcessing}
              className="catalog-queue"
              aria-label="处理队列"
              aria-describedby={pending ? queueDescription : undefined}
              title={
                pending?.partial
                  ? `队列还有更多记录，至少 ${pending.count} 项待处理`
                  : undefined
              }
            >
              <ListTodo size={16} aria-hidden="true" />
              {pending ? (
                <span id={queueDescription}>
                  <span className="catalog-queue-label">处理队列 · </span>
                  待处理 {pending.count}
                  {pending.partial ? "+" : ""}
                </span>
              ) : (
                "处理队列"
              )}
            </Button>
          )}
          {!selected && data.courses.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              className="catalog-toggle"
              ref={searchToggle}
              aria-controls={catalogSearch}
              aria-expanded={searchVisible}
              aria-label={
                searchVisible
                  ? query
                    ? "清除并收起课程搜索"
                    : "收起课程搜索"
                  : "搜索课程"
              }
              onClick={() => {
                if (searchVisible) return closeSearch();
                setMoreOpen(false);
                setSearchOpen(true);
                requestAnimationFrame(() =>
                  document.getElementById(catalogSearch)?.focus(),
                );
              }}
            >
              {searchVisible ? (
                <X aria-hidden="true" />
              ) : (
                <Search aria-hidden="true" />
              )}
            </Button>
          )}
          {!selected && (onMonitor || canManage) && (
            <Button
              type="button"
              variant="ghost"
              className="catalog-toggle"
              ref={moreToggle}
              aria-controls={secondaryId}
              aria-expanded={moreOpen}
              aria-label="更多课程操作"
              onClick={() => setMoreOpen(!moreOpen)}
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          )}
          <div
            className="catalog-secondary"
            id={secondaryId}
            data-open={moreOpen}
          >
            {!selected && onMonitor && (
              <Button type="button" variant="outline" onClick={onMonitor}>
                <ChartColumn size={16} aria-hidden="true" />
                掌握情况
              </Button>
            )}
            {canManage && (
              <CoursePreferencesPanel
                key={accountId}
                accountId={accountId}
                csrfToken={csrfToken}
                refreshKey={privateCourses
                  .map((course) => course.courseId)
                  .sort()
                  .join(",")}
                onPreferences={onPreferences}
                onSaved={onCoursePreferenceSaved}
              />
            )}
          </div>
        </div>
        {selected && (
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
                  <ControlIcon icon={ChartColumn} />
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
          </div>
        )}
      </CourseActions>
    </div>
  );
  const markdown = !!preview?.name.toLowerCase().endsWith(".md");
  return (
    <div
      className={`course-browser course-selection-browser${selected ? " has-selection" : ""}`}
    >
      {selected ? (
        toolbar
      ) : (
        <div className="studio-catalog-shell">
          {toolbar}
          <div className="course-layout">
            <CoursePicker
              courses={data.courses}
              catalog={{
                id: catalogSearch,
                open: searchVisible,
                query,
                setQuery,
                close: closeSearch,
              }}
              onSelect={(course) =>
                navigate({
                  course,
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
            />
          </div>
        </div>
      )}
      {leaveError && (
        <p className="error-box" role="alert">
          {leaveError}
        </p>
      )}
      {location.file && !preview && (
        <p role="alert" className="danger">
          定位的资料不存在或当前账号无权读取。请选择现有资料。
        </p>
      )}
      {selected ? (
        <section className="files-panel">
          <div
            className="course-dossier-hero"
            data-spine-tone={courseTone(selected.id)}
          >
            <div className="course-dossier-inner">
              <nav className="course-tabs" aria-label="课程分区">
                {[
                  ["materials", "资料"],
                  ["tasks", "任务"],
                ].map(([ctab, label]) => (
                  <Button
                    key={ctab}
                    data-first-practice={
                      ctab === "materials" ? "course-materials" : undefined
                    }
                    disabled={ctab === "practice" && practiceDisabled}
                    variant={location.ctab === ctab ? "default" : "outline"}
                    aria-current={location.ctab === ctab ? "page" : undefined}
                    onClick={() => navigate({ ctab })}
                  >
                    <ControlIcon
                      icon={ctab === "materials" ? FolderOpen : ListTodo}
                    />
                    {label}
                    {ctab === "practice" && practiceDisabled ? " · 未开放" : ""}
                  </Button>
                ))}
              </nav>
            </div>
          </div>
          {!["materials", "tasks"].includes(location.ctab) && (
            <div className="retired-feature-note" role="status">
              <p>
                这个课程分区已调整。课程资料与任务保留在本页，已保存的练习与反馈请到练习记录查看。
              </p>
              <Button onClick={() => navigate({ ctab: "materials" })}>
                <ControlIcon icon={FolderOpen} />
                查看课程资料
              </Button>
              {onHistory && (
                <Button variant="outline" onClick={() => onHistory("")}>
                  <ControlIcon icon={History} />
                  查看练习记录
                </Button>
              )}
            </div>
          )}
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
            <div className="course-files-sheet">
              {selected.files.length > 0 && (
                <div className="course-files-sheet-header">
                  <h3 className="legacy-files-heading">课程讲义与文件</h3>
                  <span className="course-files-count">
                    {filtered.length} / {selected.files.length} 份资料
                  </span>
                </div>
              )}
              <div className="files-toolbar" hidden={catalogOnly(selected.id)}>
                <DebouncedSearchInput
                  aria-label="搜索文件名"
                  placeholder="搜索文件名关键词…"
                  value={location.q}
                  maxLength={100}
                  onCommit={(q) => navigate({ q, fpage: 1 }, true, false)}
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
                        {w === "长期资料"
                          ? w
                          : w.replace(/^Week\s*(\d+)$/, "第 $1 周")}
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
                        {typeNames[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {filtered.length ? (
                <div className="file-list">
                  {paged.map((f) => {
                    const ext = f.name.split(".").pop()?.toUpperCase() || "DOC";
                    return (
                      <button
                        className="file-row"
                        data-study-file={f.path}
                        data-file-ext={ext}
                        key={f.path}
                        onClick={(event) => {
                          if (!navigate({ file: f.path, page: 1 })) return;
                          readerTrigger.current = event.currentTarget;
                          if (f.path !== location.file)
                            setContent({ path: "" });
                        }}
                      >
                        <span className="file-ext-badge" aria-hidden="true">
                          {ext.slice(0, 4)}
                        </span>
                        <div className="file-row-copy">
                          <strong>{f.name}</strong>
                          <span>
                            {f.week} · {typeNames[studyFileType(f.name)]} ·{" "}
                            {f.size < 1024
                              ? `${f.size} B`
                              : `${Math.round(f.size / 1024)} KB`}
                          </span>
                        </div>
                        <span className="file-action">打开阅读 →</span>
                      </button>
                    );
                  })}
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
                      <ControlIcon icon={FilterX} />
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
            </div>
          )}
        </section>
      ) : !nativeAccount ? (
        <div className="empty-state">
          <BookOpen />
          <h3>
            {accountPreview && !data.courses.length
              ? "你的课程空间还是空的"
              : "选择一门课程，打开资料"}
          </h3>
          <p>
            {accountPreview && !data.courses.length
              ? "点击“新建课程”填写课程名称。创建后上传课件并保存，再从这份资料进入练习；没有题目时可按提示生成。"
              : "课件、整理笔记和原始转录均可按文件名、周次和类型查找。"}
          </p>
        </div>
      ) : null}
      <StudioCompanionDrawer
        width="wide"
        title={preview?.name}
        description={<>{preview?.week} · 原始资料按原文件展示</>}
        open={!!preview}
        onOpenChange={(open) => {
          if (!open && navigate({ file: "", page: 1 }))
            setContent({ path: "" });
        }}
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
                <ControlIcon icon={RefreshCw} />
                重试读取
              </Button>
            </div>
          ) : (
            <div className="markdown-reader">
              <StudyMarkdown
                components={{
                  a: ({ href, children }) => {
                    let url = href || "";
                    if (url && !/^https?:/.test(url) && !url.startsWith("#")) {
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
      </StudioCompanionDrawer>
    </div>
  );
}
