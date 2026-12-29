"use client";
import "./plan.css";
import { TaskOrigin } from "./task-origin";
import { ChoiceBar } from "../components/studio/workspace";
import { DisclosureSummary } from "../components/disclosure-summary";
import {
  useMemo,
  type ComponentProps,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useId,
} from "react";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import { ControlIcon } from "../components/control-icon";
import {
  Trash2,
  CalendarDays,
  CheckCircle2,
  Columns3,
  Eye,
  FileText,
  List,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { ActionControl } from "@/components/action-control";
import { beginPending } from "@/hooks/use-action-pending";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { TaskDetailResponse } from "@/lib/task-detail-types";
import { ReviewTaskAction } from "./account/ReviewTaskDialog";
import { TaskMaterialUnlink } from "./task-material-unlink";
import { TaskMaterialLink } from "./task-material-link";
import { TaskPracticeSource } from "./task-practice-source";
import { ReviewLinkedTaskStart } from "./learning/ReviewLinkedTaskStart";
import type { Data, Task } from "@/lib/workbench-types";
import { taskCourseLabel } from "@/lib/task-course-label";
import { equal } from "@/lib/tasks.mjs";
import { sitePatchValues } from "@/lib/site-tasks.mjs";
import {
  taskDuePresentation,
  taskDateInput,
  taskDateKind,
  taskDateFromEditor,
} from "@/lib/task-due-time.mjs";
import { confirmedSiteTask, type TaskSaveInput } from "@/lib/site-task-save";
import "./tasks.css";
import type { WorkbenchLocation } from "@/hooks/use-workbench-location";
import {
  clampPage,
  taskRouteId,
  locationHref,
  locationDefaults,
} from "@/lib/workbench-state.mjs";
import { ListPagination } from "./list-pagination";
import {
  uuid,
  type TrustedPrincipal,
  type Capability,
} from "../lib/stage2-contracts";
export type Stage2TaskAccess = {
  accountId: string;
  csrfToken?: string;
  capabilities: readonly Capability[];
  saveTask: (input: TaskSaveInput, signal: AbortSignal) => Promise<Response>;
};
const taskStatus = (task: Task) =>
  task.savedAt
    ? "已保存"
    : task.syncStatus === "legacy-draft"
      ? "未保存草稿"
      : task.legacyPending
        ? "保存状态待确认"
        : "已有任务";
class SaveError extends Error {
  constructor(
    message: string,
    readonly uncertain = false,
  ) {
    super(message);
  }
}
type Form = {
  title: string;
  due: string;
  start: string;
  dueKind: string;
  startKind: string;
  courseId: string;
  type: string;
  optional: boolean;
};
const blank: Form = {
  title: "",
  due: "",
  start: "",
  dueKind: "date",
  startKind: "none",
  courseId: "",
  type: "事务",
  optional: false,
};
function shiftDay(day: string, offset: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
type AccountTasksProps = Omit<
  ComponentProps<typeof TasksView>,
  "stage2Access"
> & {
  principal: TrustedPrincipal | null;
  csrfToken: string | null;
};
// The integrator mounts this only with /v2/me and the actor's own task data.
// Account/authorization changes replace the editor memory and retry context.
export function AccountTasksView({
  principal,
  csrfToken,
  ...props
}: AccountTasksProps) {
  const account = principal?.kind === "account" ? principal : null;
  const scope = account
    ? JSON.stringify([account.accountId, account.grantRevision])
    : "unavailable";
  const access = useMemo(() => {
    if (
      !account ||
      !uuid.safeParse(account.accountId).success ||
      account.dataOwner !== account.accountId ||
      !csrfToken ||
      !/^[a-f0-9]{64}$/.test(csrfToken)
    )
      return undefined;
    return {
      accountId: account.accountId,
      csrfToken,
      capabilities: account.capabilities,
      saveTask: (input: TaskSaveInput, signal: AbortSignal) =>
        fetch("/api/local/v2/tasks/save", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-CSRF": csrfToken,
          },
          body: JSON.stringify(input),
          signal,
        }),
    };
  }, [account, csrfToken]);
  return <TasksView key={scope} {...props} stage2Access={access} />;
}

export function TasksView({
  taskCatalog = [],
  catalogPending = false,
  initialTask,
  onTaskConsumed,
  data,
  onChanged,
  course = "",
  compact = false,
  onProtectionChange,
  onConfirmLeave,
  location,
  navigate,
  stage2Access,
}: {
  catalogPending?: boolean;
  taskCatalog?: readonly import("@/lib/stage2-contracts").CourseIdentity[];
  initialTask?: {
    id: string;
    review: boolean;
    due: string;
    courseId: string;
    manageId?: string;
    title?: string;
  };
  onTaskConsumed?: () => void;
  data: Data;
  onChanged: () => void;
  course?: string;
  compact?: boolean;
  onProtectionChange?: (
    v: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
  onConfirmLeave?: (
    message: string,
    destructive: boolean,
    ids?: string[],
  ) => boolean;
  location: WorkbenchLocation;
  navigate: (
    patch: Partial<WorkbenchLocation>,
    replace?: boolean,
    check?: boolean,
  ) => boolean;
  stage2Access?: Stage2TaskAccess;
}) {
  // A display hint only. The injected v2 transport still authenticates and
  // authorizes every mutation on the server; old callers receive no new path.
  const stage2Write =
    data.userRole !== "preview" &&
    stage2Access?.accountId === data.account?.id &&
    stage2Access?.capabilities.includes("own:tasks:write") === true;
  const accountPreview =
      !stage2Write &&
      (data.accountPreview === true || data.userRole === "user"),
    preview =
      data.userRole === "preview" ||
      accountPreview ||
      (!stage2Write && data.previewDisabled?.includes("tasks-write") === true),
    storageReady =
      data.storageMode === "cloud" &&
      data.taskSync?.authority === "website" &&
      data.taskSync.schemaReady === true,
    showingDeviceCache = data.readWarnings?.some(
      (warning) => warning.area === "device-cache",
    ),
    ready = storageReady && !showingDeviceCache,
    canWrite =
      !catalogPending &&
      !preview &&
      (stage2Write || data.userRole === "admin") &&
      ready;
  const mode = location.tview,
    filter = location.tcourse,
    q = location.tq;
  const [pendingTask, setPendingTask] = useState<{
    id: string;
    field: "completed" | "archived";
    value: boolean;
  } | null>(null);
  const [confirmedTasks, setConfirmedTasks] = useState<
    Record<string, { baseVersions: Array<string | undefined>; task: Task }>
  >({});
  // Resolve a one-shot report action against this account's live task list.
  // A missing id must never open the new-task editor.
  const [initialReview] = useState(() =>
    initialTask?.manageId
      ? data.tasks.find(
          (t) => t.reviewLink && taskRouteId(t) === initialTask.manageId,
        )
      : undefined,
  );
  const [quickTaskId, setQuickTaskId] = useState(
    initialReview ? taskRouteId(initialReview) : "",
  );
  const [showArchived, setShowArchived] = useState(
    Boolean(initialReview?.archived),
  );
  const [noteDraft, setNoteDraft] = useState(initialReview?.notes ?? "");
  const [noteBase, setNoteBase] = useState<Task | null>(initialReview ?? null);
  const [noteError, setNoteError] = useState("");
  const [quickSource, setQuickSource] = useState<{
    id: string;
    source?: TaskDetailResponse["source"];
    error?: string;
  }>({ id: "" });
  const [sourceRetry, setSourceRetry] = useState(0);
  const noteDirtyRef = useRef(false);
  const noteEpoch = useRef(0);
  const quickHeading = useRef<HTMLHeadingElement>(null);
  const [taskError, setTaskError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [completedPage, setCompletedPage] = useState(1);
  // Private courses can arrive before the workspace snapshot after creation.
  const taskCourses = [
    ...data.courses,
    ...taskCatalog
      .filter(
        (c) =>
          !data.courses.some(
            (d) =>
              d.id === c.courseId ||
              c.aliases.some((a) => a.source === "legacy" && a.value === d.id),
          ),
      )
      .map((c) => ({ id: c.courseId, name: c.name, code: c.code })),
  ];
  const filterPanel = useId();
  const filterToggle = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const filterSearch = useRef<HTMLInputElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [launch] = useState(() =>
    canWrite && !initialTask?.manageId ? initialTask : undefined,
  );
  const [reviewId, setReviewId] = useState(
    launch?.review ? launch.id : undefined,
  );
  useEffect(() => {
    if (initialTask) onTaskConsumed?.();
  }, [initialTask, onTaskConsumed]);
  const [agendaDate, setAgendaDate] = useState("");
  const [range, setRange] = useState("all");
  const [undo, setUndo] = useState<Task | null>(null);
  const [show, setShow] = useState(!!launch),
    [editing, setEditing] = useState<Task | null>(null),
    [form, setForm] = useState<Form>(() =>
      launch
        ? {
            ...blank,
            courseId: launch.courseId,
            title: launch.title ?? "",
            due: launch.review ? shiftDay(data.today, 1) : launch.due,
          }
        : blank,
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState<
      string | { taskId: string; message: string }
    >(""),
    [attempted, setAttempted] = useState(false),
    [uncertain, setUncertain] = useState(false);
  const busyRef = useRef(false),
    liveRef = useRef(true),
    requestsRef = useRef(new Set<AbortController>()),
    attempts = useRef(new Map<string, string>()),
    editorAttempt = useRef<{ fingerprint: string; opId: string } | null>(null),
    editorId = useRef(launch ? "task-editor:global:new:" + launch.id : ""),
    [initialForm, setInitialForm] = useState<Form>(form);
  useLayoutEffect(() => {
    liveRef.current = true;
    const requests = requestsRef.current;
    return () => {
      liveRef.current = false;
      for (const request of requests) request.abort();
      requests.clear();
    };
  }, []);
  const dirty = show && !equal(form, initialForm),
    notesDirty = !!quickTaskId && noteDraft !== (noteBase?.notes ?? ""),
    protectedNotes = !!quickTaskId && (notesDirty || busy || attempted),
    protectedEditor = (show && (dirty || busy || attempted)) || protectedNotes,
    editorContent = JSON.stringify([form, quickTaskId ? noteDraft : null]);
  const taskSearch = useDebouncedSearch(q, (tq) =>
    navigate({ tq, tpage: 1 }, true, !protectedEditor),
  );
  useLayoutEffect(() => {
    noteDirtyRef.current = notesDirty || attempted || dirty;
  }, [notesDirty, attempted, dirty]);
  function openQuick(t: Task) {
    if (!mayDiscardEditor()) return;
    noteEpoch.current++;
    setQuickTaskId(taskRouteId(t));
    setQuickSource({ id: taskRouteId(t) });
    setNoteBase(t);
    setNoteDraft(t.notes ?? "");
    setNoteError("");
    setAttempted(false);
    setUncertain(false);
    editorAttempt.current = null;
  }
  function closeQuick() {
    if (!mayDiscardEditor()) return false;
    setQuickTaskId("");
    setEditing(null);
    setShow(false);
    setError("");
    setAttempted(false);
    setUncertain(false);
    return true;
  }
  const canReadDetails = data.userRole !== "preview";
  function openDetail(t: Task, discardChecked = false) {
    const id = taskRouteId(t);
    if (canReadDetails && id && (discardChecked || mayDiscardEditor()))
      navigate(
        { view: "tasks", troute: id, tdetail: "" },
        false,
        !protectedEditor,
      );
  }
  const change = (patch: Partial<WorkbenchLocation>, replace = false) =>
    navigate({ ...patch, tpage: 1 }, replace, !protectedEditor);
  function mayDiscardEditor() {
    if (!show) {
      if (!protectedNotes) return true;
      if (busyRef.current) {
        setNoteError("正在保存，请稍候再关闭。");
        return false;
      }
      const message = "当前任务尚未保存，确定退出吗？未保存的内容将丢失。";
      return onConfirmLeave
        ? onConfirmLeave(message, true, ["task-notes:" + quickTaskId])
        : window.confirm(message);
    }
    if (busyRef.current) {
      setError("正在保存…");
      return false;
    }
    if (
      (dirty || notesDirty || attempted) &&
      !(onConfirmLeave
        ? onConfirmLeave(
            "当前任务尚未保存，确定退出吗？未保存的内容将丢失。",
            true,
            [editorId.current],
          )
        : window.confirm("当前任务尚未保存，确定退出吗？未保存的内容将丢失。"))
    ) {
      setError("已保留当前任务表单。请先保存，再关闭或切换任务。");
      return false;
    }
    return true;
  }
  function closeEditor() {
    if (!mayDiscardEditor()) return;
    setQuickTaskId("");
    setShow(false);
    setError("");
    setEditing(null);
    setForm(blank);
    editorAttempt.current = null;
    setAttempted(false);
    setUncertain(false);
  }
  const month = location.month || data.today.slice(0, 7);
  useLayoutEffect(() => {
    onProtectionChange?.(
      protectedEditor,
      show
        ? [{ id: editorId.current, content: editorContent }]
        : protectedNotes
          ? [{ id: "task-notes:" + quickTaskId, content: noteDraft }]
          : [],
    );
  }, [
    show,
    protectedEditor,
    editorContent,
    onProtectionChange,
    protectedNotes,
    quickTaskId,
    noteDraft,
  ]);
  useEffect(() => () => onProtectionChange?.(false, []), [onProtectionChange]);
  const [scope, setScope] = useState<"all" | "tasks" | "review">("all");
  const searchedTasks = data.tasks
    .map((task) => {
      const saved = confirmedTasks[taskRouteId(task)];
      return saved?.baseVersions.includes(task.version) ? saved.task : task;
    })
    .filter(
      (t) =>
        (!(course || filter) ||
          (t.courseIds || []).includes(course || filter) ||
          (t.courses || []).includes(course || filter) ||
          t.course === (course || filter)) &&
        t.title.toLowerCase().includes(q.toLowerCase()),
    );
  const allMatchingTasks = searchedTasks.filter(
    (t) => scope === "all" || (scope === "review") === Boolean(t.reviewLink),
  );
  const archivedCount = allMatchingTasks.filter(
    (t) =>
      t.archived &&
      (location.tshow === "all" || (location.tshow === "done") === t.completed),
  ).length;
  const matchingTasks = allMatchingTasks.filter(
    (t) => !!t.archived === showArchived,
  );
  const dueViews = new Map(
    matchingTasks.map((task) => [task, taskDuePresentation(task.due)]),
  );
  const weekEnd = new Date(data.today + "T00:00:00Z");
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const weekEndDate = weekEnd.toISOString().slice(0, 10);
  const groupKey = (t: Task) => {
    const due = dueViews.get(t);
    return !due ? "undated" : due.date <= weekEndDate ? "soon" : "later";
  };
  const groups = [
    { key: "soon", title: "临近截止", hint: "含已过截止 · 未来 7 天" },
    { key: "later", title: "之后安排", hint: "7 天以后截止" },
    { key: "undated", title: "无截止日期", hint: "未设置或日期待核对" },
  ];
  const tomorrow = shiftDay(data.today, 1);
  const inRange = (task: Task, key: string) => {
    const day = dueViews.get(task)?.date;
    if (key === "all") return true;
    if (key === "undated") return !day;
    if (!day) return false;
    if (key === "late") return day < data.today;
    if (key === "today") return day === data.today;
    return day > data.today && day <= weekEndDate;
  };
  const activeRange =
    mode === "list" && !showArchived && location.tshow === "open"
      ? range
      : "all";
  const sorted = matchingTasks
    .filter((t) => inRange(t, activeRange))
    .sort((a, b) => {
      const aDue = dueViews.get(a),
        bDue = dueViews.get(b);
      return aDue && bDue
        ? aDue.sortKey.localeCompare(bDue.sortKey)
        : aDue
          ? -1
          : bDue
            ? 1
            : 0;
    });
  const openTasks = sorted.filter((t) => !t.completed),
    doneTasks = sorted.filter((t) => t.completed),
    tasks =
      location.tshow === "done"
        ? doneTasks
        : location.tshow === "all"
          ? sorted
          : openTasks,
    // Completed work has its own section and pagination. It never
    // takes the place of an actionable task on the current page.
    mainTasks = location.tshow === "done" ? doneTasks : openTasks,
    monthTasks = tasks.filter((t) => dueViews.get(t)?.month === month),
    pageTasks = mode === "calendar" ? monthTasks : mainTasks;
  const page = clampPage(location.tpage, Math.ceil(pageTasks.length / 12)),
    paged = pageTasks.slice((page - 1) * 12, page * 12),
    donePage = clampPage(completedPage, Math.ceil(doneTasks.length / 12)),
    pagedDone = doneTasks.slice((donePage - 1) * 12, donePage * 12),
    nextTask =
      !showArchived && location.tshow !== "done"
        ? (mode === "calendar" ? monthTasks : openTasks).find(
            (t) => !t.completed && !t.archived,
          )
        : undefined,
    quickTask = searchedTasks.find((t) => taskRouteId(t) === quickTaskId);
  const dueLabel = (t: Task) => {
    const due = dueViews.get(t);
    if (t.reviewLink) return due ? "复习日 · " + due.display : "待办未定日";
    if (!due) return t.due ? "日期待核对" : "无截止日期";
    const prefix =
      !t.completed && due.date < data.today
        ? "已过截止 · "
        : !t.completed && due.date === data.today
          ? "今天 · "
          : "";
    return prefix + due.display;
  };
  useEffect(() => {
    if (location.tpage !== page) navigate({ tpage: page }, true, false);
  }, [location.tpage, page, navigate]);
  function open(t: Task | null, discardChecked = false, due = data.today) {
    if (!canWrite || t?.reviewLink || (!discardChecked && !mayDiscardEditor()))
      return;
    editorTrigger.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
    editorId.current = `task-editor:${course || "global"}:${t?.pageId || t?.id || "new"}:${crypto.randomUUID()}`;
    setReviewId(undefined);
    setUndo(null);
    setEditing(t);
    editorAttempt.current = null;
    const next = t
      ? {
          title: t.title,
          due: taskDateInput(t.due),
          start: taskDateInput(t.start),
          dueKind: taskDateKind(t.due),
          startKind: taskDateKind(t.start),
          courseId: t.courseIds?.[0] || t.courses?.[0] || t.course || "",
          type: t.type,
          optional: t.optional,
        }
      : { ...blank, due, courseId: course || filter || "" };
    setInitialForm(next);
    setForm(next);
    setAttempted(false);
    setUncertain(false);
    setError("");
    setSuccess("");
    setShow(true);
  }
  async function saveTask(body: TaskSaveInput) {
    if (!canWrite) throw new SaveError("此账号暂未开放任务修改。");
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 25000);
    requestsRef.current.add(controller);
    try {
      const r = stage2Write
        ? await stage2Access!.saveTask(body, controller.signal)
        : await fetch("/api/local/tasks/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
      let d: {
        error?: string;
        saved?: boolean;
        task?: Task;
        operationId?: string;
      };
      try {
        d = await r.json();
      } catch {
        throw new SaveError(
          "保存响应无法确认，请保持本次内容并重试保存。",
          true,
        );
      }
      if (!liveRef.current)
        throw new SaveError(
          "账号或任务页面已改变，本次响应不再用于当前页面。",
          true,
        );
      if (!d || typeof d !== "object" || Array.isArray(d))
        throw new SaveError(
          "保存响应无法确认，请保持本次内容并重试保存。",
          true,
        );
      if (!r.ok)
        throw new SaveError(
          typeof d.error === "string"
            ? d.error
            : r.status >= 500
              ? "保存结果尚未确认。内容已保留，请重试保存。"
              : "保存失败，请核对权限或刷新后重试。",
          r.status >= 500,
        );
      const task = confirmedSiteTask(r.status, d, body, {
        acceptLaterTask: true,
      });
      if (!task)
        throw new SaveError(
          "网站尚未确认本次保存，请保持本次内容并重试保存。",
          true,
        );
      return task;
    } finally {
      requestsRef.current.delete(controller);
      clearTimeout(timer);
    }
  }
  async function submit() {
    if (busyRef.current || !canWrite) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      if (!form.title.trim()) throw new Error("请填写任务名称");
      if (form.dueKind !== "none" && !form.due)
        throw new Error(
          form.dueKind === "time" ? "请选择截止日期和时间" : "请选择截止日期",
        );
      if (form.startKind !== "none" && !form.start)
        throw new Error(
          form.startKind === "time" ? "请选择开始日期和时间" : "请选择开始日期",
        );
      const values = {
        title: form.title,
        due: taskDateFromEditor(form.due, form.dueKind, editing?.due),
        start: taskDateFromEditor(form.start, form.startKind, editing?.start),
        courseIds:
          editing && form.courseId === initialForm.courseId
            ? editing.courseIds || (form.courseId ? [form.courseId] : [])
            : form.courseId
              ? [form.courseId]
              : [],
        type: form.type,
        optional: form.optional,
        ...(editing && quickTaskId && notesDirty ? { notes: noteDraft } : {}),
      };
      const rawPatch = editing
        ? Object.fromEntries(
            Object.entries(values).filter(
              ([k, v]) => !equal(v, editing[k as keyof Task]),
            ),
          )
        : values;
      if (editing && notesDirty && noteBase?.version !== editing.version)
        throw new SaveError("任务已更新，请核对最新内容后再保存。");
      if (editing && !Object.keys(rawPatch).length) {
        if (editing.syncStatus === "legacy-draft")
          rawPatch.title = editing.title;
        else {
          setShow(false);
          return;
        }
      }
      const patch = sitePatchValues(
        rawPatch,
        taskCourses,
        !editing,
        editing,
      ) as Record<string, unknown>;
      const request = {
        kind: editing ? ("update" as const) : ("create" as const),
        pageId: editing ? taskRouteId(editing) : undefined,
        baseVersion: editing?.version,
        patch,
      };
      const fingerprint = JSON.stringify(request);
      if (uncertain && editorAttempt.current?.fingerprint !== fingerprint)
        throw new SaveError(
          "上次保存结果尚未确认，请先重试原内容或刷新核对。",
          true,
        );
      if (editorAttempt.current?.fingerprint !== fingerprint)
        editorAttempt.current = { fingerprint, opId: crypto.randomUUID() };
      setAttempted(true);
      const saved = await saveTask({
        ...request,
        opId: editorAttempt.current!.opId,
      });
      setShow(false);
      setQuickTaskId("");
      if (!editing) setRange("all");
      setAttempted(false);
      setUncertain(false);
      const changedLater = Object.entries(patch).some(
        ([key, value]) => !equal(saved[key as keyof Task], value),
      );
      setSuccess(
        changedLater
          ? `原操作已保存，“${saved.title}”随后又有更新，请核对当前状态。`
          : { taskId: taskRouteId(saved), message: `“${saved.title}”已保存。` },
      );
      onChanged();
    } catch (e) {
      setUncertain(
        e instanceof SaveError
          ? e.uncertain
          : e instanceof TypeError ||
              (e instanceof Error && e.name === "AbortError"),
      );
      setError(
        e instanceof TypeError ||
          (e instanceof Error && e.name === "AbortError")
          ? "保存结果尚未确认。内容已保留，请重试保存。"
          : e instanceof Error
            ? e.message
            : "保存失败",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function saveNotes() {
    if (
      !noteBase ||
      !canEdit(noteBase) ||
      busyRef.current ||
      (!notesDirty && !attempted)
    )
      return;
    busyRef.current = true;
    noteEpoch.current++;
    setBusy(true);
    setNoteError("");
    setSuccess("");
    const request = {
      kind: "update" as const,
      pageId: taskRouteId(noteBase),
      baseVersion: noteBase.version,
      patch: { notes: noteDraft },
    };
    const fingerprint = JSON.stringify(request);
    if (editorAttempt.current?.fingerprint !== fingerprint)
      editorAttempt.current = { fingerprint, opId: crypto.randomUUID() };
    setAttempted(true);
    try {
      const saved = await saveTask({
        ...request,
        opId: editorAttempt.current.opId,
      });
      setUndo(null);
      setConfirmedTasks((previous) => {
        const id = taskRouteId(saved),
          prior = previous[id];
        return {
          ...previous,
          [id]: {
            baseVersions:
              prior?.task.version === noteBase.version
                ? [...prior.baseVersions, noteBase.version]
                : [noteBase.version],
            task: saved,
          },
        };
      });
      setNoteBase(saved);
      setNoteDraft(saved.notes ?? "");
      setAttempted(false);
      setUncertain(false);
      setSuccess(
        saved.notes !== noteDraft
          ? "原备注已保存，任务随后又有更新，已显示当前备注。"
          : "备注已保存。",
      );
      onChanged();
    } catch (e) {
      setUncertain(
        e instanceof SaveError
          ? e.uncertain
          : e instanceof TypeError ||
              (e instanceof Error && e.name === "AbortError"),
      );
      setNoteError(
        (e instanceof Error ? e.message : "备注保存失败") + " 备注草稿已保留。",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!quickTaskId || !canReadDetails) return;
    const controller = new AbortController();
    let current = true;
    const epoch = noteEpoch.current;
    const timer = setTimeout(() => controller.abort(), 15000);
    void (async () => {
      try {
        const response = await fetch(
          "/api/local/tasks/detail?id=" + encodeURIComponent(quickTaskId),
          { signal: controller.signal, cache: "no-store" },
        );
        if (response.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        if (!response.ok) throw new Error("来源暂时无法读取");
        const reply = (await response.json()) as TaskDetailResponse;
        const expectedOwner =
          data.userRole === "user" ? data.account?.id : "legacy:admin";
        if (
          reply.ownerId !== expectedOwner ||
          !reply.task ||
          taskRouteId(reply.task) !== quickTaskId ||
          !reply.source
        )
          throw new Error("来源归属无法确认");
        if (!current) return;
        setQuickSource({ id: quickTaskId, source: reply.source });
        if (
          noteEpoch.current === epoch &&
          !noteDirtyRef.current &&
          !busyRef.current &&
          typeof reply.task.version === "string"
        ) {
          setNoteBase(reply.task);
          setNoteDraft(reply.task.notes ?? "");
        }
      } catch {
        if (current)
          setQuickSource({ id: quickTaskId, error: "来源暂时无法读取" });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    quickTaskId,
    sourceRetry,
    canReadDetails,
    data.userRole,
    data.account?.id,
  ]);
  async function mutateTask(t: Task, field: "completed" | "archived") {
    if (
      busyRef.current ||
      (field === "completed" && t.reviewLink) ||
      !(field === "archived" ? canMove(t) : canEdit(t))
    )
      return;
    busyRef.current = true;
    beginPending(() => {
      setBusy(true);
      setError("");
      setTaskError(null);
      setSuccess("");
      setPendingTask({ id: taskRouteId(t), field, value: !t[field] });
    });
    try {
      const request = {
        kind: "update" as const,
        pageId: taskRouteId(t),
        baseVersion: t.version,
        patch: { [field]: !t[field] },
      };
      const fingerprint = JSON.stringify(request);
      if (!attempts.current.has(fingerprint))
        attempts.current.set(fingerprint, crypto.randomUUID());
      const saved = await saveTask({
        ...request,
        opId: attempts.current.get(fingerprint)!,
      });
      setUndo(
        field === "completed" &&
          saved.completed &&
          saved.completed === request.patch[field]
          ? saved
          : null,
      );
      setConfirmedTasks((previous) => {
        const id = taskRouteId(saved),
          prior = previous[id];
        // A follow-up action can finish before the parent refresh. Keep each
        // acknowledged predecessor from replacing the latest confirmed result.
        const baseVersions =
          prior?.task.version === t.version
            ? [...prior.baseVersions, t.version]
            : [t.version];
        return { ...previous, [id]: { baseVersions, task: saved } };
      });
      setSuccess(
        saved[field] !== request.patch[field]
          ? `原操作已保存，“${saved.title}”随后又有更新，请核对当前状态。`
          : field === "archived"
            ? saved.reviewLink && !saved.completed && saved.archived
              ? "已取消复习安排，作答已保留。可从回收站恢复。"
              : `“${saved.title}”${saved.archived ? "已移入回收站，可恢复" : "已恢复"}。`
            : `“${saved.title}”${saved.completed ? "已完成" : "已重新打开"}，已保存。`,
      );
      onChanged();
    } catch (e) {
      const message =
        e instanceof Error && e.name === "AbortError"
          ? "保存响应超时，结果尚未确认；请重试同一操作或刷新核对。"
          : e instanceof Error
            ? e.message
            : "操作失败";
      setError(message);
      setTaskError({ id: taskRouteId(t), message });
    } finally {
      busyRef.current = false;
      setBusy(false);
      setPendingTask(null);
    }
  }
  const canMove = (t: Task) => canWrite && !!t.version && !!taskRouteId(t);
  const canEdit = (t: Task) => !t.archived && canMove(t);
  const blockedReason = (
    t: Task | null,
    kind: "edit" | "remove" | "create",
  ) => {
    if (busy) return "正在保存，请稍候";
    if (catalogPending)
      return "课程目录尚未就绪，列表中的新增和编辑功能暂不可用";
    if (kind === "create") {
      if (canWrite) return undefined;
      return showingDeviceCache ? "正在同步任务…" : "当前不能新增任务";
    }
    if (!t) return undefined;
    if (kind === "remove" && protectedEditor) return "请先保存或关闭编辑";
    if (t.archived) return "请先从回收站恢复任务";
    if (!canWrite) return "当前不能修改任务";
    if (!t.version || !taskRouteId(t)) return "任务版本尚未确认，请先刷新任务";
    return undefined;
  };
  function archiveProps(t: Task) {
    const disabled = !canMove(t) || busy || protectedEditor;
    return {
      task: t,
      pending:
        pendingTask?.id === taskRouteId(t) && pendingTask?.field === "archived",
      disabled,
      title: disabled ? blockedReason(t, "remove") : undefined,
    };
  }
  const GroupHeading = compact ? "h3" : "h2";
  const reviewAction = (task: Task) =>
    stage2Write &&
    stage2Access?.csrfToken &&
    task.reviewLink &&
    !task.completed &&
    !task.archived ? (
      <ReviewTaskAction
        task={task}
        accountId={stage2Access.accountId}
        csrfToken={stage2Access.csrfToken}
        disabled={!canEdit(task) || busy || protectedEditor}
        onChanged={onChanged}
      />
    ) : null;
  const startLinked = (task: Task) =>
    task.reviewLink &&
    !task.completed &&
    !task.archived &&
    stage2Access?.csrfToken ? (
      <ReviewLinkedTaskStart
        compact
        accountId={stage2Access.accountId}
        csrfToken={stage2Access.csrfToken}
        sessionId={task.reviewLink.sessionId}
        answerId={task.reviewLink.answerId}
        onOpen={(sessionId) =>
          navigate({
            view: "practice",
            mode: "recall",
            psid: sessionId,
            mid: "",
            pbsid: "",
            pbaid: "",
            pbinvalid: false,
          })
        }
      />
    ) : null;
  const refreshMaterials = () => {
    setQuickSource({ id: quickTaskId });
    setSourceRetry((v) => v + 1);
    onChanged();
  };
  const openMaterial = (materialVersionId: string, courseId: string) => {
    if (closeQuick())
      navigate({
        view: "courses",
        course: courseId,
        mid: materialVersionId,
        ctab: "materials",
      });
  };
  const editorFields = (
    <fieldset disabled={busy || uncertain}>
      <label className="task-title-field">
        要做什么
        <input
          placeholder={
            reviewId ? "明天合上讲义，我想再试试……" : "写下具体的一件事"
          }
          aria-label="任务名称"
          value={form.title}
          maxLength={200}
          onChange={(e) => setForm({ ...form, title: e.target.value })}
        />
      </label>
      <label>
        课程
        <select
          aria-label="任务课程"
          value={form.courseId}
          onChange={(e) => setForm({ ...form, courseId: e.target.value })}
        >
          <option value="">无课程关联</option>
          {form.courseId &&
            !taskCourses.some((c) => c.id === form.courseId) && (
              <option value={form.courseId}>历史课程关联 · 原样保留</option>
            )}
          {taskCourses.map((c) => (
            <option key={c.id} value={c.id}>
              {taskCourseLabel({ course: c.id }, taskCourses)}
            </option>
          ))}
        </select>
      </label>
      <div
        className="deadline-shortcuts"
        role="group"
        aria-label="快速选择截止日期"
      >
        {[
          [data.today, "今天"],
          [tomorrow, "明天"],
          [shiftDay(data.today, 7), "一周后"],
          ["", "暂不安排"],
        ].map(([day, label]) => (
          <button
            type="button"
            key={label}
            aria-pressed={
              day
                ? form.dueKind !== "none" && form.due.slice(0, 10) === day
                : form.dueKind === "none"
            }
            onClick={() =>
              setForm({
                ...form,
                dueKind: !day
                  ? "none"
                  : form.dueKind === "time"
                    ? "time"
                    : "date",
                due:
                  day && form.dueKind === "time"
                    ? day + (form.due.slice(10) || "T18:00")
                    : day,
              })
            }
          >
            {label}
          </button>
        ))}
      </div>
      {(["due", "start"] as const).map((k) => {
        const kind = k === "due" ? "dueKind" : "startKind";
        return (
          <div key={k} className="task-editor-date">
            <label>
              {k === "due" ? "截止" : "开始日期"}
              <select
                aria-label={k === "due" ? "截止类型" : "开始类型"}
                value={form[kind]}
                onChange={(e) =>
                  setForm({
                    ...form,
                    [kind]: e.target.value,
                    [k]:
                      e.target.value === "time" && !form[k].includes("T")
                        ? (form[k] || data.today) +
                          (k === "start" ? "T09:00" : "T18:00")
                        : form[k],
                  })
                }
              >
                <option value="date">全天日期</option>
                <option value="time">具体时间</option>
                <option value="none">无</option>
              </select>
            </label>
            {form[kind] !== "none" && (
              <input
                aria-label={k === "due" ? "任务截止" : "任务开始"}
                type={form[kind] === "time" ? "datetime-local" : "date"}
                value={form[kind] === "date" ? form[k].slice(0, 10) : form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              />
            )}
            {error &&
              !form[k] &&
              ((k === "due" && error.startsWith("请选择截止")) ||
                (k === "start" && error.startsWith("请选择开始"))) && (
                <p className="danger" role="alert">
                  {error}
                </p>
              )}
          </div>
        );
      })}
      <label>
        类型
        <select
          value={form.type}
          onChange={(e) => setForm({ ...form, type: e.target.value })}
        >
          {["作业", "考试", "活动", "事务"].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label className="task-editor-optional">
        <input
          type="checkbox"
          checked={form.optional}
          onChange={(e) => setForm({ ...form, optional: e.target.checked })}
        />
        按需事项
      </label>
    </fieldset>
  );
  const editorFooter = (
    <div className="task-editor-footer">
      {error && <p role="alert">{error}</p>}
      <Button
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={closeEditor}
      >
        取消
      </Button>
      <Button disabled={busy} onClick={submit}>
        <ControlIcon icon={attempted ? RefreshCw : Save} />
        {busy ? "正在保存…" : attempted ? "重试保存" : "保存任务"}
      </Button>
    </div>
  );
  const taskTitlePrefix = useId();
  function card(t: Task) {
    const titleId = taskTitlePrefix + "-" + encodeURIComponent(taskRouteId(t));
    const pending = pendingTask?.id === taskRouteId(t);
    const isNext = mode === "list" && !compact && page === 1 && t === nextTask;
    return (
      <article
        className="task-center-card"
        data-next={isNext || undefined}
        data-archived={t.archived || undefined}
        key={taskRouteId(t)}
        data-completed={t.completed}
        aria-busy={pending}
      >
        {!t.archived && !t.reviewLink && (
          <ActionControl
            variant="ghost"
            className="task-tick"
            aria-describedby={titleId}
            size="sm"
            pending={pending && pendingTask?.field === "completed"}
            pendingLabel={pendingTask?.value ? "标记完成中…" : "正在重新打开…"}
            disabled={!canEdit(t) || busy}
            title={
              !canEdit(t) || busy
                ? blockedReason(t, "edit")
                : t.completed
                  ? "重新打开"
                  : "完成"
            }
            onClick={() => mutateTask(t, "completed")}
          >
            <svg
              viewBox="0 0 28 28"
              width="26"
              height="26"
              aria-hidden="true"
              stroke="currentColor"
              fill="none"
            >
              <circle cx="14" cy="14" r="10.8" strokeWidth="1.4" />
              <path
                d="m8 14 4 4 8-9"
                pathLength="1"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="sr-only">{t.completed ? "重新打开" : "完成"}</span>
          </ActionControl>
        )}
        <div className="task-card-main">
          {isNext && (
            <span className="task-next-label">
              {t.reviewLink ? "接下来 · 复习安排" : "接下来"}
            </span>
          )}
          {mode === "board" && t === nextTask && (
            <span className="board-next">
              {dueViews.get(t) ? "最近截止" : "下一项"}
            </span>
          )}
          {canReadDetails && taskRouteId(t) ? (
            <a
              className="task-center-title"
              data-task-open={taskRouteId(t)}
              href={locationHref({
                ...locationDefaults,
                view: "tasks",
                troute: taskRouteId(t),
              })}
              onClick={(event) => {
                if (
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  openQuick(t);
                }
              }}
            >
              <strong id={titleId}>{t.title}</strong>
            </a>
          ) : (
            <strong id={titleId}>{t.title}</strong>
          )}
          <div className="task-card-meta">
            <span
              data-urgent={
                !t.completed &&
                !!dueViews.get(t) &&
                dueViews.get(t)!.date <= data.today
              }
            >
              {dueLabel(t)}
            </span>
            <span>{taskCourseLabel(t, taskCourses)}</span>
            {t.archived && <span>已移入回收站 · 可恢复</span>}
            {t.legacyPending && <span>保存状态待确认</span>}
            {t.syncStatus === "legacy-draft" && <span>草稿待保存</span>}
          </div>
          {pending && (
            <span className="task-sync-status" role="status">
              正在保存…
            </span>
          )}
          {taskError && taskError.id === taskRouteId(t) && (
            <span className="task-sync-status failed" role="status">
              {taskError.message}
            </span>
          )}
        </div>
        <div
          className={
            isNext ? "task-card-actions task-next-actions" : "task-card-actions"
          }
        >
          {startLinked(t)}
          {reviewAction(t)}
          {!t.archived && !t.reviewLink && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canEdit(t) || busy}
              title={!canEdit(t) || busy ? blockedReason(t, "edit") : undefined}
              onClick={() => {
                if (!mayDiscardEditor()) return;
                openQuick(t);
                open(t, true);
              }}
            >
              <Pencil className="size-4" aria-hidden="true" />
              编辑
            </Button>
          )}
          {canReadDetails && taskRouteId(t) && (
            <Button
              size="sm"
              variant="ghost"
              data-task-open={taskRouteId(t)}
              onClick={() => openQuick(t)}
            >
              <Eye className="size-4" aria-hidden="true" />
              {isNext && t.reviewLink ? "查看复习安排" : "详情"}
            </Button>
          )}
          {(!t.reviewLink ||
            t.completed ||
            t.archived ||
            !stage2Access?.csrfToken) && (
            <ArchiveTask
              {...archiveProps(t)}
              onClick={() => mutateTask(t, "archived")}
            />
          )}
        </div>
      </article>
    );
  }
  const first = new Date(month + "-01T12:00:00Z"),
    last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const days = last.getUTCDate(),
    offset = (first.getUTCDay() + 6) % 7;
  const selectedDay = agendaDate.startsWith(month + "-")
    ? agendaDate
    : data.today.startsWith(month + "-")
      ? data.today
      : month + "-01";
  const selectedTasks = monthTasks.filter(
    (t) => dueViews.get(t)?.date === selectedDay,
  );
  const hasFilters = Boolean(
    scope !== "all" ||
    q ||
    (!course && filter) ||
    location.tshow !== "open" ||
    activeRange !== "all",
  );
  // Only shorten ordinary, confirmed saves. Conflicts and undo actions stay intact.
  const filteredSave =
    typeof success !== "string" &&
    hasFilters &&
    !tasks.some((task) => taskRouteId(task) === success.taskId);
  const savedMessage =
    typeof success === "string"
      ? success
      : filteredSave
        ? "已保存，当前筛选未显示。"
        : success.message;
  const showResetInEmpty =
    hasFilters && tasks.length === 0 && (mode === "board" || mode === "list");
  const clearFilters = hasFilters && (
    <Button
      variant="ghost"
      onClick={() => {
        if (change({ tq: "", tcourse: course ? filter : "", tshow: "open" })) {
          setRange("all");
          setScope("all");
          setCompletedPage(1);
          const search = filterSearch.current;
          (search?.getClientRects().length
            ? search
            : filterToggle.current
          )?.focus();
        }
      }}
    >
      清除筛选
    </Button>
  );
  const filterTools = (
    <>
      <div
        id={filterPanel}
        className="task-controls"
        data-expanded={filtersOpen}
      >
        <div className="task-origin-tools">
          <ChoiceBar
            label="任务来源"
            value={scope}
            disabled={busy}
            onChange={(value) => {
              if (location.tpage === 1 || change({})) {
                setRange("all");
                setCompletedPage(1);
                setScope(value);
              }
            }}
            options={[
              { value: "all", label: "全部来源" },
              { value: "tasks", label: "普通待办" },
              { value: "review", label: "复习安排" },
            ]}
          />
          <details>
            <summary>待办从哪里来？</summary>
            <p>普通待办包括自己添加的任务，以及保存课件时选中的任务。</p>
            <p>
              安排复习后，进度随作答自动更新。取消安排会保留作答，之后仍可从回收站恢复。
            </p>
          </details>
        </div>
        <div className="task-toolbar">
          <label className="task-filter-search">
            <span>搜索任务</span>
            <input
              type="search"
              ref={filterSearch}
              aria-label="任务搜索"
              placeholder="按任务名称筛选…"
              maxLength={100}
              {...taskSearch}
            />
          </label>
          {!course && (
            <label className="task-filter-course">
              <span>课程</span>
              <select
                aria-label="任务课程筛选"
                value={filter}
                onChange={(e) => change({ tcourse: e.target.value })}
              >
                <option value="">全部课程</option>
                {taskCourses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {taskCourseLabel({ course: c.id }, taskCourses)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="task-filter-status">
            <span>完成状态</span>
            <select
              aria-label="任务完成状态"
              value={location.tshow}
              onChange={(e) => change({ tshow: e.target.value })}
            >
              <option value="open">未完成</option>
              <option value="done">已完成</option>
              <option value="all">全部任务</option>
            </select>
          </label>
          <div className="task-trash-toolbar">
            <Button
              variant="ghost"
              aria-pressed={showArchived}
              onClick={() => {
                if (change({})) {
                  setShowArchived(!showArchived);
                  setCompletedPage(1);
                }
              }}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {showArchived ? "返回任务" : `回收站（${archivedCount}）`}
            </Button>
          </div>
        </div>
        {mode === "list" && !showArchived && location.tshow === "open" && (
          <div
            className="task-periods"
            role="group"
            aria-label="按截止日期筛选"
          >
            {Object.entries({
              all: "全部待办",
              late: "往日逾期",
              today: "今天",
              week: "未来七天",
              undated: "未定日期",
            }).map(([key, text]) => (
              <button
                type="button"
                aria-pressed={range === key}
                key={key}
                onClick={() => {
                  if (location.tpage === 1 || change({})) {
                    setRange(key);
                    setCompletedPage(1);
                  }
                }}
              >
                {text}
                <span>
                  {
                    matchingTasks.filter((t) => !t.completed && inRange(t, key))
                      .length
                  }
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="task-filter-summary">
        <p className="task-result-count" role="status">
          {mode === "calendar" ? "本月" : ""}
          {mode === "calendar" ? monthTasks.length : tasks.length} 项匹配
          {q && ` · “${q}”`}
        </p>
        {!showResetInEmpty && clearFilters}
      </div>
    </>
  );
  return (
    <section className="tasks-view studio-flow-tasks" data-view={mode}>
      <div className="studio-flow-task-tools">
        <div className="section-heading">
          <div className="tasks-heading-left">
            {compact && <h2>课程任务</h2>}
            <ChoiceBar
              className="task-view-switch"
              label="任务显示方式"
              value={mode}
              onChange={(tview) => change({ tview })}
              options={[
                { value: "list", label: "列表", icon: List },
                { value: "board", label: "看板", icon: Columns3 },
                { value: "calendar", label: "日历", icon: CalendarDays },
              ]}
            />
            <small className="text-muted-foreground">北京时间</small>
          </div>
          <div className="task-card-actions">
            <button
              ref={filterToggle}
              className="task-filter-disclosure"
              type="button"
              aria-expanded={filtersOpen}
              aria-controls={filterPanel}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              {filtersOpen ? "收起筛选" : "搜索与筛选"}
              {showArchived ? " · 回收站" : hasFilters ? " · 已筛选" : ""}
              <span aria-hidden="true">{filtersOpen ? "−" : "＋"}</span>
            </button>
            <ActionControl
              variant={mode === "board" ? "ghost" : "outline"}
              disabled={busy}
              pending={busy}
              className="task-refresh"
              pendingLabel="正在刷新…"
              title={busy ? "正在保存或刷新，请稍候" : undefined}
              onClick={onChanged}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              <span className="task-refresh-text">刷新任务</span>
            </ActionControl>
            <Button
              ref={createButton}
              disabled={!canWrite || busy}
              title={
                !canWrite || busy ? blockedReason(null, "create") : undefined
              }
              onClick={() => open(null)}
            >
              <Plus className="size-4" aria-hidden="true" />
              新增任务
            </Button>
          </div>
        </div>
        {filterTools}
      </div>
      {catalogPending && (
        <p role="status">课程目录尚未就绪，列表中的新增和编辑功能暂不可用。</p>
      )}
      {!preview && !storageReady && (
        <p className="sync-warning">任务服务维护中，当前仅供浏览。</p>
      )}
      {!preview && storageReady && showingDeviceCache && (
        <p className="sync-warning" role="status">
          正在同步任务…
        </p>
      )}
      {preview && (
        <p>
          {accountPreview
            ? "此账号的任务与已保存正文仅供查看。新增、编辑与完成暂未开放。"
            : "预览可查看任务和课程；任务写入与私人详情只对 admin 开放。"}
        </p>
      )}
      {data.taskSync?.authority === "website" && data.taskSync.lastError && (
        <p className="sync-warning" role="status">
          网站任务读取失败：{data.taskSync.lastError}
        </p>
      )}
      {error && !show && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      {(success || (undo && taskError?.id === taskRouteId(undo))) && (
        <div className="task-receipt" role="status">
          {success && (
            <>
              <svg
                className="receipt-mark"
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="19"
                height="19"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path pathLength="1" d="m3 12 6 6L21 5" />
              </svg>
              <span>{savedMessage}</span>
            </>
          )}
          {undo &&
            canEdit(undo) &&
            allMatchingTasks.some(
              (t) =>
                taskRouteId(t) === taskRouteId(undo) &&
                t.version === undo.version,
            ) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => mutateTask(undo, "completed")}
              >
                撤销完成
              </button>
            )}
          {success && (
            <button
              type="button"
              aria-label="关闭保存提示"
              className="dismiss-receipt"
              onClick={() => {
                setSuccess("");
                setUndo(null);
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {nextTask && mode === "calendar" && (
        <div className="task-next studio-flow-next" aria-label="下一项任务">
          <div>
            <span className="task-next-label">
              {nextTask.reviewLink
                ? "接下来 · 复习安排"
                : dueViews.get(nextTask)
                  ? "接下来 · 最近截止"
                  : "接下来 · 自主安排"}
            </span>
            <strong>{nextTask.title}</strong>
            <span className="task-next-meta">{dueLabel(nextTask)}</span>
          </div>
          <div className="task-next-actions">
            {!nextTask.reviewLink && (
              <ActionControl
                className="task-next-complete"
                pending={
                  pendingTask?.id === taskRouteId(nextTask) &&
                  pendingTask?.field === "completed"
                }
                pendingLabel="标记完成中…"
                disabled={!canEdit(nextTask) || busy}
                title={
                  !canEdit(nextTask) || busy
                    ? blockedReason(nextTask, "edit")
                    : undefined
                }
                onClick={() => mutateTask(nextTask, "completed")}
              >
                <CheckCircle2 className="size-4" aria-hidden="true" />
                完成
              </ActionControl>
            )}
            {startLinked(nextTask)}
            {reviewAction(nextTask)}
            {canReadDetails && taskRouteId(nextTask) && (
              <Button variant="ghost" onClick={() => openQuick(nextTask)}>
                <Eye className="size-4" aria-hidden="true" />
                {nextTask.reviewLink ? "查看复习安排" : "查看任务"}
              </Button>
            )}
            {(!nextTask.reviewLink ||
              nextTask.completed ||
              nextTask.archived ||
              !stage2Access?.csrfToken) && (
              <ArchiveTask
                {...archiveProps(nextTask)}
                onClick={() => mutateTask(nextTask, "archived")}
              />
            )}
          </div>
        </div>
      )}
      {showArchived && (
        <p className="task-archive-note">
          这里的任务可以恢复。课件和练习记录仍然保留。
        </p>
      )}
      {mode === "board" && paged.length > 0 && (
        <nav className="task-jumps" aria-label="本页看板分组">
          {groups.map((group) => {
            const count = paged.filter((t) => groupKey(t) === group.key).length;
            return (
              <button
                type="button"
                key={group.key}
                disabled={!count}
                onClick={() => {
                  const target = document.getElementById(
                    "task-board-" + group.key,
                  );
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ block: "start" });
                }}
              >
                {group.title} {count}
              </button>
            );
          })}
        </nav>
      )}
      {mode === "list" || mode === "board" ? (
        <>
          {location.tshow === "done" && mode === "list" ? (
            <div className="task-center-list">{paged.map(card)}</div>
          ) : (
            <div
              className={mode === "board" ? "task-board" : "task-grouped-list"}
            >
              {groups.map((group) => {
                const items = paged.filter((t) => groupKey(t) === group.key);
                const total = mainTasks.filter(
                  (t) => groupKey(t) === group.key,
                ).length;
                if (mode === "list" && !items.length) return null;
                return (
                  <section
                    className="task-group"
                    id={
                      mode === "board" ? "task-board-" + group.key : undefined
                    }
                    tabIndex={mode === "board" ? -1 : undefined}
                    key={group.key}
                    aria-label={group.title}
                  >
                    <div className="task-group-heading">
                      <GroupHeading>
                        {group.title} <span>{total}</span>
                      </GroupHeading>
                      <small>{group.hint}</small>
                    </div>
                    <div className="task-center-list">{items.map(card)}</div>
                    {mainTasks.length > 0 && !items.length && (
                      <p className="task-group-empty">
                        {total ? "任务在其他页" : "暂无任务"}
                      </p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          <ListPagination
            page={page}
            total={mainTasks.length}
            onPage={(tpage) => navigate({ tpage }, false, !protectedEditor)}
            label="任务分页"
          />
          {location.tshow === "all" && doneTasks.length > 0 && (
            <details className="task-completed" open>
              <DisclosureSummary>
                已完成 <span>{doneTasks.length}</span>
              </DisclosureSummary>
              <div className="task-center-list">{pagedDone.map(card)}</div>
              <ListPagination
                page={donePage}
                total={doneTasks.length}
                onPage={setCompletedPage}
                label="已完成任务分页"
              />
            </details>
          )}
          {location.tshow === "open" && doneTasks.length > 0 && (
            <Button
              className="task-completed-link"
              variant="ghost"
              onClick={() => change({ tshow: "done" })}
            >
              <ControlIcon icon={CheckCircle2} />
              查看已完成（{doneTasks.length}）
            </Button>
          )}
          {!mainTasks.length && tasks.length > 0 && (
            <p className="empty-line">当前没有未完成任务，可展开已完成记录。</p>
          )}
        </>
      ) : (
        <>
          <label className="task-month">
            查看月份
            <input
              type="month"
              value={month}
              onChange={(e) => {
                if (/^\d{4}-\d{2}$/.test(e.target.value))
                  change({ month: e.target.value });
              }}
            />
          </label>
          <div className="task-calendar">
            {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
              <strong key={d}>周{d}</strong>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div className="calendar-blank" key={"blank" + i} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const date = month + "-" + String(i + 1).padStart(2, "0");
              const isToday = date === data.today;
              return (
                <div
                  className={
                    isToday ? "calendar-day calendar-day-today" : "calendar-day"
                  }
                  data-today={isToday ? "true" : undefined}
                  key={date}
                >
                  <strong className="calendar-day-number">
                    {canWrite ? (
                      <button
                        type="button"
                        className="task-date-create"
                        disabled={busy}
                        aria-label={date + " 新增任务"}
                        onClick={() => open(null, false, date)}
                      >
                        {i + 1}
                        <span aria-hidden="true">＋</span>
                      </button>
                    ) : (
                      <span>{i + 1}</span>
                    )}
                    {isToday && <em className="calendar-today-pill">今天</em>}
                  </strong>
                  {monthTasks
                    .filter((t) => dueViews.get(t)?.date === date)
                    .map((t) => (
                      <button
                        className={
                          t.completed
                            ? "calendar-task completed"
                            : "calendar-task open"
                        }
                        key={taskRouteId(t)}
                        disabled={!canReadDetails || !taskRouteId(t)}
                        data-task-open={taskRouteId(t)}
                        onClick={() => openDetail(t)}
                      >
                        <ControlIcon icon={CalendarDays} />
                        <span>
                          {dueViews.get(t)?.allDay
                            ? "全天"
                            : dueViews.get(t)?.time}
                        </span>
                        {t.title}
                        <small>
                          {t.completed ? "已完成" : "未完成"} · {taskStatus(t)}
                        </small>
                      </button>
                    ))}
                </div>
              );
            })}
          </div>
          <div className="task-agenda" aria-label="本月任务议程">
            <label className="task-day-summary">
              查看日期
              <select
                value={selectedDay}
                onChange={(e) => {
                  const date = e.target.value;
                  const index = monthTasks.findIndex(
                    (t) => dueViews.get(t)?.date === date,
                  );
                  const targetPage = Math.floor(index / 12) + 1;
                  if (
                    index < 0 ||
                    targetPage === page ||
                    navigate({ tpage: targetPage }, false, !protectedEditor)
                  )
                    setAgendaDate(date);
                }}
              >
                {Array.from({ length: days }, (_, i) => {
                  const date = month + "-" + String(i + 1).padStart(2, "0");
                  return (
                    <option key={date} value={date}>
                      {date}
                    </option>
                  );
                })}
              </select>
              <span role="status">
                截止 {selectedTasks.length} 项 · 未完成{" "}
                {selectedTasks.filter((t) => !t.completed).length} 项
              </span>
            </label>
            {canWrite && (
              <div
                className="agenda-dates"
                aria-label="按日期新建任务"
                role="group"
              >
                {Array.from({ length: days }, (_, i) => {
                  const date = month + "-" + String(i + 1).padStart(2, "0");
                  return (
                    <button
                      className="task-date-create"
                      key={date}
                      disabled={busy}
                      type="button"
                      aria-label={date + " 新增任务"}
                      aria-current={date === data.today ? "date" : undefined}
                      onClick={() => open(null, false, date)}
                    >
                      {i + 1}
                      <span aria-hidden="true">＋</span>
                    </button>
                  );
                })}
              </div>
            )}
            {[...new Set(paged.map((t) => dueViews.get(t)!.date))].map(
              (date) => (
                <div
                  className="task-agenda-day"
                  data-selected={date === selectedDay}
                  key={date}
                >
                  <h3>
                    {date.slice(5)} · 本页{" "}
                    {paged.filter((t) => dueViews.get(t)?.date === date).length}{" "}
                    项
                  </h3>
                  {paged
                    .filter((t) => dueViews.get(t)?.date === date)
                    .map(card)}
                </div>
              ),
            )}
            <ListPagination
              page={page}
              total={monthTasks.length}
              onPage={(tpage) => navigate({ tpage }, false, !protectedEditor)}
              label="任务议程分页"
            />
          </div>
          {!monthTasks.length && (
            <p className="empty-line" role="status">
              本月没有匹配的截止任务。
            </p>
          )}
          <div className="task-calendar-undated">
            <span>
              无截止日期：{tasks.filter((t) => !dueViews.get(t)).length} 项
            </span>
            <Button variant="ghost" onClick={() => change({ tview: "list" })}>
              <ControlIcon icon={List} />
              转到列表查看
            </Button>
          </div>
        </>
      )}
      {!tasks.length &&
        (mode === "list" ||
          mode === "board" ||
          showArchived ||
          (accountPreview && !data.tasks.length) ||
          ((course || filter) &&
            data.tasks.some((t) =>
              ["missing", "unmapped"].includes(t.courseMapping || ""),
            ))) && (
          <div className="studio-flow-empty">
            <CalendarDays size={28} aria-hidden="true" />
            <p className="empty-line">
              {showArchived
                ? "回收站中没有匹配的任务。"
                : (course || filter) &&
                    data.tasks.some((t) =>
                      ["missing", "unmapped"].includes(t.courseMapping || ""),
                    )
                  ? "部分任务尚未关联课程，可在全部任务中查看并编辑课程关联。"
                  : accountPreview && !data.tasks.length
                    ? "此账号还没有任务。任务新增与修改暂未开放。"
                    : !data.tasks.length && canWrite
                      ? "还没有任务。选择「新增任务」安排第一项待办。"
                      : !q &&
                          !course &&
                          !filter &&
                          activeRange === "all" &&
                          location.tshow === "open" &&
                          doneTasks.length
                        ? "待办已全部完成。可选择「查看已完成」回顾记录。"
                        : "没有匹配任务。可调整课程、完成状态或搜索条件。"}
            </p>
            {showResetInEmpty && clearFilters}
            {!data.tasks.length && canWrite && !showArchived && (
              <Button
                disabled={busy}
                onClick={() => open(null, false, data.today)}
              >
                安排今天的任务
              </Button>
            )}
          </div>
        )}
      {!compact && !accountPreview && (
        <details className="task-view-details">
          <DisclosureSummary>保存说明</DisclosureSummary>
          <p>
            保存后以列表中的任务状态为准。若保存失败，请保留编辑内容，按提示重试。
          </p>
        </details>
      )}
      {location.tdetail && (
        <p role="status">
          请从任务的“详情”入口查看已保存正文与来源。
          <Button
            variant="ghost"
            onClick={() => navigate({ tdetail: "" }, false, !protectedEditor)}
          >
            <ControlIcon icon={X} />
            关闭详情
          </Button>
        </p>
      )}
      <Dialog
        open={!!quickTask}
        onOpenChange={(value) => {
          if (!value) closeQuick();
        }}
      >
        <DialogContent
          className={
            show
              ? "task-quick-detail task-editor folio-editor"
              : "task-quick-detail"
          }
          onKeyDown={(event) => {
            if (
              show &&
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing &&
              !busy
            ) {
              event.preventDefault();
              void submit();
            }
          }}
          closeButtonLabel="关闭任务详情"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            quickHeading.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle ref={quickHeading} tabIndex={-1}>
              {quickTask?.title}
            </DialogTitle>
            <DialogDescription>
              {quickTask?.archived
                ? "已移入回收站 · 可恢复"
                : quickTask?.completed
                  ? "已完成"
                  : "未完成"}{" "}
              · {quickTask ? taskCourseLabel(quickTask, taskCourses) : ""} ·
              北京时间
              {quickTask?.reviewLink &&
                !quickTask.completed &&
                (quickTask.archived
                  ? " · 恢复会重新加入待办"
                  : " · " +
                    (taskDuePresentation(quickTask.due)?.display || "未定日"))}
            </DialogDescription>
          </DialogHeader>
          {quickTask && (
            <>
              <div className="task-card-actions">
                {!show && !quickTask.reviewLink && (
                  <Button
                    variant="outline"
                    disabled={!canEdit(quickTask) || busy || uncertain}
                    onClick={() => open(noteBase ?? quickTask, true)}
                  >
                    <ControlIcon icon={Pencil} />
                    编辑任务
                  </Button>
                )}
                {reviewAction(quickTask)}
              </div>
              {show && editorFields}
              {quickTask.reviewLink &&
                !quickTask.completed &&
                !quickTask.archived &&
                stage2Access?.csrfToken && (
                  <ReviewLinkedTaskStart
                    accountId={stage2Access.accountId}
                    csrfToken={stage2Access.csrfToken}
                    sessionId={quickTask.reviewLink.sessionId}
                    answerId={quickTask.reviewLink.answerId}
                    onOpen={(sessionId) => {
                      if (closeQuick())
                        navigate({
                          view: "practice",
                          mode: "recall",
                          psid: sessionId,
                          mid: "",
                          pbsid: "",
                          pbaid: "",
                          pbinvalid: false,
                        });
                    }}
                  />
                )}
              <dl>
                {(!quickTask.reviewLink ||
                  quickTask.completed ||
                  quickTask.archived) && (
                  <div>
                    <dt>截止</dt>
                    <dd>
                      {taskDuePresentation(quickTask.due)?.display ||
                        quickTask.due ||
                        "无截止日期"}
                    </dd>
                  </div>
                )}
                {quickTask.start && (
                  <div>
                    <dt>开始</dt>
                    <dd>
                      {taskDuePresentation(quickTask.start)?.display ||
                        quickTask.start}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>保存状态</dt>
                  <dd>{taskStatus(quickTask)}</dd>
                </div>
                {quickTask.savedAt && (
                  <div>
                    <dt>网站保存</dt>
                    <dd>
                      {new Date(quickTask.savedAt).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })}
                    </dd>
                  </div>
                )}
              </dl>
              {quickTask.archived && <p>任务已移入回收站</p>}
              {pendingTask?.id === taskRouteId(quickTask) && (
                <p role="status">正在保存…</p>
              )}
              {taskError?.id === taskRouteId(quickTask) && (
                <p className="task-sync-status failed" role="status">
                  {taskError?.message}
                </p>
              )}
              {quickTask.legacyPending && (
                <p>保存状态待确认，可编辑后重新保存。</p>
              )}
              {["missing", "unmapped"].includes(
                quickTask.courseMapping || "",
              ) && <p>尚未关联课程，可在编辑时选择。</p>}
              <section className="task-quick-notes" aria-label="任务备注区域">
                <div className="task-quick-section-heading">
                  <h3>备注</h3>
                  {!show && (
                    <Button
                      size="sm"
                      disabled={
                        !noteBase ||
                        !canEdit(noteBase) ||
                        !canEdit(quickTask) ||
                        busy ||
                        (!notesDirty && !attempted)
                      }
                      onClick={saveNotes}
                    >
                      <ControlIcon icon={attempted ? RefreshCw : Save} />
                      {busy && attempted
                        ? "保存中…"
                        : attempted
                          ? "重试保存"
                          : "保存备注"}
                    </Button>
                  )}
                </div>
                <textarea
                  aria-label="任务备注"
                  value={noteDraft}
                  maxLength={4000}
                  rows={3}
                  placeholder="添加自己的提醒或进度…"
                  disabled={
                    !noteBase ||
                    !canEdit(noteBase) ||
                    !canEdit(quickTask) ||
                    busy ||
                    uncertain
                  }
                  onChange={(event) => setNoteDraft(event.target.value)}
                />
                {noteError && (
                  <p className="task-sync-status failed" role="alert">
                    {noteError}
                  </p>
                )}
                {success === "备注已保存。" && (
                  <p role="status">备注已保存。</p>
                )}
              </section>
              {show && editorFooter}
              <section className="task-quick-sources" aria-label="任务来源">
                <div className="task-quick-section-heading">
                  <h3>来源</h3>
                  {(quickSource.error ||
                    quickSource.source?.state === "unavailable") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setQuickSource({ id: quickTaskId });
                        setSourceRetry((value) => value + 1);
                      }}
                    >
                      <ControlIcon icon={RefreshCw} />
                      重试读取来源
                    </Button>
                  )}
                </div>
                {quickSource.id !== quickTaskId ||
                (!quickSource.source && !quickSource.error) ? (
                  <p role="status">正在读取来源…</p>
                ) : quickSource.error ||
                  quickSource.source?.state === "unavailable" ? (
                  <p role="status">来源暂时无法读取。</p>
                ) : (
                  <>
                    <TaskOrigin task={quickTask} source={quickSource.source} />
                    {quickSource.source &&
                      (stage2Write &&
                      stage2Access?.csrfToken &&
                      quickTask.version &&
                      !protectedEditor ? (
                        <TaskMaterialUnlink
                          accountId={stage2Access.accountId}
                          csrfToken={stage2Access.csrfToken}
                          taskId={quickTaskId}
                          version={quickTask.version}
                          title={quickTask.title}
                          source={quickSource.source}
                          hasReview={Boolean(quickTask.reviewLink)}
                          onMaterial={openMaterial}
                          onSaved={refreshMaterials}
                        />
                      ) : (
                        <TaskPracticeSource
                          title={quickTask.title}
                          source={quickSource.source}
                          hasReview={Boolean(quickTask.reviewLink)}
                          onMaterial={openMaterial}
                        />
                      ))}
                    {quickSource.source?.url &&
                      /^https:\/\//i.test(quickSource.source.url) && (
                        <a
                          href={quickSource.source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          打开原任务来源
                        </a>
                      )}
                    {!quickSource.source?.url &&
                      !quickSource.source?.materials?.length &&
                      !/^\s*practice\s*[:：]/i.test(quickTask.title) && (
                        <p>未关联来源</p>
                      )}
                  </>
                )}
              </section>
              {stage2Access?.csrfToken && quickTask.version && quickTaskId && (
                <fieldset disabled={protectedEditor}>
                  <TaskMaterialLink
                    key={quickTaskId + quickTask.version}
                    accountId={stage2Access.accountId}
                    csrfToken={stage2Access.csrfToken}
                    taskId={quickTaskId}
                    version={quickTask.version}
                    onSaved={refreshMaterials}
                  />
                  {protectedEditor && (
                    <small>请先保存任务修改，再调整关联资料。</small>
                  )}
                </fieldset>
              )}
              {quickTask.reviewLink &&
                !quickTask.completed &&
                !quickTask.archived && (
                  <p>取消安排会保留作答，可从回收站恢复。</p>
                )}
              <div className="task-card-actions">
                <Button
                  onClick={() => {
                    if (closeQuick()) openDetail(quickTask, true);
                  }}
                >
                  <ControlIcon icon={FileText} />
                  查看正文与来源
                </Button>
                {(!quickTask.reviewLink ||
                  quickTask.completed ||
                  quickTask.archived ||
                  !stage2Access?.csrfToken) && (
                  <ArchiveTask
                    {...archiveProps(quickTask)}
                    onClick={() => mutateTask(quickTask, "archived")}
                  />
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={show && !editing}
        onOpenChange={(v) => {
          if (!v) closeEditor();
        }}
      >
        <DialogContent
          className="task-editor folio-editor"
          onCloseAutoFocus={(event) => {
            const origin = editorTrigger.current;
            editorTrigger.current = null;
            const target =
              origin?.isConnected &&
              !origin.matches(":disabled") &&
              origin.getClientRects().length
                ? origin
                : createButton.current;
            if (!target?.isConnected || target.matches(":disabled")) return;
            event.preventDefault();
            target.focus();
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing &&
              !busy
            ) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {editing ? "编辑任务" : reviewId ? "安排明日复习" : "新增任务"}
            </DialogTitle>
            <DialogDescription>
              {reviewId
                ? "写下想再回答的问题，保存为一项独立的复习待办。"
                : "按北京时间安排。保存后可在任务列表中查看。"}
            </DialogDescription>
          </DialogHeader>
          {editorFields}
          {editorFooter}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ArchiveTask({
  task,
  ...props
}: {
  task: Task;
  pending: boolean;
  disabled: boolean;
  title?: string;
  onClick: () => void;
}) {
  const Icon = task.archived ? RotateCcw : Trash2;
  return (
    <ActionControl
      className={task.archived ? "task-restore" : "task-remove"}
      variant="ghost"
      size="sm"
      pendingLabel={task.archived ? "正在恢复…" : "正在移入回收站…"}
      {...props}
    >
      <Icon className="size-4" aria-hidden="true" />
      {task.archived
        ? "恢复"
        : task.reviewLink && !task.completed
          ? "取消安排"
          : "移入回收站"}
    </ActionControl>
  );
}
