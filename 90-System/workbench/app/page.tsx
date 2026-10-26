"use client";
import { CourseWorkspaceSurface } from "../components/course-workspace-surface";
import {
  PERSONAL_MATERIAL_FORMAT_HEADER,
  PERSONAL_MATERIAL_FORMAT,
} from "@/lib/materials/wire-format";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { flushSync } from "react-dom";
import {
  useWorkbenchLocation,
  type NavigationTransition,
} from "@/hooks/use-workbench-location";
import { useCloudSync } from "@/hooks/use-cloud-sync";
import { LeavePromptCoordinator } from "@/lib/leave-prompt.mjs";
import {
  deadlineFocus,
  locationHref,
  locationDefaults,
  taskRouteId,
} from "@/lib/workbench-state.mjs";
import {
  BookOpen,
  CalendarDays,
  Brain,
  RefreshCw,
  Link2,
  ExternalLink,
  CircleCheck,
  Layers,
  Target,
  History,
  Upload,
} from "lucide-react";
import {
  SidebarProvider,
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarInset,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CoursesView, PracticeView, SyncView } from "./workbench-views";
import { AccountTasksView } from "./account/tasks-view";
import { WorkbenchNavigation } from "../components/workbench-navigation";
import { HomeUploadChooser } from "./home-upload-chooser";
import { ReviewTaskStart } from "./learning/ReviewTaskStart";
import { CourseMonitor } from "./learning/CourseMonitor";
import { AccountToday } from "./account/AccountToday";
import { ContinueLearning } from "./account/ContinueLearning";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
import { AccountStatusView } from "./account/status-view";
import { AccountManagement } from "./account/management-view";
import { GradingReportPage } from "./learning/GradingReportPage";
import { PrivateLearningPanel } from "./learning/PrivateLearningPanel";
import { UnderstandingRecords } from "./learning/UnderstandingRecords";
import { SiteMaintenance } from "./account/site-maintenance";
import { Stage2Workspace, type MaterialChange } from "./stage2-workspace";
import { ProcessingQueue } from "./intake/ProcessingQueue";
import {
  useStage2Access,
  readStage2Access,
  Stage2IdentityError,
  type Stage2Access,
} from "../hooks/use-stage2-access";
import { HistoryView } from "./history-view";
import { TaskDetailView } from "./task-detail-view";
import { WorkbenchLoadingScreen } from "@/components/workbench-loading-screen";
import {
  WorkbenchPageTransition,
  useWorkbenchPageTransition,
} from "@/components/workbench-page-transition";
import type { Data, Task, RecallMode, Session } from "@/lib/workbench-types";
import { confirmedSiteTask } from "@/lib/site-task-save";
import { cacheTaskWorkspace, readTaskWorkspace } from "@/lib/task-result-cache";
import {
  clearResultQueries,
  revalidateResultQueries,
  invalidatePrivateReads,
  activateDeviceReadScope,
} from "@/lib/device-result-cache";
import {
  READ_SCOPE_REQUEST,
  PrivateReadScopeError,
  scopedPrivateReadResponse,
  type PrivateReadScope,
} from "@/lib/private-read-scope";
import { restoreSessionFocus } from "@/lib/session-focus";
import { canUsePrivateLearning } from "@/lib/learning/client";
import { canUseIntake } from "@/lib/intake/client";
import type { CourseIdentity } from "@/lib/stage2-contracts";
import "./course-workspace.css";
import "./practice-workspace.css";
import "./today-workspace.css";
import "./paper-workbench.css";
const nav = [
  { id: "today", label: "今天", icon: CalendarDays },
  { id: "tasks", label: "任务中心", icon: CalendarDays },
  { id: "courses", label: "课程与资料", icon: BookOpen },
  { id: "practice", label: "回忆练习", icon: Brain },
  { id: "history", label: "练习记录", icon: History },
  { id: "sync", label: "同步与状态", icon: Link2 },
];
const secondaryPages = [
  { id: "monitor", label: "掌握情况" },
  { id: "processing", label: "处理队列" },
];
const pageDescriptions: Record<string, string> = {
  today: "先看今天的安排，再继续你的学习。",
  courses: "浏览课程资料，上传后到处理队列查看整理进度。",
  processing: "资料自动排队整理，查看归档进度与需要核对的内容。",
  practice: "先独立回忆并保存作答，再查看批改与反馈。",
  tasks: "安排下一步，按截止时间逐项完成。",
  history: "回看已保存的作答与反馈，找到下一次练习的重点。",
  sync: "查看可用额度、AI 状态与账号设置。",
};
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const SESSION_RECHECK_INTERVAL_MS = 60_000;
const SILENT_SESSION_RETRY_MS = 1000;
// Keep the mounted editor state while hiding every private portal as well as
// the main tree. Only the separate, public validation status remains visible.
const sessionValidationCss = `html[data-workbench-session-hidden] body > :not(#workbench-session-validation):not(#workbench-maintenance), html[data-workbench-session-hidden] body > :not(#workbench-session-validation):not(#workbench-maintenance) *, html[data-workbench-maintenance] body > :not(#workbench-maintenance), html[data-workbench-maintenance] body > :not(#workbench-maintenance) * { visibility: hidden !important; pointer-events: none !important; }`;
type ValidationFocus = {
  element: HTMLElement;
  start?: number | null;
  end?: number | null;
  direction?: "forward" | "backward" | "none" | null;
};
type AccountSession = {
  account: {
    id: string;
    username: string;
    role: "admin" | "user";
    canResetPasswords?: boolean;
  };
  csrfToken: string;
  accountPreview: boolean;
};
const accountFeatures: Record<string, string> = {
  practice: "回忆练习与批改",
};
function time(s: string | null | undefined) {
  return s
    ? new Date(s).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "尚未读取";
}
export default function Workbench() {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [checkingTask, setCheckingTask] = useState<string | null>(null),
    [taskReadError, setTaskReadError] = useState("");
  const [maintenanceBlocked, setMaintenanceBlocked] = useState(false);
  const [courseCatalogRevision, setCourseCatalogRevision] = useState(0);
  const [materialChange, setMaterialChange] = useState<
    (MaterialChange & { scope: string }) | null
  >(null);
  const [privateCourses, setPrivateCourses] = useState<{
    scope: string;
    courses: readonly CourseIdentity[];
  } | null>(null);
  const [showLegacyHistory, setShowLegacyHistory] = useState(false);
  const [statusRefreshRevision, setStatusRefreshRevision] = useState(0);
  const [nativeLearningTarget, setNativeLearningTarget] = useState<{
    scope: string;
    sequence: number;
    mode: RecallMode;
    sessionId?: string;
    materialVersionId?: string;
  } | null>(null);
  const uploadDialogId = useId();
  const [uploadChooserScope, setUploadChooserScope] = useState<string | null>(
    null,
  );
  const [uploadKind, setUploadKind] = useState<"schedule" | "material">(
    "material",
  );
  const [uploadRequest, setUploadRequest] = useState<{
    scope: string;
    view: string;
    open: boolean;
  } | null>(null);
  const [accountSession, setAccountSession] = useState<AccountSession | null>(
      null,
    ),
    [loggingOut, setLoggingOut] = useState(false),
    [sessionUnconfirmed, setSessionUnconfirmed] = useState(false),
    [sessionValidationPending, setSessionValidationPending] = useState(false),
    [stage2Confirmation, setStage2Confirmation] = useState<Stage2Access | null>(
      null,
    );
  const taskWriteBusy = useRef(false),
    taskAttempts = useRef(new Map<string, string>());
  const protection = useRef(false),
    leavePrompts = useRef(new LeavePromptCoordinator()),
    protections = useRef<Record<string, boolean>>({}),
    readSequence = useRef(0),
    sessionIdentity = useRef(""),
    sessionEnded = useRef(false),
    authChannel = useRef<BroadcastChannel | null>(null),
    identityAnnounced = useRef(false),
    restoredTaskFocus = useRef<object | null>(null),
    validationFocus = useRef<ValidationFocus | null>(null),
    cancelFocusRestore = useRef<(() => void) | null>(null),
    lastSessionValidation = useRef(0),
    confirmedSession = useRef(false),
    confirmedAccountSession = useRef<AccountSession | null>(null),
    confirmedReadScope = useRef<PrivateReadScope | null>(null),
    retrySessionValidation = useRef<(() => Promise<void>) | null>(null);
  const revealSession = useCallback(() => {
    cancelFocusRestore.current?.();
    cancelFocusRestore.current = null;
    if (sessionEnded.current) {
      validationFocus.current = null;
      return;
    }
    delete document.documentElement.dataset.workbenchRevalidating;
    delete document.documentElement.dataset.workbenchSessionHidden;
    const saved = validationFocus.current;
    if (!saved) return;
    cancelFocusRestore.current = restoreSessionFocus(
      saved,
      () => !sessionEnded.current && validationFocus.current === saved,
      () => {
        validationFocus.current = null;
        cancelFocusRestore.current = null;
        window.dispatchEvent(new Event("workbench-session-revealed"));
      },
    );
  }, []);
  useEffect(() => () => cancelFocusRestore.current?.(), []);
  useLayoutEffect(() => {
    if (!sessionValidationPending && !sessionUnconfirmed) revealSession();
  }, [
    sessionValidationPending,
    sessionUnconfirmed,
    accountSession,
    revealSession,
  ]);
  useLayoutEffect(() => {
    const previousFetch = window.fetch;
    const guardPrivateInteraction = (event: Event) => {
      if (
        document.documentElement.hasAttribute(
          "data-workbench-session-hidden",
        ) &&
        !(
          event.target instanceof Element &&
          event.target.closest("#workbench-session-validation")
        )
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const guardedFetch: typeof window.fetch = (input, init) => {
      const method = (
        init?.method || (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (
        document.documentElement.hasAttribute("data-workbench-revalidating") &&
        !["GET", "HEAD", "OPTIONS"].includes(method)
      ) {
        const url = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
          window.location.origin,
        );
        const revokesSession =
          method === "POST" &&
          url.origin === window.location.origin &&
          url.pathname === "/auth/logout";
        if (!revokesSession)
          return Promise.reject(new Error("正在确认当前账号，请确认后重试。"));
      }
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        window.location.origin,
      );
      const changesPrivateData =
        url.origin === window.location.origin &&
        url.pathname.startsWith("/api/local/") &&
        !["GET", "HEAD", "OPTIONS"].includes(method);
      const prefixes =
        url.pathname === "/api/local/v2/courses"
          ? ["courses:", "materials:", "tasks:"]
          : url.pathname.includes("/tasks/")
            ? ["tasks:", "courses:", "reports:"]
            : url.pathname.includes("/intake/")
              ? [
                  "queue:",
                  "materials:",
                  "courses:",
                  "tasks:",
                  "reports:",
                  "learning:reports:",
                ]
              : url.pathname.includes("/materials/")
                ? [
                    "materials:",
                    "queue:",
                    "courses:",
                    "learning:",
                    "followup:",
                    "reports:",
                  ]
                : url.pathname.includes("/learning/")
                  ? ["learning:", "followup:", "reports:"]
                  : [];
      // Capture the dispatch identity: a later account switch must never aim
      // settlement invalidation at the new account. This path never retries a write.
      const writeAccountId = confirmedAccountSession.current?.account.id;
      const fence = () => {
        if (!changesPrivateData) return;
        if (writeAccountId) invalidatePrivateReads(writeAccountId, prefixes);
        else window.dispatchEvent(new Event("workbench-private-write"));
      };
      const readScope =
        method === "GET" &&
        url.origin === window.location.origin &&
        url.pathname.startsWith("/api/local/v2/") &&
        url.pathname !== "/api/local/v2/me"
          ? confirmedReadScope.current
          : null;
      let scopedInit = init;
      const personalMaterialList =
        method === "GET" &&
        url.origin === window.location.origin &&
        url.pathname === "/api/local/v2/materials/mine";
      if (readScope || personalMaterialList) {
        const headers = new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        );
        if (readScope) headers.set(READ_SCOPE_REQUEST, "1");
        if (personalMaterialList)
          headers.set(
            PERSONAL_MATERIAL_FORMAT_HEADER,
            PERSONAL_MATERIAL_FORMAT,
          );
        scopedInit = { ...init, headers };
      }
      fence();
      return previousFetch
        .call(window, input, scopedInit)
        .finally(() => {
          fence();
          if (changesPrivateData && writeAccountId)
            revalidateResultQueries(writeAccountId, prefixes);
        })
        .then((response) => {
          if (readScope) {
            try {
              response = scopedPrivateReadResponse(
                response,
                readScope,
                () => confirmedReadScope.current,
              );
            } catch (error) {
              void response.body?.cancel().catch(() => {});
              if (error instanceof PrivateReadScopeError)
                window.dispatchEvent(
                  new Event("workbench-private-read-mismatch"),
                );
              throw error;
            }
          }
          if (
            response.status === 503 &&
            response.headers.get("X-Workbench-Maintenance") === "1"
          )
            window.dispatchEvent(new Event("workbench-maintenance"));
          return response;
        });
    };
    window.fetch = guardedFetch;
    const interactionEvents = [
      "keydown",
      "beforeinput",
      "click",
      "pointerdown",
      "contextmenu",
    ];
    for (const name of interactionEvents)
      document.addEventListener(name, guardPrivateInteraction, true);
    return () => {
      if (window.fetch === guardedFetch) window.fetch = previousFetch;
      for (const name of interactionEvents)
        document.removeEventListener(name, guardPrivateInteraction, true);
    };
  }, []);
  const [leaveNotice, setLeaveNotice] = useState("");
  const registerProtection = useCallback(
    (
      source: string,
      value: boolean,
      contents?: Array<{ id: string; content: string }>,
    ) => {
      if (sessionEnded.current) {
        protection.current = false;
        return;
      }
      protections.current[source] = value;
      leavePrompts.current.set(source, value, contents);
      protection.current = Object.values(protections.current).some(Boolean);
    },
    [],
  );
  // preview：所有操作只改当前页面内存，不发写请求；刷新或重新打开时从服务端重新读取 admin 当前状态。
  const isPreview = data?.userRole === "preview";
  const isAccountPreview =
    data?.accountPreview === true ||
    data?.userRole === "user" ||
    accountSession?.accountPreview === true ||
    accountSession?.account.role === "user";
  const account = data?.account || accountSession?.account;
  const stage2 = useStage2Access(
    account?.id,
    accountSession?.account.role === "user" && !loggingOut,
    stage2Confirmation,
  );
  // Practice opens only with a trusted session and own learning grants.
  const learningOpen =
    !!stage2 &&
    !!accountSession?.csrfToken &&
    canUsePrivateLearning(stage2.principal);
  const protectedInput = useCallback((transition?: NavigationTransition) => {
    if (!transition) return protection.current;
    // Practice remains mounted across internal pages. Its hidden drafts still
    // protect document exits, but cannot block another page's navigation.
    const { from, to } = transition;
    if (
      from.view !== to.view &&
      [from.view, to.view].every((view) =>
        [
          "today",
          "monitor",
          "courses",
          "practice",
          "processing",
          "report",
        ].includes(view),
      ) &&
      !protections.current.course &&
      !protections.current.processing
    )
      return false;
    if (from.view === "practice")
      return (
        (to.view !== "practice" ||
          from.mode !== to.mode ||
          from.psid !== to.psid) &&
        (!!protections.current.practice || !!protections.current.intake)
      );
    if (["today", "monitor", "report"].includes(from.view))
      return !!protections.current.intake;
    if (from.view === "history") return !!protections.current.history;
    if (from.view === "tasks") return !!protections.current.tasks;
    if (from.view === "processing")
      return !!protections.current.processing || !!protections.current.intake;
    if (from.view === "courses")
      return !!protections.current.course || !!protections.current.intake;
    return false;
  }, []);
  const onPracticeProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("practice", value, contents),
    [registerProtection],
  );
  const onTaskProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("tasks", value, contents),
    [registerProtection],
  );
  const onCourseProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("course", value, contents),
    [registerProtection],
  );
  const onIntakeProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("intake", value, contents),
    [registerProtection],
  );
  const onProcessingProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("processing", value, contents),
    [registerProtection],
  );
  const onHistoryProtection = useCallback(
    (value: boolean, content = "") =>
      registerProtection("history", value, [{ id: "history-draft", content }]),
    [registerProtection],
  );
  const confirmLeave = useCallback(
    (source: string, message: string, destructive: boolean, ids?: string[]) => {
      const allowed = leavePrompts.current.request({
        sources: ["today", "monitor", "report"].includes(source)
          ? ["intake"]
          : source === "processing"
            ? ["processing", "intake"]
            : source === "course"
              ? ["course", "intake"]
              : source === "practice"
                ? ["practice", "intake"]
                : [source],
        ids,
        destructive,
        message,
        confirm: (message: string) => window.confirm(message),
      });
      setLeaveNotice(
        allowed && !destructive
          ? "当前回答仍在本页保留。未保存的内容请先保存或导出；刷新、关闭或退出账号可能丢失。"
          : allowed
            ? ""
            : "已保留当前内容。同一份内容不再重复弹窗；请先保存或导出，再关闭或替换练习。",
      );
      return allowed;
    },
    [],
  );
  const confirmPracticeLeave = useCallback(
    (message: string, destructive: boolean, ids?: string[]) =>
      confirmLeave("practice", message, destructive, ids),
    [confirmLeave],
  );
  const confirmTaskLeave = useCallback(
    (message: string, destructive: boolean, ids?: string[]) =>
      confirmLeave("tasks", message, destructive, ids),
    [confirmLeave],
  );
  const confirmCourseLeave = useCallback(
    (message: string, destructive: boolean, ids?: string[]) =>
      confirmLeave("course", message, destructive, ids),
    [confirmLeave],
  );
  const confirmNavigation = useCallback(
    ({ from, to }: NavigationTransition) => {
      // These two pages retain the same identity-bound Stage2 editor. The
      // course creator has a separate lifetime and keeps its discard guard.
      const sharesStage2Editor =
        isAccountPreview &&
        learningOpen &&
        !protections.current.course &&
        !protections.current.processing &&
        from.view !== to.view &&
        [from.view, to.view].every((view) =>
          [
            "today",
            "monitor",
            "courses",
            "practice",
            "processing",
            "report",
          ].includes(view),
        );
      const retainsEditor =
        sharesStage2Editor ||
        (isAccountPreview &&
          learningOpen &&
          from.view === "practice" &&
          to.view === "practice" &&
          from.mode === to.mode &&
          from.psid === to.psid) ||
        (from.view === "practice" && !protections.current.intake) ||
        (from.view === "tasks" && to.view === "tasks" && !to.troute) ||
        (from.view === "courses" &&
          to.view === "courses" &&
          from.course === to.course &&
          to.ctab === "tasks");
      return confirmLeave(
        from.view === "courses" ? "course" : from.view,
        "当前有未保存的内容或正在处理的操作。继续离开吗？",
        !retainsEditor,
      );
    },
    [confirmLeave, isAccountPreview, learningOpen],
  );
  const presentLocation = useWorkbenchPageTransition();
  const {
    location,
    navigate,
    backToHistory,
    backToTaskSource,
    backFromReport,
  } = useWorkbenchLocation(protectedInput, confirmNavigation, presentLocation);
  const openGradingReport = (
    sessionId: string,
    operationId?: string,
    answerId?: string,
  ) =>
    navigate(
      {
        view: "report",
        rroute: sessionId,
        rop: operationId ?? "",
        raid: answerId ?? "",
      },
      false,
      !operationId,
    );
  const view = location.view,
    practiceMode = location.mode as RecallMode;
  const isLearningView = [
    "monitor",
    "courses",
    "practice",
    "processing",
    "report",
  ].includes(view);
  const setView = (view: string) => navigate({ view });
  const stage2ScopeKey = stage2
    ? JSON.stringify([
        stage2.owner,
        stage2.principal.grantRevision,
        stage2.principal.role,
        [...stage2.principal.capabilities].sort(),
      ])
    : "unconfirmed";
  // An old route or authenticated editor must never reopen a new one's card.
  const uploadScopeKey = JSON.stringify([
    stage2ScopeKey,
    accountSession?.csrfToken,
    stage2?.mode,
  ]);
  const [courseMaterialSlot, setCourseMaterialSlot] =
    useState<HTMLDivElement | null>(null);
  const updateMaterialChange = useCallback(
    (change: { materialVersionId: string; action: "withdraw" | "restore" }) =>
      setMaterialChange((previous) => ({
        ...change,
        scope: stage2ScopeKey,
        sequence: (previous?.sequence ?? 0) + 1,
      })),
    [stage2ScopeKey],
  );
  // Expire the request before committing another route or editor identity.
  // A rapid return must not revive it while a native close event is pending.
  if (
    uploadRequest &&
    (uploadRequest.scope !== uploadScopeKey || uploadRequest.view !== view)
  )
    setUploadRequest(null);
  if (view !== "today" && uploadChooserScope) setUploadChooserScope(null);
  const uploadOpen =
    uploadRequest?.scope === uploadScopeKey &&
    uploadRequest.view === view &&
    uploadRequest.open;
  const onUploadOpenChange = useCallback(
    (open: boolean) => {
      if (open && view !== "today" && !protections.current.intake)
        setUploadKind("material");
      setUploadRequest({ scope: uploadScopeKey, view, open });
    },
    [uploadScopeKey, view],
  );
  const updateCourseCatalog = useCallback(
    (courses: readonly CourseIdentity[]) =>
      setPrivateCourses({ scope: stage2ScopeKey, courses }),
    [stage2ScopeKey],
  );
  const courseCreated = useCallback(
    () => setCourseCatalogRevision((value) => value + 1),
    [],
  );
  const canWriteStage2Tasks =
    stage2?.principal.kind === "account" &&
    stage2.principal.capabilities.includes("own:tasks:write") &&
    Boolean(accountSession?.csrfToken);
  const requiresLogin = data?.storageMode === "cloud" || !!account;
  const canManagePasswords =
    accountSession?.account.canResetPasswords === true &&
    !sessionValidationPending &&
    !sessionUnconfirmed &&
    !loggingOut;
  const [openedSession, setOpenedSession] = useState<Session | null>(null),
    [archivedSessionIds, setArchivedSessionIds] = useState<string[]>([]);
  const login = useCallback(() => {
    clearResultQueries();
    cancelFocusRestore.current?.();
    cancelFocusRestore.current = null;
    sessionEnded.current = true;
    // A document navigation can remain pending. Keep every private portal and
    // new write gated until the old account's document has actually gone away.
    document.documentElement.dataset.workbenchRevalidating = "true";
    document.documentElement.dataset.workbenchSessionHidden = "true";
    confirmedSession.current = false;
    confirmedAccountSession.current = null;
    confirmedReadScope.current = null;
    validationFocus.current = null;
    protection.current = false;
    protections.current = {};
    leavePrompts.current = new LeavePromptCoordinator();
    readSequence.current++;
    // Clear the private tree before document navigation can stall rendering.
    flushSync(() => {
      setData(null);
      setAccountSession(null);
      setStage2Confirmation(null);
      setPrivateCourses(null);
      setShowLegacyHistory(false);
      setOpenedSession(null);
      setSessionUnconfirmed(false);
      setSessionValidationPending(true);
    });
    window.location.assign(new URL("/auth/login", window.location.origin).href);
  }, []);
  const concealSession = useCallback(() => {
    cancelFocusRestore.current?.();
    cancelFocusRestore.current = null;
    if (!document.documentElement.hasAttribute("data-workbench-revalidating")) {
      const element = document.activeElement;
      if (
        element instanceof HTMLElement &&
        (!validationFocus.current ||
          (element !== document.body &&
            !element.closest("#workbench-session-validation")))
      ) {
        validationFocus.current = { element };
        if (
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement
        )
          validationFocus.current = {
            element,
            start: element.selectionStart,
            end: element.selectionEnd,
            direction: element.selectionDirection,
          };
      }
    }
    document.documentElement.dataset.workbenchRevalidating = "true";
    document.documentElement.dataset.workbenchSessionHidden = "true";
  }, []);
  const suspendSession = useCallback(() => {
    // Retain the mounted, identity-bound editor memory behind the privacy gate.
    // Only an authenticated expiry or account change destroys those editors.
    concealSession();
    setSessionUnconfirmed(true);
    setSessionValidationPending(false);
  }, [concealSession]);
  const onArchived = useCallback((id: string, archived: boolean) => {
    setArchivedSessionIds((ids) =>
      archived
        ? [...new Set([...ids, id])]
        : ids.filter((value) => value !== id),
    );
    if (archived) setOpenedSession((s) => (s?.id === id ? null : s));
  }, []);
  function openTask(task: Task) {
    if (isPreview) return;
    const id = taskRouteId(task);
    if (id) navigate({ view: "tasks", troute: id, tdetail: "" });
  }
  function openNativePractice(
    sessionId?: string,
    mode: RecallMode = "recall",
    materialVersionId?: string,
  ) {
    if (
      !navigate({
        view: "practice",
        mode,
        psid: sessionId || "",
        mid: materialVersionId || "",
        pbsid: "",
        pbaid: "",
        pbinvalid: false,
      })
    )
      return;
    setNativeLearningTarget((previous) => ({
      scope: stage2ScopeKey,
      sequence: (previous?.sequence ?? 0) + 1,
      mode,
      sessionId,
      materialVersionId,
    }));
  }
  function openNativeMaterial(materialVersionId: string, courseId?: string) {
    if (
      !navigate({
        view: "courses",
        course: courseId ?? "",
        ctab: "materials",
        mid: materialVersionId,
      })
    )
      return;
    setNativeLearningTarget((previous) => ({
      scope: stage2ScopeKey,
      sequence: (previous?.sequence ?? 0) + 1,
      mode: "recall",
      materialVersionId,
    }));
  }
  function openNativeFollowup(basis: { sessionId: string; answerId: string }) {
    if (
      !navigate({
        view: "practice",
        mode: "drill",
        mid: "",
        psid: "",
        pbsid: basis.sessionId,
        pbaid: basis.answerId,
        pbinvalid: false,
      })
    )
      return;
    setNativeLearningTarget((previous) => ({
      scope: stage2ScopeKey,
      sequence: (previous?.sequence ?? 0) + 1,
      mode: "drill",
    }));
  }
  function openHistory(course = "", status = "") {
    navigate({
      view: "history",
      hroute: course,
      hcourse: course,
      hstatus: status,
      hweek: "",
      hmode: "",
      hq: "",
      hfrom: "",
      hto: "",
      hpage: 1,
      htab: "rounds",
      trash: false,
      hsid: "",
      hquestion: "",
      hfull: false,
      htpage: 1,
    });
  }
  function openUnderstandingRecord(sessionId = "") {
    navigate({
      view: "history",
      hmode: "understanding",
      hsid: sessionId,
      hroute: "",
      hcourse: "",
      hstatus: "",
      hq: "",
      hfrom: "",
      hto: "",
      hpage: 1,
    });
  }
  function returnToHistoryList() {
    if (
      !navigate({
        view: "history",
        trash: false,
        hsid: "",
        hquestion: "",
        hfull: false,
        htpage: 1,
      })
    )
      return false;
    setOpenedSession(null);
    return true;
  }
  function openPractice(session?: Session) {
    if (
      navigate({
        view: "practice",
        ...(session?.mode ? { mode: session.mode } : {}),
      })
    ) {
      if (session) setOpenedSession({ ...session });
    }
  }
  const refresh = useCallback(
    async (showBusy = true) => {
      const sequence = ++readSequence.current;
      if (showBusy) setBusy(true);
      const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 20000);
      try {
        const r = await fetch("/api/local/data", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (r.status === 401) {
          login();
          return false;
        }
        const d = (await r.json()) as Data & { error: string };
        if (!r.ok) throw new Error(d.error);
        if (
          d.account &&
          sessionIdentity.current &&
          d.account.id !== sessionIdentity.current
        ) {
          login();
          return false;
        }
        if (sequence === readSequence.current && !sessionEnded.current) {
          if (d.account) sessionIdentity.current = d.account.id;
          setData(d);
          if (sessionIdentity.current)
            cacheTaskWorkspace(sessionIdentity.current, d);
          setError("");
          setTaskReadError("");
        }
        return true;
      } catch (e) {
        if (sequence === readSequence.current)
          setError(
            e instanceof Error && e.name !== "AbortError"
              ? e.message
              : "状态读取超时，请重试",
          );
        return false;
      } finally {
        clearTimeout(timeout);
        if (showBusy) setBusy(false);
      }
    },
    [login],
  );
  const refreshTasks = useCallback(async () => {
    if (isAccountPreview) {
      await refresh(false);
      return;
    }
    const sequence = ++readSequence.current,
      controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const r = await fetch("/api/local/tasks/data", {
        signal: controller.signal,
        cache: "no-store",
      });
      if (r.status === 401) {
        login();
        return;
      }
      const d = (await r.json()) as Pick<
        Data,
        "tasks" | "taskSync" | "sync"
      > & { error?: string };
      if (!r.ok) throw new Error(d.error || "任务状态读取失败");
      if (sequence === readSequence.current) {
        setData((current) =>
          current
            ? { ...current, tasks: d.tasks, taskSync: d.taskSync, sync: d.sync }
            : current,
        );
        setTaskReadError("");
      }
    } catch (e) {
      if (sequence === readSequence.current)
        setTaskReadError(
          e instanceof Error && e.name !== "AbortError"
            ? e.message
            : "任务状态读取超时，请重试；上次读取的任务仍保留。",
        );
    } finally {
      clearTimeout(timeout);
    }
  }, [isAccountPreview, login, refresh]);
  const pollRefresh = useCallback(() => refresh(false), [refresh]);
  const syncStatus = useCloudSync(
    data?.cloudSync,
    null,
    pollRefresh,
    data?.storageMode === "cloud" && !isPreview && !isAccountPreview,
  );
  async function checkTask(t: Task, nextChecked: boolean) {
    if (
      sessionEnded.current ||
      (isAccountPreview && !canWriteStage2Tasks) ||
      taskWriteBusy.current
    )
      return;
    const identity = sessionIdentity.current,
      id = t.pageId || taskRouteId(t),
      current = () =>
        !sessionEnded.current && sessionIdentity.current === identity;
    if (isPreview) {
      setData((previous) =>
        previous
          ? {
              ...previous,
              tasks: previous.tasks.map((task) =>
                (task.pageId || taskRouteId(task)) === id
                  ? { ...task, webChecked: nextChecked, previewLocal: true }
                  : task,
              ),
            }
          : previous,
      );
      return;
    }
    const attemptKey = JSON.stringify([identity, id, t.version, nextChecked]),
      opId = taskAttempts.current.get(attemptKey) || crypto.randomUUID();
    taskAttempts.current.set(attemptKey, opId);
    taskWriteBusy.current = true;
    setCheckingTask(id);
    setError("");
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const input = {
        opId,
        kind: "update" as const,
        pageId: taskRouteId(t),
        baseVersion: t.version,
        patch: { completed: nextChecked },
      };
      const response = await fetch(
        canWriteStage2Tasks
          ? "/api/local/v2/tasks/save"
          : "/api/local/tasks/save",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(canWriteStage2Tasks
              ? { "X-Workbench-CSRF": accountSession!.csrfToken }
              : {}),
          },
          body: JSON.stringify(input),
          signal: controller.signal,
        },
      );
      const result = (await response.json()) as { error?: string } | null;
      if (!current()) return;
      const saved = confirmedSiteTask(response.status, result, input);
      if (!response.ok || !saved)
        throw new Error(
          result?.error || "尚未确认任务保存，请重试或刷新查看。",
        );
      taskAttempts.current.delete(attemptKey);
      setData((previous) =>
        previous
          ? {
              ...previous,
              tasks: previous.tasks.map((task) =>
                (task.pageId || taskRouteId(task)) === id ? saved : task,
              ),
            }
          : previous,
      );
      void refreshTasks();
    } catch (e) {
      if (current()) {
        setError(
          e instanceof Error && e.name === "AbortError"
            ? "保存响应超时，尚未确认结果；可再次点击重试或刷新查看。"
            : e instanceof Error
              ? e.message
              : "任务保存失败，请重试。",
        );
      }
    } finally {
      clearTimeout(timeout);
      taskWriteBusy.current = false;
      if (current()) setCheckingTask(null);
    }
  }

  async function logout() {
    if (loggingOut) return;
    if (
      protection.current &&
      !leavePrompts.current.request({
        destructive: true,
        message: "当前有未保存或仅本页保留的回答。确认退出并丢弃吗？",
        confirm: (message: string) => window.confirm(message),
      })
    ) {
      setLeaveNotice(
        "当前回答已保留。请先保存或导出，再退出账号；同一份内容不再重复弹窗。",
      );
      return;
    }
    setLoggingOut(true);
    setError("");
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const sessionResponse = await fetch("/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (sessionResponse.status === 401) {
        login();
        return;
      }
      if (!sessionResponse.ok)
        throw new Error("无法确认当前会话，请重试退出。");
      const session = (await sessionResponse.json()) as AccountSession;
      if (!session.csrfToken)
        throw new Error("当前会话缺少退出校验，请重新读取后重试。");
      const response = await fetch("/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-Workbench-CSRF": session.csrfToken,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
      if (response.status !== 401 && !response.ok)
        throw new Error("退出失败，请重试。");
      try {
        authChannel.current?.postMessage({ type: "session-ended" });
      } catch {
        /* Full navigation and focus validation remain available. */
      }
      login();
    } catch (e) {
      setError(
        e instanceof Error && e.name === "AbortError"
          ? "退出请求超时，请重试。"
          : e instanceof Error
            ? e.message
            : "退出失败，请重试。",
      );
      setLoggingOut(false);
    } finally {
      clearTimeout(timeout);
    }
  }
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel("unnc-workbench-session-v1");
    } catch {
      return;
    }
    authChannel.current = channel;
    channel.onmessage = (event) => {
      if (sessionEnded.current) return;
      const message = event.data as { type?: unknown; id?: unknown } | null;
      if (!message || typeof message !== "object") return;
      // Notifications can only discard a session. They never authorize an account.
      if (
        message.type === "session-ended" ||
        (message.type === "account-changed" &&
          typeof message.id === "string" &&
          message.id.length > 0 &&
          message.id.length <= 128 &&
          sessionIdentity.current &&
          message.id !== sessionIdentity.current)
      )
        login();
    };
    return () => {
      channel.onmessage = null;
      if (authChannel.current === channel) authChannel.current = null;
      channel.close();
    };
  }, [login]);
  // Initial data fetch owns the loading indicator until its asynchronous response.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);
  useEffect(() => {
    let active = true,
      validationSequence = 0,
      validationController: AbortController | null = null,
      silentRetry: ReturnType<typeof setTimeout> | null = null;
    const validate = async (
      silent = false,
      retryOnce = true,
    ): Promise<void> => {
      if (sessionEnded.current) return;
      if (silentRetry) clearTimeout(silentRetry);
      silentRetry = null;
      lastSessionValidation.current = Date.now();
      if (!silent) {
        concealSession();
        setSessionValidationPending(true);
      }
      validationController?.abort();
      const controller = new AbortController(),
        sequence = ++validationSequence;
      validationController = controller;
      const current = () => active && sequence === validationSequence;
      const unavailable = () => {
        if (!current() || sessionEnded.current) return;
        if (silent && confirmedSession.current) {
          // A transport failure adds no new identity evidence. Keep only the
          // previously confirmed account/scope and its mounted drafts usable;
          // every write still revalidates the current cookie/CSRF on the server.
          // One delayed retry belongs to this focus check, never to mutations.
          if (retryOnce)
            silentRetry = setTimeout(() => {
              silentRetry = null;
              void validate(true, false);
            }, SILENT_SESSION_RETRY_MS);
          return;
        }
        suspendSession();
      };
      const pausedForMaintenance = (response: Response) => {
        if (
          response.status !== 503 ||
          response.headers.get("X-Workbench-Maintenance") !== "1"
        )
          return false;
        // A maintenance response carries no evidence that identity changed.
        // The maintenance portal blocks submission while editor memory stays.
        if (current() && !sessionEnded.current) {
          setSessionValidationPending(false);
          if (confirmedSession.current) {
            setSessionUnconfirmed(false);
            revealSession();
          }
        }
        return true;
      };
      const timeout = setTimeout(() => {
        controller.abort();
        unavailable();
      }, 15000);
      try {
        const response = await fetch("/auth/me", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!current() || controller.signal.aborted || sessionEnded.current)
          return;
        if (pausedForMaintenance(response)) return;
        if (response.status === 401 || response.status === 403) {
          login();
          return;
        }
        if (!response.ok) throw new Error("无法确认当前会话");
        const session = (await response.json()) as AccountSession;
        if (current() && !controller.signal.aborted && !sessionEnded.current) {
          if (
            typeof session?.account?.id !== "string" ||
            !session.account.id ||
            typeof session.account.username !== "string" ||
            !session.account.username
          )
            throw new Error("无法确认当前账号");
          if (!["admin", "user"].includes(session.account.role)) {
            login();
            return;
          }
          if (
            sessionIdentity.current &&
            session.account.id !== sessionIdentity.current
          ) {
            login();
            return;
          }
          const previousSession = confirmedAccountSession.current;
          if (
            previousSession &&
            (previousSession.account.role !== session.account.role ||
              previousSession.account.username !== session.account.username ||
              previousSession.csrfToken !== session.csrfToken)
          ) {
            login();
            return;
          }
          let access: Stage2Access | null = null;
          if (session.account.role === "user") {
            const accessResponse = await fetch("/api/local/v2/me", {
              cache: "no-store",
              credentials: "same-origin",
              signal: controller.signal,
            });
            if (pausedForMaintenance(accessResponse)) return;
            access = await readStage2Access(accessResponse, session.account.id);
            if (!current() || controller.signal.aborted || sessionEnded.current)
              return;
          }
          sessionIdentity.current = session.account.id;
          const nextReadScope =
            access?.principal.kind === "account"
              ? {
                  ownerId: access.principal.accountId,
                  grantRevision: access.principal.grantRevision,
                }
              : null;
          if (
            confirmedReadScope.current?.ownerId !== nextReadScope?.ownerId ||
            confirmedReadScope.current?.grantRevision !==
              nextReadScope?.grantRevision
          ) {
            if (nextReadScope)
              activateDeviceReadScope(
                nextReadScope.ownerId,
                nextReadScope.grantRevision,
              );
            if (confirmedReadScope.current) {
              readSequence.current++;
              void refresh(false);
            }
            confirmedReadScope.current = nextReadScope;
          }
          const cachedWorkspace = readTaskWorkspace(session.account.id);
          if (cachedWorkspace)
            setData(
              (current) =>
                current ?? {
                  ...cachedWorkspace,
                  userRole: session.account.role,
                },
            );
          confirmedSession.current = true;
          confirmedAccountSession.current = session;
          setStage2Confirmation(access);
          setAccountSession(session);
          setSessionUnconfirmed(false);
          setSessionValidationPending(false);
          if (!identityAnnounced.current) {
            identityAnnounced.current = true;
            try {
              authChannel.current?.postMessage({
                type: "account-changed",
                id: session.account.id,
              });
            } catch {
              /* Cross-tab notices are optional; every tab still validates its session. */
            }
          }
        }
      } catch (error) {
        if (current() && !controller.signal.aborted && !sessionEnded.current) {
          if (error instanceof Stage2IdentityError) login();
          else unavailable();
        }
      } finally {
        clearTimeout(timeout);
        if (validationController === controller) validationController = null;
      }
    };
    const retry = () => validate();
    retrySessionValidation.current = retry;
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        readSequence.current++;
        void validate().then(() => {
          if (!sessionEnded.current) void refresh();
        });
      }
    };
    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        !validationController &&
        Date.now() - lastSessionValidation.current >=
          SESSION_RECHECK_INTERVAL_MS
      )
        void validate(confirmedSession.current);
    };
    void validate();
    const onReadMismatch = () => {
      concealSession();
      if (!validationController) void validate();
    };
    window.addEventListener("workbench-private-read-mismatch", onReadMismatch);
    window.addEventListener("workbench-auth-expired", login);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      if (silentRetry) clearTimeout(silentRetry);
      validationController?.abort();
      cancelFocusRestore.current?.();
      cancelFocusRestore.current = null;
      delete document.documentElement.dataset.workbenchRevalidating;
      delete document.documentElement.dataset.workbenchSessionHidden;
      validationFocus.current = null;
      if (retrySessionValidation.current === retry)
        retrySessionValidation.current = null;
      window.removeEventListener(
        "workbench-private-read-mismatch",
        onReadMismatch,
      );
      window.removeEventListener("workbench-auth-expired", login);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [login, refresh, suspendSession, revealSession, concealSession]);
  useEffect(() => {
    const context = (
      document as Document & {
        modelContext?: {
          registerTool: (
            tool: unknown,
            options?: unknown,
          ) => Promise<void> | void;
        };
      }
    ).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    for (const tool of [
      {
        name: "navigate_workbench",
        description: "打开工作台已有页面，不更改学习状态",
        inputSchema: {
          type: "object",
          properties: {
            view: {
              type: "string",
              enum: [
                "today",
                "tasks",
                "courses",
                "processing",
                "monitor",
                "practice",
                "history",
                "sync",
              ],
            },
            mode: { type: "string", enum: ["recall", "drill"] },
          },
          required: ["view"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false },
        execute: async (input: unknown) => {
          const v = (input as { view: string; mode?: RecallMode }).view;
          if (![...nav, ...secondaryPages].some((n) => n.id === v))
            throw new Error("页面无效");
          const m = (input as { mode?: RecallMode }).mode;
          if (
            !navigate({
              view: v,
              ...(v === "tasks" ? { troute: "" } : {}),
              ...(v === "practice"
                ? { mode: m === "drill" ? "drill" : "recall" }
                : {}),
            })
          )
            return { cancelled: true };
          return { view: v };
        },
      },
      {
        name: "read_workbench_summary",
        description: "读取工作台当前任务及到期回忆题数量",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async () => {
          const r = await fetch("/api/local/data");
          if (!r.ok) throw new Error("资料读取失败");
          const d: Data = await r.json();
          return {
            date: d.today,
            openTasks: d.tasks.filter((t) => !t.completed).length,
            dueQuestions: d.questions.filter((q) => q.due).length,
            drillQuestions: d.questions.filter(
              (q) =>
                q.active && q.drillQuestions && q.drillQuestions.length > 0,
            ).length,
            notionReadAt: d.sync.notionReadAt,
          };
        },
      },
    ]) {
      try {
        void Promise.resolve(
          context.registerTool(tool, { signal: lifecycle.signal }),
        ).catch(() => {});
      } catch {}
    }
    return () => lifecycle.abort();
  }, [navigate]);
  useEffect(() => {
    if (
      !data ||
      location.troute ||
      restoredTaskFocus.current === location ||
      sessionValidationPending ||
      sessionUnconfirmed
    )
      return;
    const focusId = window.history.state?.workbenchTaskFocusId;
    if (typeof focusId !== "string" || !focusId) return;
    const scrollY = window.history.state?.workbenchScrollY;
    let frame = 0;
    let observer: MutationObserver | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const interactions = ["pointerdown", "keydown", "wheel", "touchstart"];
    const stop = () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      clearTimeout(timeout);
      for (const name of interactions)
        window.removeEventListener(name, abandon);
    };
    const abandon = () => {
      // User intent (or the bounded deadline) consumes this restoration even
      // if a later task refresh reruns the effect for the same location.
      restoredTaskFocus.current = location;
      stop();
    };
    const restore = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const entry = Array.from(
          document.querySelectorAll<HTMLElement>("[data-task-open]"),
        ).find(
          (element) =>
            element.dataset.taskOpen === focusId &&
            element.getClientRects().length > 0,
        );
        if (entry) {
          entry.focus({ preventScroll: true });
          restoredTaskFocus.current = location;
          stop();
        }
        // Report height may arrive asynchronously. Its existing navigation
        // scroll restoration owns the position; focus must not fight it.
        if (
          location.view !== "report" &&
          typeof scrollY === "number" &&
          Number.isFinite(scrollY)
        )
          window.scrollTo({ top: scrollY, behavior: "instant" });
      });
    };
    if (location.view === "report") {
      observer = new MutationObserver(restore);
      observer.observe(
        document.querySelector(".grading-report-page") ?? document.body,
        {
          childList: true,
          subtree: true,
        },
      );
      timeout = setTimeout(abandon, 5000);
      for (const name of interactions)
        window.addEventListener(name, abandon, { once: true, passive: true });
    }
    restore();
    return stop;
  }, [data, location, sessionValidationPending, sessionUnconfirmed]);
  const open = data?.tasks.filter((t) => !t.completed) || [],
    week = open.filter((t) => t.withinWeek),
    due = data?.questions.filter((q) => q.due) || [];
  const drillEligible =
    data?.questions.filter(
      (q) => q.active && q.drillQuestions && q.drillQuestions.length > 0,
    ) || [];
  const pendingWeek = week.filter((t) => !t.webChecked);
  const focus = deadlineFocus(
    open,
    data?.end || "",
    data ? Date.parse(data.readAt) : syncStatus.now,
  );
  const earliestOverdue = focus.overdue,
    nearestMandatory = focus.nearest,
    isWithin48h = focus.within48h;
  const checkedTasks = open.filter((t) => t.webChecked && !t.webSyncedAt);
  const isCloud = data?.storageMode === "cloud";
  const s = syncStatus.sync,
    running = syncStatus.running,
    done = s?.finishedAt
      ? "上次云端同步 " + time(s.finishedAt)
      : "尚未云端同步";
  const initialLoading = !data && !error;
  return (
    <>
      <style>{sessionValidationCss}</style>
      {(initialLoading || sessionValidationPending || sessionUnconfirmed) && (
        <WorkbenchLoadingScreen failed={sessionUnconfirmed}>
          {sessionUnconfirmed ? (
            <div className="error-box session-unconfirmed" role="alert">
              <h1>无法确认当前账号</h1>
              <p>
                会话检查暂时不可用，个人资料已暂停显示。未保存的内容保留在当前页面，重新确认同一账号后可继续。
              </p>
              <Button
                disabled={sessionValidationPending}
                onClick={() => void retrySessionValidation.current?.()}
              >
                重新检查会话
              </Button>
              <a
                href={
                  "/auth/login?returnTo=" +
                  encodeURIComponent(
                    typeof window === "undefined"
                      ? "/"
                      : window.location.pathname + window.location.search,
                  )
                }
              >
                重新登录
              </a>
            </div>
          ) : undefined}
        </WorkbenchLoadingScreen>
      )}
      <SidebarProvider
        className="paper-workbench"
        data-session-owner={account?.id}
        aria-hidden={initialLoading || undefined}
        inert={
          initialLoading ||
          maintenanceBlocked ||
          sessionValidationPending ||
          sessionUnconfirmed ||
          undefined
        }
        style={
          {
            "--sidebar-width": "216px",
            visibility: initialLoading ? "hidden" : undefined,
          } as CSSProperties
        }
      >
        <Sidebar className="study-sidebar">
          <SidebarHeader className="paper-sidebar-header">
            <div className="brand">
              <div className="brand-mark">
                <BookOpen size={21} aria-hidden="true" />
              </div>
              <div>
                <strong>学习工作台</strong>
                <span>UNNC · YEAR 1</span>
              </div>
            </div>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu aria-label="主要导航">
                  <WorkbenchNavigation
                    view={view}
                    practiceMode={practiceMode}
                    accountPreview={isAccountPreview}
                    learningOpen={learningOpen}
                    onNavigate={(view, mode) =>
                      navigate({
                        view,
                        ...(view === "history"
                          ? {
                              hroute: "",
                              hsid: "",
                              hquestion: "",
                              hfull: false,
                            }
                          : {}),
                        ...(view === "tasks" ? { troute: "" } : {}),
                        ...(view === "monitor" ? { mid: "", course: "" } : {}),
                        ...(mode ? { mode } : {}),
                      })
                    }
                  />
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            <div className="sidebar-note">
              <span>PERSONAL WORKSPACE</span>
              <p>
                {isAccountPreview
                  ? "整理资料，理解知识，反复练习。"
                  : "桌面学习，手机查看。"}
              </p>
            </div>
          </SidebarContent>
          <SidebarFooter>
            <Button
              variant="ghost"
              className="account-logout"
              onClick={() => navigate({ view: "sync" })}
            >
              我的状态与设置
            </Button>
            {canManagePasswords && (
              <Button
                className="account-logout min-h-11"
                variant="ghost"
                asChild
              >
                <a href="/auth/accounts">密码重置</a>
              </Button>
            )}
            {requiresLogin && (
              <Button
                className="account-logout"
                variant="ghost"
                onClick={() => void logout()}
                disabled={loggingOut}
              >
                {loggingOut ? "正在退出…" : "退出登录"}
              </Button>
            )}
            <div className="profile">
              <div>
                {account?.username?.slice(0, 1).toUpperCase() ||
                  (isPreview ? "预" : "P")}
              </div>
              <span>
                {account?.username || (isPreview ? "预览账号" : "我的学习空间")}
                <small>
                  {isAccountPreview
                    ? "独立账号 · 内测"
                    : isPreview
                      ? "预览模式 · 不同步云端"
                      : data?.storageMode === "cloud"
                        ? "个人版 · 云端运行"
                        : "个人版 · 本机运行"}
                </small>
              </span>
            </div>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset>
          <header className="topbar">
            <div>
              <SidebarTrigger aria-label="切换导航" />
              <span>第一学期</span>
              <span className="top-divider">/</span>
              {view === "practice" ||
              view === "history" ||
              view === "report" ? (
                <>
                  <span>回忆练习</span>
                  <span className="top-divider">/</span>
                  <strong>
                    {view === "report"
                      ? "批改报告"
                      : view === "history"
                        ? "练习记录"
                        : practiceMode === "drill"
                          ? "精细追问"
                          : "回忆练习"}
                  </strong>
                </>
              ) : (
                <strong>
                  {view === "sync" && isAccountPreview
                    ? "我的状态"
                    : [...nav, ...secondaryPages].find((n) => n.id === view)
                        ?.label}
                </strong>
              )}
            </div>
            {!data ? (
              <div className="topbar-placeholder" aria-hidden="true" />
            ) : isAccountPreview ? (
              <div className="topbar-actions account-topbar">
                <span className="account-name" title={account?.username}>
                  {account?.username}
                </span>
                <span className="preview-badge">内测账号</span>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    void refresh();
                    if (view === "sync")
                      setStatusRefreshRevision((value) => value + 1);
                  }}
                  disabled={busy}
                  aria-label={
                    view === "sync" ? "重新读取我的额度与状态" : "刷新我的资料"
                  }
                >
                  <RefreshCw className={busy ? "spin" : ""} size={15} />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void logout()}
                  disabled={loggingOut}
                >
                  {loggingOut ? "退出中…" : "退出"}
                </Button>
              </div>
            ) : data.storageMode === "cloud" ? (
              <div className="topbar-actions">
                {isPreview && <span className="preview-badge">预览模式</span>}
                <span className="sync-time">
                  {syncStatus.readFailures >= 3
                    ? "同步状态读取失败"
                    : running
                      ? "学习助手同步中"
                      : syncStatus.state === "timeout"
                        ? "同步等待超时，可刷新状态"
                        : done}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    syncStatus.retry();
                    void refresh();
                  }}
                  disabled={busy}
                  aria-label="重新读取网站资料"
                  title={"重新读取网站资料（" + done + "）"}
                >
                  <RefreshCw size={15} />
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                onClick={() => {
                  syncStatus.retry();
                  void refresh();
                }}
                disabled={busy}
              >
                <RefreshCw className={busy ? "spin" : ""} size={15} />
                刷新本地资料
              </Button>
            )}
          </header>
          <main
            className={
              "workspace" +
              (view === "courses"
                ? " course-workspace"
                : view === "practice"
                  ? " practice-workspace"
                  : view === "processing"
                    ? " processing-workspace"
                    : view === "monitor"
                      ? " monitor-workspace"
                      : "")
            }
          >
            <SiteMaintenance
              canManage={stage2?.principal.role === "platform_owner"}
              canBypass={
                stage2?.principal.role === "platform_owner" ||
                stage2?.principal.role === "administrator"
              }
              csrfToken={accountSession?.csrfToken ?? ""}
              showControls={view === "sync"}
              onBlocked={setMaintenanceBlocked}
            />
            {data?.readWarnings?.map((warning, i) => (
              <p
                key={warning.area + ":" + i}
                role="status"
                className="sync-warning"
              >
                {warning.message}
              </p>
            ))}
            {taskReadError && (
              <div role="alert" className="error-box">
                任务状态读取失败：{taskReadError}。上次有效任务仍保留。
                <Button variant="outline" onClick={() => void refreshTasks()}>
                  重试读取任务
                </Button>
              </div>
            )}
            {syncStatus.state === "timeout" && (
              <p role="status" className="sync-warning">
                云端同步超过 20 分钟仍未确认完成。可以刷新读取最新状态。
              </p>
            )}
            {syncStatus.readFailures >= 3 && (
              <p role="status" className="sync-warning">
                连续三次读取失败，已暂停自动查询；点顶部刷新可重试。
              </p>
            )}
            {error && (
              <div role="alert" className="error-box">
                {error}
                <Button
                  onClick={() => {
                    syncStatus.retry();
                    void refresh();
                  }}
                  variant="outline"
                >
                  重试
                </Button>
              </div>
            )}
            {isPreview && (
              <div className="preview-banner" role="status">
                预览模式：回答仅在当前页面保留，不会保存或同步；请求模型批改时回答只发给模型，结果也只显示在本页。勾选、作答、批改等操作刷新或重新打开后恢复为
                admin 当前状态。
              </div>
            )}
            {leaveNotice && (
              <p role="status" className="preview-banner">
                {leaveNotice}
              </p>
            )}
            {isAccountPreview && view !== "today" && (
              <div
                className="account-preview-banner account-learning-banner"
                role="status"
              >
                <strong>
                  {view === "monitor" ? account?.username : "我的学习空间"}
                </strong>
                <p>
                  {view === "monitor" ? (
                    "资料与作答仅保存到本人账号。"
                  ) : (
                    <>
                      当前账号：<b>{account?.username}</b>
                      。课程资料、作答和学习记录保存到本人账号。
                    </>
                  )}
                </p>
              </div>
            )}
            {!data ? null : (
              <WorkbenchPageTransition
                location={location}
                cacheScope={uploadScopeKey}
                cacheAccountId={accountSession?.account.id}
              >
                <div
                  className={`page-heading${view === "today" ? " today-heading" : ""}`}
                  hidden={
                    (view === "tasks" && !!location.troute) || view === "report"
                  }
                >
                  <div>
                    <div className="eyebrow">
                      {isLearningView || isAccountPreview
                        ? [
                            data.week && data.week !== "未登记"
                              ? data.week
                              : view === "practice"
                                ? "回忆学习"
                                : view === "today"
                                  ? "今日安排"
                                  : "我的学习空间",
                            data.today,
                            data.today ? "北京时间" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : [data.week, data.today, data.today ? "北京时间" : ""]
                            .filter(Boolean)
                            .join(" · ")}
                      {data.importedAt && (
                        <>
                          {" "}
                          ·{" "}
                          <span
                            className={
                              Date.parse(data.readAt) -
                                Date.parse(data.importedAt) >
                              STALE_AFTER_MS
                                ? "stale-tag"
                                : undefined
                            }
                          >
                            资料更新于 {time(data.importedAt)}
                          </span>
                        </>
                      )}
                    </div>
                    <h1>
                      {view === "today"
                        ? "今天，从这里开始。"
                        : view === "practice"
                          ? practiceMode === "drill"
                            ? "回忆练习 · 精细追问"
                            : "回忆练习"
                          : view === "sync" && isAccountPreview
                            ? "我的状态"
                            : [...nav, ...secondaryPages].find(
                                (n) => n.id === view,
                              )?.label}
                    </h1>
                    {pageDescriptions[view] && (
                      <p className="page-description">
                        {pageDescriptions[view]}
                      </p>
                    )}
                  </div>
                  {view === "practice" && (
                    <Button variant="outline" onClick={() => openHistory()}>
                      练习记录
                    </Button>
                  )}
                  {view === "today" && (
                    <Button
                      className="home-upload-button"
                      aria-haspopup="dialog"
                      onClick={() => setUploadChooserScope(uploadScopeKey)}
                    >
                      <Upload aria-hidden="true" /> 上传
                    </Button>
                  )}
                </div>
                {view === "today" && (
                  <HomeUploadChooser
                    key={uploadScopeKey}
                    open={uploadChooserScope === uploadScopeKey}
                    onOpenChange={(open) =>
                      setUploadChooserScope(open ? uploadScopeKey : null)
                    }
                    available={
                      canUseIntake(
                        stage2?.principal ?? null,
                        "own:uploads:write",
                      ) && Boolean(accountSession?.csrfToken)
                    }
                    onChoose={(kind) => {
                      if (
                        kind !== uploadKind &&
                        protections.current.intake &&
                        !confirmLeave(
                          "intake",
                          "当前上传还有未保存内容，切换上传类别会替换这份草稿。继续吗？",
                          true,
                        )
                      )
                        return;
                      setUploadKind(kind);
                      setUploadChooserScope(null);
                      onUploadOpenChange(true);
                    }}
                  />
                )}
                {view === "monitor" && stage2 && accountSession?.csrfToken && (
                  <CourseMonitor
                    key={uploadScopeKey}
                    principal={stage2.principal}
                    csrfToken={accountSession.csrfToken}
                    courseId={location.course}
                    materialVersionId={location.mid}
                    onMaterial={openNativeMaterial}
                    onMaterials={(course) =>
                      navigate({ view: "courses", course, ctab: "materials" })
                    }
                    onPractice={(materialVersionId) =>
                      openNativePractice(undefined, "recall", materialVersionId)
                    }
                    onReport={(sessionId, answerId) =>
                      openGradingReport(sessionId, undefined, answerId)
                    }
                    onHistory={openHistory}
                  />
                )}
                {view === "today" && isAccountPreview && (
                  <AccountToday
                    data={data}
                    continuation={
                      stage2 && accountSession?.csrfToken && learningOpen ? (
                        <ContinueLearning
                          key={uploadScopeKey}
                          principal={stage2.principal}
                          csrfToken={accountSession.csrfToken}
                          onResume={openNativePractice}
                          onReport={openGradingReport}
                          onHistory={openHistory}
                          onCourses={() => navigate({ view: "courses" })}
                        />
                      ) : undefined
                    }
                    onCourses={() => navigate({ view: "courses" })}
                    onTask={openTask}
                    onTasks={() => navigate({ view: "tasks" })}
                    onPractice={(mode = "recall") =>
                      navigate({ view: "practice", mode })
                    }
                    onHistory={openHistory}
                    practiceAvailable={learningOpen}
                    drillAvailable={learningOpen}
                  />
                )}{" "}
                {view === "today" && !isAccountPreview && (
                  <>
                    <div className="metrics">
                      <div>
                        <span>未来七天的事项</span>
                        <strong>
                          {pendingWeek.length}
                          <small>项</small>
                        </strong>
                        <p>
                          {pendingWeek.filter((t) => !t.optional).length} 项必须
                          · {pendingWeek.filter((t) => t.optional).length}{" "}
                          项按需
                        </p>
                      </div>
                      <div>
                        <span>到期回忆题</span>
                        <strong>
                          {due.length}
                          <small>题</small>
                        </strong>
                        <p>
                          回忆练习 {due.length} 题 · 精细追问{" "}
                          {drillEligible.length} 题待补
                        </p>
                      </div>
                      <div>
                        <span>正在学习的课程</span>
                        <strong>
                          {data.courses.length}
                          <small>门</small>
                        </strong>
                        <p>
                          {data.storageMode === "cloud"
                            ? "资料与进度来自云端资料库"
                            : "资料与进度来自你的学习目录"}
                        </p>
                      </div>
                    </div>
                    <div className="today-grid">
                      <section className="task-section">
                        <div className="section-heading">
                          <h2>接下来七天</h2>
                          <span>
                            {data.today.slice(5)} — {data.end.slice(5)}
                          </span>
                        </div>
                        {checkedTasks.length > 0 && (
                          <p className="task-checked-hint">
                            {isPreview
                              ? `已勾选 ${checkedTasks.length} 项，仅本页预览，刷新后恢复。`
                              : `已有 ${checkedTasks.length} 项历史勾选尚未确认，请在任务中心核对。`}
                          </p>
                        )}
                        {earliestOverdue ? (
                          <div className="today-focus overdue-focus">
                            <div className="focus-header">
                              <span className="focus-badge danger">逾期</span>
                              <span className="focus-sub">建议优先处理</span>
                            </div>
                            <TaskRow
                              courses={data.courses}
                              task={earliestOverdue}
                              cloud={isCloud}
                              disabled={busy || !!checkingTask}
                              onCheck={checkTask}
                              onOpen={isPreview ? undefined : openTask}
                            />
                          </div>
                        ) : isWithin48h ? (
                          <div className="today-focus">
                            <div className="focus-header">
                              <span className="focus-badge">今日首要事项</span>
                              <span className="focus-sub">48 小时内截止</span>
                            </div>
                            <TaskRow
                              courses={data.courses}
                              task={nearestMandatory}
                              cloud={isCloud}
                              disabled={busy || !!checkingTask}
                              onCheck={checkTask}
                              onOpen={isPreview ? undefined : openTask}
                            />
                          </div>
                        ) : due.length > 0 ? (
                          <div className="today-focus">
                            <div className="focus-header">
                              <span className="focus-badge">今日首要事项</span>
                              <span className="focus-sub">
                                近期无 48 小时内截止的必须事项
                              </span>
                            </div>
                            <div className="focus-recall-main">
                              <div className="focus-recall-copy">
                                <div className="focus-recall-title">
                                  今天 {due.length} 道回忆题到期
                                </div>
                                <p className="focus-recall-tip">
                                  保持一题一答，每轮 6 题约 15
                                  分钟，结束后统一批改。
                                </p>
                              </div>
                              <Button
                                size="sm"
                                onClick={() =>
                                  navigate({
                                    view: "practice",
                                    mode: "recall",
                                  })
                                }
                                className="focus-recall-btn"
                              >
                                <Brain size={15} />
                                进入回忆练习
                              </Button>
                            </div>
                            {nearestMandatory && (
                              <div className="focus-secondary-row">
                                <span className="focus-secondary-tag">
                                  最近截止任务
                                </span>
                                {!isPreview && taskRouteId(nearestMandatory) ? (
                                  <a
                                    className="focus-secondary-title"
                                    data-task-open={taskRouteId(
                                      nearestMandatory,
                                    )}
                                    href={locationHref({
                                      ...locationDefaults,
                                      view: "tasks",
                                      troute: taskRouteId(nearestMandatory),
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
                                        openTask(nearestMandatory);
                                      }
                                    }}
                                  >
                                    {nearestMandatory.title.replace(
                                      /【(?:可选|按需)】/g,
                                      "",
                                    )}
                                  </a>
                                ) : (
                                  <span className="focus-secondary-title">
                                    {nearestMandatory.title.replace(
                                      /【(?:可选|按需)】/g,
                                      "",
                                    )}
                                  </span>
                                )}
                                <span className="focus-secondary-due">
                                  {nearestMandatory.due?.slice(5, 10)}{" "}
                                  {nearestMandatory.due?.slice(11)}
                                </span>
                                {/推断/.test(nearestMandatory.next) && (
                                  <span className="task-type">推测截止</span>
                                )}
                                {/^https:\/\//i.test(
                                  nearestMandatory.notion || "",
                                ) && (
                                  <a
                                    href={nearestMandatory.notion}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    aria-label={
                                      "查看来源：" + nearestMandatory.title
                                    }
                                  >
                                    <ExternalLink size={14} />
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="today-focus">
                            <div className="focus-header">
                              <span className="focus-badge">今日状态</span>
                            </div>
                            {focus.week.length > 0 ? (
                              <>
                                <p
                                  className="empty-line"
                                  style={{ padding: "6px 0", margin: 0 }}
                                >
                                  48 小时内没有必须截止的事项；七天内还有{" "}
                                  {focus.week.length} 项。
                                </p>
                                <TaskRow
                                  courses={data.courses}
                                  task={nearestMandatory}
                                  cloud={isCloud}
                                  disabled={busy || !!checkingTask}
                                  onCheck={checkTask}
                                  onOpen={isPreview ? undefined : openTask}
                                />
                              </>
                            ) : (
                              <>
                                <p
                                  className="empty-line"
                                  style={{ padding: "6px 0", margin: 0 }}
                                >
                                  七天内没有尚未勾选的必须事项。
                                </p>
                                {nearestMandatory && (
                                  <>
                                    <p className="muted">最近截止</p>
                                    <TaskRow
                                      courses={data.courses}
                                      task={nearestMandatory}
                                      cloud={isCloud}
                                      disabled={busy || !!checkingTask}
                                      onCheck={checkTask}
                                      onOpen={isPreview ? undefined : openTask}
                                    />
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        )}
                        {open.some((t) => t.overdue) && (
                          <>
                            <h3 className="danger">逾期未完成</h3>
                            {open
                              .filter((t) => t.overdue)
                              .map((t) => (
                                <TaskRow
                                  courses={data.courses}
                                  key={taskRouteId(t)}
                                  task={t}
                                  cloud={isCloud}
                                  disabled={busy || !!checkingTask}
                                  onCheck={checkTask}
                                  onOpen={isPreview ? undefined : openTask}
                                />
                              ))}
                          </>
                        )}
                        <h3>必须完成</h3>
                        {week
                          .filter((t) => !t.optional)
                          .map((t) => (
                            <TaskRow
                              courses={data.courses}
                              key={taskRouteId(t)}
                              task={t}
                              cloud={isCloud}
                              disabled={busy || !!checkingTask}
                              onCheck={checkTask}
                              onOpen={isPreview ? undefined : openTask}
                            />
                          ))}
                        {!week.some((t) => !t.optional) && (
                          <p className="empty-line">
                            这七天没有必须完成的事项。
                          </p>
                        )}
                        <h3 className="optional-heading">按需参加</h3>
                        {week
                          .filter((t) => t.optional)
                          .map((t) => (
                            <TaskRow
                              courses={data.courses}
                              key={taskRouteId(t)}
                              task={t}
                              cloud={isCloud}
                              disabled={busy || !!checkingTask}
                              onCheck={checkTask}
                              onOpen={isPreview ? undefined : openTask}
                            />
                          ))}
                      </section>
                      <aside>
                        <section className="recall-panel">
                          <div className="section-heading">
                            <h2>复习安排</h2>
                            <Brain size={19} />
                          </div>
                          {data.courses
                            .filter((c) => c.questions)
                            .map((c) => (
                              <div className="recall-course" key={c.id}>
                                <strong>{c.id}</strong>
                                <div className="mini-track">
                                  <span
                                    style={{
                                      width: `${(c.due / c.questions) * 100}%`,
                                    }}
                                  />
                                </div>
                                <span>{c.due} 题到期</span>
                              </div>
                            ))}
                          <p className="muted">一轮 6 题，约 15 分钟。</p>
                          <Button
                            className="start-button"
                            onClick={() =>
                              navigate({ view: "practice", mode: "recall" })
                            }
                          >
                            开始回忆练习
                          </Button>
                          <Button
                            variant="outline"
                            className="drill-start-button"
                            onClick={() =>
                              navigate({ view: "practice", mode: "drill" })
                            }
                          >
                            <Target size={15} />
                            精细追问
                            {drillEligible.length > 0
                              ? `（${drillEligible.length} 题待补）`
                              : ""}
                          </Button>
                        </section>
                        <section className="connection-note">
                          <Layers size={20} />
                          <h3>任务保存在网站</h3>
                          <p>
                            新增、编辑、完成和重新打开在网站保存成功后生效。
                          </p>
                          <span>任务读取：{time(data.readAt)}</span>
                          <button onClick={() => setView("sync")}>
                            查看同步状态
                          </button>
                        </section>
                      </aside>
                    </div>
                  </>
                )}
                {view === "tasks" && location.troute && (
                  <TaskDetailView
                    data={data}
                    readyForFocus={
                      !sessionValidationPending && !sessionUnconfirmed
                    }
                    taskId={location.troute}
                    onBack={backToTaskSource}
                  />
                )}{" "}
                {view === "tasks" &&
                  location.troute &&
                  stage2?.principal.kind === "account" &&
                  accountSession?.csrfToken &&
                  data.tasks.some(
                    (t) =>
                      taskRouteId(t) === location.troute &&
                      t.title.startsWith("复测 ·"),
                  ) && (
                    <ReviewTaskStart
                      key={uploadScopeKey + location.troute}
                      answerId={location.troute.replace(/^site_/, "")}
                      accountId={stage2.principal.accountId}
                      csrfToken={accountSession.csrfToken}
                      onOpen={(sessionId) =>
                        openNativePractice(sessionId, "recall")
                      }
                    />
                  )}
                {view === "tasks" && !location.troute && (
                  <AccountTasksView
                    key={stage2ScopeKey}
                    principal={stage2?.principal ?? null}
                    csrfToken={
                      stage2 ? (accountSession?.csrfToken ?? null) : null
                    }
                    data={data}
                    location={location}
                    navigate={navigate}
                    onChanged={() => void refreshTasks()}
                    onProtectionChange={onTaskProtection}
                    onConfirmLeave={confirmTaskLeave}
                  />
                )}{" "}
                {view === "courses" && (
                  <section
                    id="course-library"
                    className="course-library"
                    aria-label="课程与资料目录"
                    tabIndex={-1}
                  >
                    <ol
                      hidden={Boolean(location.course)}
                      className="course-workflow"
                      aria-label="资料学习流程"
                    >
                      <li>
                        <span>01</span>
                        <div>
                          <strong>选择课程</strong>
                          <p>选择课程，再上传资料</p>
                        </div>
                        <BookOpen size={20} aria-hidden="true" />
                      </li>
                      <li>
                        <span>02</span>
                        <div>
                          <strong>处理队列</strong>
                          <p>识别整理后自动归档</p>
                        </div>
                        <CircleCheck size={20} aria-hidden="true" />
                      </li>
                      <li>
                        <span>03</span>
                        <div>
                          <strong>开始练习</strong>
                          <p>从归档资料进入练习</p>
                        </div>
                        <Brain size={20} aria-hidden="true" />
                      </li>
                    </ol>
                    <div className="course-section-heading">
                      <div>
                        <h2>我的课程</h2>
                        <p>
                          {canUseIntake(
                            stage2?.principal ?? null,
                            "own:uploads:write",
                          )
                            ? "打开课程查看资料，或在这里新建课程。"
                            : "打开课程查看资料、任务与练习记录。"}
                        </p>
                      </div>
                      <div className="course-upload-actions">
                        <Button
                          variant="outline"
                          onClick={() => navigate({ view: "processing" })}
                        >
                          查看处理队列
                        </Button>
                      </div>
                    </div>
                    <CoursesView
                      onMaterialSlot={setCourseMaterialSlot}
                      data={data}
                      principal={stage2?.principal ?? null}
                      csrfToken={accountSession?.csrfToken}
                      privateCourses={
                        privateCourses?.scope === stage2ScopeKey
                          ? privateCourses.courses
                          : []
                      }
                      onCourseCreated={courseCreated}
                      onChanged={() => void refreshTasks()}
                      onHistory={openHistory}
                      location={location}
                      navigate={navigate}
                      onProtectionChange={onCourseProtection}
                      onConfirmLeave={confirmCourseLeave}
                    />
                  </section>
                )}
                {view === "processing" &&
                  stage2?.principal.kind === "account" &&
                  accountSession?.csrfToken && (
                    <ProcessingQueue
                      key={uploadScopeKey}
                      principal={stage2.principal}
                      csrfToken={accountSession.csrfToken}
                      courses={
                        privateCourses?.scope === stage2ScopeKey
                          ? privateCourses.courses
                          : []
                      }
                      targetIntakeId={location.intake}
                      onCourses={(courseId, materialVersionId) => {
                        if (materialVersionId)
                          openNativeMaterial(materialVersionId, courseId);
                        else
                          navigate({
                            view: "courses",
                            course: courseId ?? "",
                            mid: "",
                          });
                      }}
                      onPractice={(materialVersionId) =>
                        openNativePractice(
                          undefined,
                          "recall",
                          materialVersionId,
                        )
                      }
                      onArchived={() => void refreshTasks()}
                      onProtectionChange={onProcessingProtection}
                      onMaterialChange={updateMaterialChange}
                      getWithdrawWarning={() =>
                        protections.current.intake
                          ? "当前另有未保存的作答或上传草稿。关联题目在恢复资料前不可继续使用；草稿仍留在本页。"
                          : ""
                      }
                      onBeforeWithdraw={async () => true}
                    />
                  )}
                {(view === "courses" ||
                  view === "monitor" ||
                  view === "today" ||
                  view === "processing" ||
                  ((view === "practice" || view === "report") &&
                    isAccountPreview &&
                    learningOpen)) &&
                  stage2 &&
                  accountSession?.csrfToken && (
                    <CourseWorkspaceSurface
                      target={view === "courses" ? courseMaterialSlot : null}
                      hidden={
                        view === "processing" ||
                        view === "monitor" ||
                        view === "report" ||
                        (view === "courses" && location.ctab !== "materials")
                      }
                    >
                      <Stage2Workspace
                        key={stage2ScopeKey}
                        presentation={
                          view === "today"
                            ? "home"
                            : view === "practice" || view === "report"
                              ? "practice"
                              : view === "processing" || view === "monitor"
                                ? "processing"
                                : "courses"
                        }
                        uploadOpen={uploadOpen}
                        uploadKind={uploadKind}
                        onUploadOpenChange={onUploadOpenChange}
                        uploadDialogId={uploadDialogId}
                        onQueued={(intakeId) => {
                          onUploadOpenChange(false);
                          navigate({ view: "processing", intake: intakeId });
                        }}
                        principal={stage2.principal}
                        csrfToken={accountSession.csrfToken}
                        mode={stage2.mode}
                        learningEnabled={view !== "today"}
                        materialLifecycleEnabled={view === "courses"}
                        materialChange={
                          materialChange?.scope === stage2ScopeKey
                            ? materialChange
                            : undefined
                        }
                        learningMode={stage2.mode}
                        practiceMode={practiceMode}
                        practiceRequestId={
                          nativeLearningTarget?.scope === stage2ScopeKey
                            ? nativeLearningTarget.sequence
                            : undefined
                        }
                        practiceSessionId={location.psid || undefined}
                        invalidFollowupTarget={location.pbinvalid}
                        followupBasis={
                          location.pbsid && location.pbaid
                            ? {
                                sessionId: location.pbsid,
                                answerId: location.pbaid,
                              }
                            : undefined
                        }
                        onFollowup={openNativeFollowup}
                        onViewReport={openGradingReport}
                        reportOpen={view === "report"}
                        onPracticeSessionOpen={(sessionId, mode = "recall") => {
                          if (view !== "practice") return;
                          navigate(
                            {
                              view: "practice",
                              mode,
                              psid: sessionId,
                              pbsid: "",
                              pbaid: "",
                              pbinvalid: false,
                            },
                            true,
                            false,
                          );
                        }}
                        onPracticeSessionClose={() => {
                          navigate({
                            psid: "",
                            mid: "",
                            pbsid: "",
                            pbaid: "",
                            pbinvalid: false,
                          });
                          setNativeLearningTarget(null);
                        }}
                        practiceMaterialVersionId={location.mid || undefined}
                        onPractice={openNativePractice}
                        onMaterial={openNativeMaterial}
                        onUnderstandingRecord={openUnderstandingRecord}
                        onMastery={(mid, course) =>
                          navigate({
                            view: "monitor",
                            mid,
                            course: course ?? "",
                          })
                        }
                        currentCourseId={location.course}
                        courseRevision={courseCatalogRevision}
                        onCoursesChanged={updateCourseCatalog}
                        onCourseCreated={courseCreated}
                        onChanged={() => void refreshTasks()}
                        onProtectionChange={onIntakeProtection}
                      />
                    </CourseWorkspaceSurface>
                  )}
                {view === "report" && stage2 && accountSession?.csrfToken && (
                  <GradingReportPage
                    tasks={data.tasks}
                    onScheduled={() => void refreshTasks()}
                    onTasks={() => navigate({ view: "tasks" })}
                    onTask={openTask}
                    key={
                      stage2ScopeKey +
                      location.rroute +
                      location.rop +
                      location.raid
                    }
                    principal={stage2.principal}
                    csrfToken={accountSession.csrfToken}
                    sessionId={location.rroute}
                    operationId={location.rop || undefined}
                    answerId={location.raid || undefined}
                    onMastery={(mid) =>
                      navigate({ view: "monitor", mid, course: "" })
                    }
                    onBack={backFromReport}
                    onResume={() =>
                      openNativePractice(location.rroute, "recall")
                    }
                    onFollowup={openNativeFollowup}
                    onMaterial={openNativeMaterial}
                  />
                )}
                {view === "history" &&
                  isAccountPreview &&
                  stage2 &&
                  accountSession?.csrfToken && (
                    <div>
                      <div
                        className="understanding-actions"
                        aria-label="学习记录类型"
                      >
                        <Button variant="outline" onClick={() => openHistory()}>
                          回忆与追问记录
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => openUnderstandingRecord()}
                        >
                          理解记录
                        </Button>
                      </div>
                      {location.hmode === "understanding" ? (
                        <UnderstandingRecords
                          principal={stage2.principal}
                          csrfToken={accountSession.csrfToken}
                          mode={stage2.mode}
                          sessionId={location.hsid}
                          onSelect={openUnderstandingRecord}
                          onMaterial={openNativeMaterial}
                          onProtectionChange={onHistoryProtection}
                        />
                      ) : (
                        <PrivateLearningPanel
                          principal={stage2.principal}
                          csrfToken={accountSession.csrfToken}
                          mode={stage2.mode}
                          presentation="history"
                          onContinue={openNativePractice}
                          onViewReport={openGradingReport}
                          onFollowup={openNativeFollowup}
                          onProtectionChange={onHistoryProtection}
                        />
                      )}
                    </div>
                  )}
                {view === "history" &&
                  isAccountPreview &&
                  location.hmode !== "understanding" && (
                    <details
                      open={showLegacyHistory}
                      onToggle={(event) =>
                        setShowLegacyHistory(event.currentTarget.open)
                      }
                    >
                      <summary>旧版练习记录（只读）</summary>
                      {showLegacyHistory && (
                        <HistoryView
                          data={data}
                          location={location}
                          navigate={navigate}
                          onPractice={() => navigate({ view: "practice" })}
                          learningOpen={learningOpen}
                          onCourseBack={backToHistory}
                        />
                      )}
                    </details>
                  )}
                {view === "history" && !isAccountPreview && (
                  <HistoryView
                    data={data}
                    location={location}
                    navigate={navigate}
                    onChanged={() => void refresh()}
                    onArchived={onArchived}
                    onPractice={openPractice}
                    onCourseBack={backToHistory}
                  />
                )}
                {!isAccountPreview && (
                  <div hidden={view !== "practice"}>
                    <PracticeView
                      data={data}
                      mode={practiceMode}
                      initialCourse={location.pcourse}
                      onCourseChange={(pcourse) => navigate({ pcourse })}
                      onModeChange={(mode) => navigate({ mode }, false, false)}
                      onProtectionChange={onPracticeProtection}
                      onConfirmLeave={confirmPracticeLeave}
                      cloudSync={syncStatus.sync}
                      syncNow={new Date(syncStatus.now).toISOString()}
                      onChanged={() => void refresh()}
                      onHistory={openHistory}
                      onBackToList={returnToHistoryList}
                      initialSession={openedSession}
                      archivedSessionIds={archivedSessionIds}
                      onArchived={onArchived}
                    />
                  </div>
                )}
                {isAccountPreview &&
                  accountFeatures[view] &&
                  (view !== "practice" || !learningOpen) && (
                    <AccountFeatureUnavailable
                      feature={accountFeatures[view]}
                      onCourses={() => navigate({ view: "courses" })}
                    />
                  )}{" "}
                {view === "sync" && isAccountPreview && (
                  <AccountStatusView
                    key={stage2ScopeKey}
                    access={stage2}
                    csrfToken={accountSession?.csrfToken ?? null}
                    refreshRevision={statusRefreshRevision}
                    onPractice={() => navigate({ view: "practice" })}
                    onHistory={openHistory}
                  />
                )}
                {view === "sync" && !isAccountPreview && (
                  <SyncView data={data} onChanged={() => void refresh()} />
                )}
                {view === "sync" && stage2 && accountSession?.csrfToken && (
                  <AccountManagement
                    principal={stage2.principal}
                    csrfToken={accountSession.csrfToken}
                  />
                )}
                <footer className="page-footer">
                  <CircleCheck size={15} />
                  {isAccountPreview
                    ? "我的资料读取于"
                    : data.storageMode === "cloud"
                      ? "云端状态读取于"
                      : "本地资料读取于"}{" "}
                  {time(data.readAt)}
                </footer>
              </WorkbenchPageTransition>
            )}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </>
  );
}
function TaskRow({
  task: t,
  courses = [],
  cloud,
  disabled,
  onCheck,
  onOpen,
}: {
  task: Task;
  courses?: Data["courses"];
  cloud?: boolean;
  disabled?: boolean;
  onCheck?: (task: Task, checked: boolean) => void;
  onOpen?: (task: Task) => void;
}) {
  const id = taskRouteId(t);
  const content = (
    <>
      <div className={"task-date" + (t.overdue ? " danger" : "")}>
        <strong>{t.due?.slice(5, 10) || "按需"}</strong>
        <span>{t.due?.slice(11) || "当天"}</span>
      </div>
      <div className="task-copy">
        <div>
          <span className="task-id">{taskCourseLabel(t, courses)}</span>
          {taskPublicId(t) && (
            <span className="task-id">{taskPublicId(t)}</span>
          )}
          <span className="task-type">{t.type}</span>
          {t.webChecked && (
            <span className="task-type task-checked-tag">
              {t.previewLocal ? "已勾选 · 仅本页预览" : "已完成 · 网站已保存"}
            </span>
          )}
          {/推断/.test(t.next) && <span className="task-type">推测截止</span>}
        </div>
        <h4>{t.title.replace(/【(?:可选|按需)】/g, "")}</h4>
        <p>{t.next}</p>
      </div>
    </>
  );
  return (
    <div className={"task-row" + (t.webChecked ? " task-checked" : "")}>
      {cloud && (
        <label className={"task-check-target" + (disabled ? " disabled" : "")}>
          <Checkbox
            className="task-checkbox rounded-full"
            checked={t.previewLocal ? !!t.webChecked : t.completed}
            disabled={disabled}
            onCheckedChange={(c) => onCheck?.(t, !!c)}
            aria-label={"标记完成：" + t.title}
          />
        </label>
      )}
      {id && onOpen ? (
        <a
          className="task-open-main"
          data-task-open={id}
          href={locationHref({
            ...locationDefaults,
            view: "tasks",
            troute: id,
          })}
          aria-label={"查看任务：" + t.title}
          onClick={(event) => {
            if (
              event.button === 0 &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              onOpen(t);
            }
          }}
        >
          {content}
        </a>
      ) : (
        <div className="task-open-main">{content}</div>
      )}
      {/^https:\/\//i.test(t.notion || "") && (
        <a
          className="task-source-link"
          href={t.notion}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={"查看来源：" + t.title}
        >
          <ExternalLink size={17} />
        </a>
      )}
    </div>
  );
}

function AccountFeatureUnavailable({
  feature,
  onCourses,
}: {
  feature: string;
  onCourses: () => void;
}) {
  return (
    <section className="account-feature-disabled" role="status">
      <div className="account-overview-icon">
        <Layers size={25} />
      </div>
      <h2>{feature}暂未开放</h2>
      <p>暂时无法确认练习权限，请刷新页面重试。已保存的资料和作答仍会保留。</p>
      <Button variant="outline" onClick={onCourses}>
        查看我的课程
      </Button>
    </section>
  );
}
