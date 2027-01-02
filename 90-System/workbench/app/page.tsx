"use client";
import "../lib/workbench-browser-compat";
import { AccountActionDialog } from "./account/AccountActionDialog";
import {
  WorkspaceHeader,
  ChoiceBar,
  StudyPanel,
} from "../components/studio/workspace";
import { SessionModelProvider } from "../components/model-provider-name";
import { CourseRecovery } from "./course-recovery";
import { lazyView } from "../components/lazy-view";
import { WorkbenchUploads } from "../components/route-recovery";

import { CourseWorkspaceSurface } from "../components/course-workspace-surface";
import { WorkbenchBrand } from "../components/workbench-brand";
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
import { LeavePromptCoordinator } from "@/lib/leave-prompt.mjs";
import { SessionWriteGate } from "@/lib/session-write-gate.mjs";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { resolvePracticeTheme } from "@/lib/learning/practice-theme";
import { ControlIcon } from "../components/control-icon";
import {
  BookOpen,
  Brain,
  KeyRound,
  Link2,
  Layers,
  History,
  LogOut,
  Mail,
  RefreshCw,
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
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import {
  WorkbenchAdminLink,
  WorkbenchNavigation,
  primarySections,
  sectionActive,
  sectionLocked,
  WorkbenchSettingsLink,
} from "../components/workbench-navigation";
import { ContentLoading } from "../components/content-loading";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  LeaveSaveProvider,
  useLeaveSaves,
} from "@/hooks/use-save-before-leave";
import { TodayHaiku } from "./today-haiku";
import { TodayGreetingTitle } from "./today-greeting-title";
import { ReviewTaskStart } from "./learning/ReviewTaskStart";
import { useIdleMemoryWarm } from "../hooks/use-retained-state";
import { WarmCourseMonitor } from "./learning/WarmCourseMonitor";
import { HistoryWarmup } from "./learning/HistoryWarmup";
import { TaskCompletion } from "./account/TaskCompletion";
import { useTodayProgress, ProgressPreview } from "./account/TodayProgress";
import { AccountToday } from "./account/AccountToday";
import { LearningCalendar } from "./account/LearningCalendar";
import type { CalendarView } from "./account/TodayCalendar";
import {
  ShortFormNavigationProvider,
  useShortFormNavigation,
} from "../hooks/use-short-form-navigation";
import { FirstPracticeProvider } from "./account/first-practice-state";
import { UploadProgressNotice } from "./intake/UploadProgressNotice";
import { FirstUseGuide } from "./account/FirstUseGuide";
import { ContinueLearning } from "./account/ContinueLearning";
import { SiteMaintenance } from "./account/site-maintenance";
import type { MaterialChange } from "./stage2-workspace";
import {
  useStage2Access,
  readStage2Access,
  readStage2ModelStatus,
  Stage2IdentityError,
  type Stage2Access,
} from "../hooks/use-stage2-access";
import { WorkbenchLoadingScreen } from "@/components/workbench-loading-screen";
import { confirmedAccountStillOwnsSession } from "@/lib/session-continuity";
import {
  ActionLive,
  ActionPendingLabel,
  ActionPressRoot,
  WorkbenchNavProgress,
} from "@/components/action-control";
import type { ActionResult } from "@/hooks/use-action-pending";
import { beginPending } from "@/hooks/use-action-pending";
import { actionPendingProps } from "@/lib/action-feedback";
import {
  WorkbenchPageTransition,
  useWorkbenchPageTransition,
} from "@/components/workbench-page-transition";
import type { Data, Task, RecallMode } from "@/lib/workbench-types";
import { activateSessionIndex, clearSessionIndex } from "@/lib/session-index";
import { cacheTaskWorkspace, readTaskWorkspace } from "@/lib/task-result-cache";
import {
  clearResultQueries,
  revalidateResultQueries,
  invalidatePrivateReads,
  activateDeviceReadScope,
  mayHaveTaskWorkspace,
} from "@/lib/device-result-cache";
import {
  READ_SCOPE_REQUEST,
  PrivateReadScopeError,
  scopedPrivateReadResponse,
  type PrivateReadScope,
} from "@/lib/private-read-scope";
import { restoreSessionFocus } from "@/lib/session-focus";
import { subscribeForegroundResume } from "@/lib/foreground-resume";
import { privateWriteCoordinator as writeCoordinator } from "@/lib/private-write-coordinator";
import { canUsePrivateLearning } from "@/lib/learning/client";
import { canOpenAdminShell } from "@/lib/admin-shell-access";
import { canUseIntake } from "@/lib/intake/client";
import type { CourseIdentity } from "@/lib/stage2-contracts";
import {
  privateGetLimiter,
  isLimitedPrivateGet,
  runLimited,
} from "@/lib/private-get-limiter";
// Shared style-only imports belong to the entry. Splitting them between
// lazy panels made RSC preload non-existent JavaScript chunks.
import "./short-form-cards.css";
import "./learning/review-surface.css";
import "./course-workspace.css";
import "./practice-workspace.css";
import "./today-workspace.css";
import "./paper-workbench.css";
import "./warm-study-atelier.css";
import "./academic-folio.css";
import "./folio-entries.css";
import "../components/studio/workspace.css";
import { clearFocusClock, FocusClock } from "./focus-clock";
import { PenLine, Lightbulb } from "lucide-react";

const CoursesView = lazyView<
  Parameters<typeof import("./courses-view").CoursesView>[0]
>(() => import("./courses-view").then((m) => ({ default: m.CoursesView })), {
  recoverPath: "/courses",
  fallback: CourseRecovery,
});
const CourseMonitor = lazyView<
  Parameters<typeof import("./learning/CourseMonitor").CourseMonitor>[0]
>(() =>
  import("./learning/CourseMonitor").then((m) => ({
    default: m.CourseMonitor,
  })),
);
const AccountTasksView = lazyView<
  Parameters<typeof import("./tasks-view").AccountTasksView>[0]
>(() => import("./tasks-view").then((m) => ({ default: m.AccountTasksView })));
const AccountStatusView = lazyView<
  Parameters<typeof import("./account/status-view").AccountStatusView>[0]
>(() =>
  import("./account/status-view").then((m) => ({
    default: m.AccountStatusView,
  })),
);
const AccountManagement = lazyView<
  Parameters<typeof import("./account/management-view").AccountManagement>[0]
>(() =>
  import("./account/management-view").then((m) => ({
    default: m.AccountManagement,
  })),
);
const GradingReportPage = lazyView<
  Parameters<typeof import("./learning/GradingReportPage").GradingReportPage>[0]
>(() =>
  import("./learning/GradingReportPage").then((m) => ({
    default: m.GradingReportPage,
  })),
);
const PrivateLearningPanel = lazyView<
  Parameters<
    typeof import("./learning/PrivateLearningPanel").PrivateLearningPanel
  >[0]
>(() =>
  import("./learning/PrivateLearningPanel").then((m) => ({
    default: m.PrivateLearningPanel,
  })),
);
const UnderstandingRecords = lazyView<
  Parameters<
    typeof import("./learning/UnderstandingRecords").UnderstandingRecords
  >[0]
>(() =>
  import("./learning/UnderstandingRecords").then((m) => ({
    default: m.UnderstandingRecords,
  })),
);
const Stage2Workspace = lazyView<
  Parameters<typeof import("./stage2-workspace").Stage2Workspace>[0]
>(
  () =>
    import("./stage2-workspace").then((m) => ({ default: m.Stage2Workspace })),
  { recoverPath: "/courses" },
);
const ProcessingQueue = lazyView<
  Parameters<typeof import("./intake/ProcessingQueue").ProcessingQueue>[0]
>(() =>
  import("./intake/ProcessingQueue").then((m) => ({
    default: m.ProcessingQueue,
  })),
);
const HistoryView = lazyView<
  Parameters<typeof import("./history-view").HistoryView>[0]
>(() => import("./history-view").then((m) => ({ default: m.HistoryView })));
const TaskDetailView = lazyView<
  Parameters<typeof import("./task-detail-view").TaskDetailView>[0]
>(() =>
  import("./task-detail-view").then((m) => ({ default: m.TaskDetailView })),
);
const Exams = lazyView<Parameters<typeof import("./exams/Exams").default>[0]>(
  () => import("./exams/Exams"),
  { recoverPath: "/exams" },
);
// Today already owns the task shell, catalog, calendar and continuation
// summary. Import route modules without mounting editors or starting writes.
async function preloadCoreViews() {
  await Promise.all([
    AccountTasksView.preload(),
    CoursesView.preload(),
    CourseMonitor.preload(),
    Stage2Workspace.preload(),
    PrivateLearningPanel.preload(),
  ]);
  return true;
}
async function warmLibrary(signal: AbortSignal) {
  const { loadMaterialLibrary } = await import("./stage2-workspace");
  signal.throwIfAborted();
  return loadMaterialLibrary(signal);
}
function PageWarmup({
  accountId,
  library,
}: {
  accountId: string;
  library: boolean;
}) {
  // Keep the registration alive while the lazy workspace mounts and claims
  // its pending request. A direct workspace visit already owns that read.
  const [warmOnEntry] = useState(library);
  useIdleMemoryWarm("route:core", accountId, preloadCoreViews, true, 30000);
  useIdleMemoryWarm(
    "materials:library:first",
    accountId,
    warmLibrary,
    warmOnEntry,
    30000,
    undefined,
    undefined,
    true,
  );
  return null;
}
const nav = [
  ...primarySections,
  { id: "sync", label: "状态与设置", icon: Link2 },
];
const secondaryPages = [
  { id: "monitor", label: "掌握情况" },
  { id: "processing", label: "处理队列" },
];
const adminPage = { id: "admin", label: "网站管理" };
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
  modelProvider?: unknown;
  account: {
    id: string;
    username: string;
    usernameDisplay?: string;
    role: "admin" | "user";
    canResetPasswords?: boolean;
  };
  csrfToken: string;
  accountPreview: boolean;
  verifiedEmail?: string | null;
  emailMockAvailable?: boolean;
  emailInvitesAvailable?: boolean;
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
  return (
    <ShortFormNavigationProvider>
      <FirstPracticeProvider>
        <LeaveSaveProvider>
          <WorkbenchContent />
        </LeaveSaveProvider>
      </FirstPracticeProvider>
    </ShortFormNavigationProvider>
  );
}
function WorkbenchContent() {
  const shortFormNavigation = useShortFormNavigation();
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [taskReadError, setTaskReadError] = useState("");
  // Only freshly acknowledged task rows can seed the progress index. A
  // calendar refresh can finish before the task write has been reconciled.
  const [progressRows, confirmProgressRows] = useState<Data["tasks"] | null>(
    null,
  );
  const [taskShellOnly, setTaskShellOnly] = useState(false);
  const [workspaceReadFailed, setWorkspaceReadFailed] = useState(false);
  const initialWorkspaceStarted = useRef(false);
  const workspaceHasVisibleData = useRef(false);
  const workspaceAttempt = useRef(0);
  const workspaceRecoveryCount = useRef(0);
  const workspaceRecoveryPending = useRef(false);
  const [workspaceRecoverySignal, setWorkspaceRecoverySignal] = useState(0);
  const [sessionWrites] = useState(() => new SessionWriteGate());
  const [maintenanceBlocked, setMaintenanceBlocked] = useState(false);
  const [calendarChecking, setCalendarChecking] = useState(false);
  const [calendarView, setCalendarView] = useState<{
    scope: string;
    target: string;
    view: CalendarView;
  } | null>(null);
  const [courseCatalogRevision, setCourseCatalogRevision] = useState(0);
  const [materialChange, setMaterialChange] = useState<
    (MaterialChange & { scope: string }) | null
  >(null);
  const [privateCourses, setPrivateCourses] = useState<{
    scope: string;
    courses: readonly CourseIdentity[];
  } | null>(null);

  const [nativeLearningTarget, setNativeLearningTarget] = useState<{
    scope: string;
    sequence: number;
    mode: RecallMode;
    sessionId?: string;
    materialVersionId?: string;
    pentry?: string;
    reviewBasis?: { sessionId: string; answerId: string };
    followupIntent?: { sessionId: string; answerId: string };
    understandingIntent?: string;
  } | null>(null);
  const uploadDialogId = useId();
  const [uploadNotice, setUploadNotice] = useState<{
    scope: string;
    reference: string;
  } | null>(null);
  const [exitScope, setExitScope] = useState<string | null>(null);
  const [savingExit, setSavingExit] = useState(false);
  const [exitError, setExitError] = useState("");
  const leaveSaves = useLeaveSaves();
  const [uploadKind, setUploadKind] = useState<"schedule" | "material">(
    "material",
  );
  const [uploadRequest, setUploadRequest] = useState<{
    scope: string;
    view: string;
    open: boolean;
    suggestRecognition: boolean;
  } | null>(null);
  const [accountSession, setAccountSession] = useState<AccountSession | null>(
      null,
    ),
    [loggingOut, setLoggingOut] = useState(false),
    [manualRefresh, setManualRefresh] = useState(false),
    [manualRefreshResult, setManualRefreshResult] =
      useState<ActionResult | null>(null),
    [sessionUnconfirmed, setSessionUnconfirmed] = useState(false),
    [sessionValidationPending, setSessionValidationPending] = useState(false),
    [stage2Confirmation, setStage2Confirmation] = useState<Stage2Access | null>(
      null,
    );
  const emailReturnPending = useRef(false);
  const protection = useRef(false),
    leavePrompts = useRef(new LeavePromptCoordinator()),
    protections = useRef<Record<string, boolean>>({}),
    // A full read may race the lightweight task read. Only a newer task
    // request, write or session change invalidates that read before commit.
    taskReadGeneration = useRef(0),
    readSequence = useRef(0),
    workspaceBusyGeneration = useRef(0),
    manualRefreshGeneration = useRef(0),
    sessionIdentity = useRef(""),
    pendingWorkspace = useRef<Data | null>(null),
    confirmedWorkspace = useRef<Data | null>(null),
    taskVersion = useRef<{
      owner: string;
      etag: string;
      snapshot: Data;
    } | null>(null),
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
    delete document.documentElement.dataset.workbenchAuthRecheck;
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
    const id = accountSession?.account.id;
    if (id) document.documentElement.dataset.workbenchAccount = id;
    else delete document.documentElement.dataset.workbenchAccount;
  }, [accountSession]);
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
      // A part only updates its own upload operation and object storage. The
      // eventual publish invalidates the workspace; invalidating every 5 MiB
      // part would repeatedly restart unrelated course and workspace reads.
      const invalidatesPrivateReads =
        changesPrivateData &&
        !(
          method === "POST" &&
          url.pathname === "/api/local/v2/intake/large-part"
        );
      // Exam writes change the library and generation progress, not the
      // material catalog. Do not evict every private read for each step.
      const prefixes =
        url.pathname === "/api/local/v2/exams"
          ? ["exams:"]
          : url.pathname === "/api/local/v2/courses"
            ? ["courses:", "materials:", "tasks:", "learning:"]
            : url.pathname.includes("/tasks/")
              ? ["tasks:", "courses:", "reports:", "learning:dashboard:"]
              : url.pathname.includes("/intake/")
                ? [
                    "queue:",
                    "materials:",
                    "exams:",
                    "courses:",
                    "tasks:",
                    "reports:",
                    "learning:reports:",
                  ]
                : url.pathname.includes("/materials/")
                  ? [
                      "materials:",
                      "exams:",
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
      const writeSession = confirmedAccountSession.current;
      const writeAccountId = writeSession?.account.id;
      const writeScope = JSON.stringify([
        writeAccountId,
        writeSession?.csrfToken,
      ]);
      const finishWrite =
        invalidatesPrivateReads && writeAccountId
          ? writeCoordinator.begin(writeScope, prefixes)
          : null;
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
      if (invalidatesPrivateReads) {
        taskReadGeneration.current++;
        readSequence.current++;
        if (url.pathname !== "/api/local/v2/tasks/save")
          confirmedWorkspace.current = null;
        if (writeAccountId) {
          window.dispatchEvent(
            new CustomEvent("workbench-write-activity", {
              detail: { accountId: writeAccountId, active: true },
            }),
          );
          invalidatePrivateReads(writeAccountId, prefixes, {
            deferRefresh: true,
            writePath: url.pathname,
          });
        } else window.dispatchEvent(new Event("workbench-private-write"));
      }
      const limitPrivateGet =
        ["GET", "HEAD"].includes(method) &&
        url.origin === window.location.origin &&
        isLimitedPrivateGet(url.pathname);
      const dispatch = () => previousFetch.call(window, input, scopedInit);
      const grantAtDispatch = confirmedReadScope.current;
      const routeAtDispatch = window.location.href;
      const sent =
        changesPrivateData && sessionWrites.pending
          ? sessionWrites.dispatch(
              dispatch,
              () =>
                !document.hidden &&
                routeAtDispatch === window.location.href &&
                !sessionEnded.current &&
                !!writeAccountId &&
                writeAccountId ===
                  confirmedAccountSession.current?.account.id &&
                writeSession?.csrfToken ===
                  confirmedAccountSession.current?.csrfToken &&
                grantAtDispatch === confirmedReadScope.current &&
                !document.documentElement.hasAttribute(
                  "data-workbench-session-hidden",
                ),
              init?.signal ??
                (input instanceof Request ? input.signal : undefined),
            )
          : limitPrivateGet
            ? runLimited(privateGetLimiter, dispatch)
            : dispatch();
      return sent
        .finally(() => {
          const settled = finishWrite?.();
          if (
            finishWrite &&
            writeAccountId &&
            confirmedAccountSession.current?.account.id === writeAccountId &&
            confirmedAccountSession.current.csrfToken ===
              writeSession?.csrfToken
          )
            window.dispatchEvent(
              new CustomEvent("workbench-write-activity", {
                detail: {
                  accountId: writeAccountId,
                  active: writeCoordinator.hasActive(writeScope),
                },
              }),
            );
          if (
            settled &&
            writeAccountId &&
            confirmedAccountSession.current?.account.id === writeAccountId &&
            confirmedAccountSession.current.csrfToken ===
              writeSession?.csrfToken
          ) {
            invalidatePrivateReads(writeAccountId, settled, {
              writePath: url.pathname,
            });
            revalidateResultQueries(
              writeAccountId,
              settled.length
                ? settled
                : [
                    "tasks:",
                    "learning:",
                    "courses:",
                    "materials:",
                    "queue:",
                    "reports:",
                    "followup:",
                  ],
            );
          } else if (invalidatesPrivateReads && !writeAccountId) {
            window.dispatchEvent(new Event("workbench-private-write"));
          }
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
    const discardHeld = () => sessionWrites.discardHeldWrites();
    const onVisibility = () => {
      if (document.hidden) discardHeld();
    };
    window.addEventListener("pagehide", discardHeld);
    window.addEventListener("popstate", discardHeld);
    document.addEventListener("visibilitychange", onVisibility);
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
      discardHeld();
      window.removeEventListener("pagehide", discardHeld);
      window.removeEventListener("popstate", discardHeld);
      document.removeEventListener("visibilitychange", onVisibility);
      if (window.fetch === guardedFetch) window.fetch = previousFetch;
      for (const name of interactionEvents)
        document.removeEventListener(name, guardPrivateInteraction, true);
    };
  }, [sessionWrites]);
  const [leaveNotice, setNotice] = useState("");
  const noticeScope = useRef<{ sources: string[]; ids?: string[] } | null>(
    null,
  );
  const setLeaveNotice = useCallback(
    (text: string, scope?: { sources: string[]; ids?: string[] }) => {
      noticeScope.current = text && scope ? scope : null;
      setNotice(text);
    },
    [],
  );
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
      const warning = noticeScope.current;
      if (
        warning?.sources.includes(source) &&
        !leavePrompts.current.hasProtected(warning)
      )
        setLeaveNotice("");
      protection.current = Object.values(protections.current).some(Boolean);
    },
    [setLeaveNotice],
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
  // An account session without private learning still reaches the drill
  // panel, which renders its own lock. Recall and grading stay closed.
  const followupEntryLocked =
    !!stage2 &&
    stage2.principal.kind === "account" &&
    !!accountSession?.csrfToken &&
    !canUsePrivateLearning(stage2.principal);
  const protectedInput = useCallback(
    (transition?: NavigationTransition) => {
      if (shortFormNavigation.blocked()) return true;
      if (!transition) return protection.current;
      // Practice remains mounted across internal pages. Its hidden drafts still
      // protect document exits, but cannot block another page's navigation.
      const { from, to } = transition;
      if (
        transition.intent === "module-root" &&
        isAccountPreview &&
        learningOpen &&
        from.view === "practice" &&
        !protections.current.course &&
        !protections.current.processing
      )
        // Stage2 keeps the exact editor and queue mounted behind the root page.
        return false;
      if (
        from.view !== to.view &&
        [
          "today",
          "monitor",
          "courses",
          "practice",
          "processing",
          "report",
        ].includes(from.view) &&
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
    },
    [shortFormNavigation, isAccountPreview, learningOpen],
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
  const onPracticeProtection = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) =>
      registerProtection("practice", value, contents),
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
      if (destructive && shortFormNavigation.blocked()) {
        setLeaveNotice("操作结果尚未确认，请先核对原操作再离开。");
        return false;
      }
      const scope = {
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
      };
      const allowed = leavePrompts.current.request({
        ...scope,
        destructive,
        message,
        confirm: (message: string) => window.confirm(message),
      });
      setLeaveNotice(
        allowed && !destructive && leavePrompts.current.hasProtected(scope)
          ? "当前回答仍在本页保留。未保存的内容请先保存或导出；刷新、关闭或退出账号可能丢失。"
          : allowed
            ? ""
            : "已保留当前内容。保存或导出后可再次尝试离开。",
        scope,
      );
      return allowed;
    },
    [shortFormNavigation, setLeaveNotice],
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
      if (shortFormNavigation.blocked()) {
        setLeaveNotice("操作结果尚未确认，请先核对原操作再离开。");
        return false;
      }
      // These two pages retain the same identity-bound Stage2 editor. The
      // course creator has a separate lifetime and keeps its discard guard.
      const sharesStage2Editor =
        isAccountPreview &&
        learningOpen &&
        !protections.current.course &&
        !protections.current.processing &&
        from.view !== to.view &&
        [
          "today",
          "monitor",
          "courses",
          "practice",
          "processing",
          "report",
        ].includes(from.view);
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
    [
      confirmLeave,
      isAccountPreview,
      learningOpen,
      shortFormNavigation,
      setLeaveNotice,
    ],
  );
  const presentLocation = useWorkbenchPageTransition();
  const {
    location,
    navigate,
    navigateRoot,
    backToHistory,
    backToTaskSource,
    backFromReport,
    backFromFollowup,
    backToReviewSource,
  } = useWorkbenchLocation(protectedInput, confirmNavigation, presentLocation);
  useLayoutEffect(() => {
    sessionWrites.discardHeldWrites();
  }, [location, sessionWrites]);
  const sourceBackLabel = (key: string, fallback: string) => {
    const item =
      typeof window === "undefined" ? undefined : window.history.state?.[key];
    const source =
      item &&
      Number.isSafeInteger(item.index) &&
      item.index >= 0 &&
      item.index < window.history.state?.workbenchIndex
        ? item.location
        : undefined;
    const view = source?.view;
    if (view === "practice" && source.mode === "drill") return "返回错题追问";
    return (
      (
        {
          report: "返回批改报告",
          history: "返回练习记录",
          courses: "返回课程资料",
          practice: "返回回忆练习",
          today: "返回今天",
          tasks: "返回任务中心",
        } as Record<string, string>
      )[view] ?? fallback
    );
  };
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
  // Load only the requested route code during the first session check.
  // No private data or editor effects run until the identity gate opens.
  useEffect(() => {
    if (confirmedSession.current) return;
    const preload =
      view === "monitor"
        ? CourseMonitor.preload
        : view === "history"
          ? location.hmode === "understanding"
            ? UnderstandingRecords.preload
            : PrivateLearningPanel.preload
          : null;
    void preload?.().catch(() => {
      /* The normal route loader handles retries. */
    });
  }, [view, location.hmode]);
  const settingsLabel = "状态与设置";
  useEffect(() => {
    const label =
      view === "practice" && practiceMode === "drill"
        ? "错题追问"
        : view === "report"
          ? "批改报告"
          : [...nav, ...secondaryPages, adminPage].find(
              (item) => item.id === view,
            )?.label;
    document.title = label ? `${label} · SaliStudy` : "SaliStudy";
  }, [view, practiceMode]);
  const visibleLocation = useRef(location);
  useLayoutEffect(() => {
    visibleLocation.current = location;
  }, [location]);
  const historicalReadRequested =
    location.hmode === "legacy" ||
    (location.hmode !== "understanding" &&
      Boolean(location.hsid || location.hquestion));
  const isLearningView = [
    "monitor",
    "courses",
    "practice",
    "processing",
    "report",
  ].includes(view);
  const headingContext =
    isLearningView || isAccountPreview
      ? data?.week && data.week !== "未登记"
        ? data.week
        : view === "practice"
          ? "回忆学习"
          : view === "today"
            ? "今日安排"
            : ""
      : data?.week || "";
  function refreshExamReads() {
    if (view === "exams" && accountSession?.account.id)
      invalidatePrivateReads(accountSession.account.id, [
        "courses:catalog:exams",
        "materials:library:exams",
        "exams:",
      ]);
  }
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
  ]);
  // Keep a one-shot editor intent in memory. No question, answer or task text
  // is copied into the URL or between account scopes.
  const [taskIntent, setTaskIntent] = useState<{
    manageId?: string;
    review: boolean;
    due: string;
    courseId: string;
    scope: string;
    id: string;
  } | null>(null);
  const waitingForCatalog =
    taskShellOnly && privateCourses?.scope !== stage2ScopeKey;
  const beginTask =
    !waitingForCatalog &&
    stage2?.principal.kind === "account" &&
    stage2.principal.dataOwner === stage2.principal.accountId &&
    stage2.principal.capabilities.includes("own:tasks:write") &&
    accountSession?.csrfToken &&
    data?.account?.id === stage2.principal.accountId &&
    data.userRole !== "preview" &&
    data.storageMode === "cloud" &&
    data.taskSync?.authority === "website" &&
    data.taskSync.schemaReady &&
    !data.readWarnings?.some((w) => w.area === "device-cache")
      ? (due: string, courseId = "", review = false, manageId?: string) => {
          flushSync(() =>
            setTaskIntent({
              scope: uploadScopeKey,
              id: crypto.randomUUID(),
              manageId,
              review,
              due,
              courseId,
            }),
          );
          if (!navigateRoot("tasks")) {
            setTaskIntent(null);
            return false;
          }
          return true;
        }
      : undefined;
  const prepareReview = beginTask ? () => beginTask("", "", true) : undefined;
  // Retain an already visited Today view within this verified account scope.
  const [todayMemory, setTodayMemory] = useState({
    scope: uploadScopeKey,
    visited: false,
    target: { crdate: "", crsid: "", craid: "" },
  });
  let todaySnapshot = todayMemory;
  if (todaySnapshot.scope !== uploadScopeKey)
    todaySnapshot = {
      scope: uploadScopeKey,
      visited: false,
      target: { crdate: "", crsid: "", craid: "" },
    };
  if (
    view === "today" &&
    isAccountPreview &&
    (!todaySnapshot.visited ||
      todaySnapshot.target.crdate !== location.crdate ||
      todaySnapshot.target.crsid !== location.crsid ||
      todaySnapshot.target.craid !== location.craid)
  ) {
    todaySnapshot = {
      ...todaySnapshot,
      visited: true,
      target: {
        crdate: location.crdate,
        crsid: location.crsid,
        craid: location.craid,
      },
    };
  }
  if (todaySnapshot !== todayMemory) setTodayMemory(todaySnapshot);
  const todayTarget = todaySnapshot.target;
  const understandingMemoryScope = useRef(uploadScopeKey);
  useLayoutEffect(() => {
    understandingMemoryScope.current = uploadScopeKey;
  }, [uploadScopeKey]);
  const onUnderstandingMemoryProtection = useCallback(
    (scope: string, contents: Array<{ id: string; content: string }>) => {
      if (understandingMemoryScope.current !== scope) return;
      registerProtection("understanding-memory", contents.length > 0, contents);
    },
    [registerProtection],
  );
  const recognitionSuggestion = useRef(false);
  const onRecognitionSuggestion = useCallback((suggest: boolean) => {
    recognitionSuggestion.current = suggest;
  }, []);
  const [guideActivity, setGuideActivity] = useState<{
    scope: string;
    active: boolean;
  } | null>(null);
  const onFirstPracticeActiveChange = useCallback(
    (active: boolean) =>
      setGuideActivity((previous) =>
        previous?.scope === uploadScopeKey && previous.active === active
          ? previous
          : { scope: uploadScopeKey, active },
      ),
    [uploadScopeKey],
  );
  const tutorialMode =
    guideActivity?.scope === uploadScopeKey && guideActivity.active;
  // Retain the same authenticated editor and exact operation queue across
  // internal pages; hidden pages suspend its readers and report navigation.
  const [learningWorkspaceScope, setLearningWorkspaceScope] = useState<
    string | null
  >(null);
  const needsLearningWorkspace =
    learningOpen &&
    ["courses", "practice", "report", "processing", "monitor"].includes(view);
  const retainLearningWorkspace =
    learningOpen &&
    (needsLearningWorkspace || learningWorkspaceScope === uploadScopeKey);
  if (needsLearningWorkspace && learningWorkspaceScope !== uploadScopeKey)
    setLearningWorkspaceScope(uploadScopeKey);
  // Plan edits survive internal navigation in memory only.
  const retainedPlanScope = useRef<string | null>(null);
  const retainPlan = useCallback(() => {
    retainedPlanScope.current = uploadScopeKey;
  }, [uploadScopeKey]);
  const [courseMaterialSlot, setCourseMaterialSlot] =
    useState<HTMLDivElement | null>(null);
  const [sidebarRootRevision, setSidebarRootRevision] = useState(0);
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
  if (uploadNotice && uploadNotice.scope !== uploadScopeKey)
    setUploadNotice(null);
  if (exitScope && exitScope !== uploadScopeKey) setExitScope(null);
  const uploadOpen =
    uploadRequest?.scope === uploadScopeKey &&
    uploadRequest.view === view &&
    uploadRequest.open;
  const [workspaceScope, setWorkspaceScope] = useState<string | null>(null);
  const workspaceNeeded =
    uploadOpen ||
    tutorialMode ||
    ["courses", "practice", "report", "processing", "monitor"].includes(view);
  const retainWorkspace = workspaceNeeded || workspaceScope === uploadScopeKey;
  if (workspaceNeeded && workspaceScope !== uploadScopeKey)
    setWorkspaceScope(uploadScopeKey);
  const onUploadOpenChange = useCallback(
    (open: boolean) => {
      if (open && view !== "today" && !protections.current.intake)
        setUploadKind("material");
      // A late guide read must never change a form the user already opened.
      setUploadRequest({
        scope: uploadScopeKey,
        view,
        open,
        suggestRecognition: Boolean(
          open && tutorialMode && recognitionSuggestion.current,
        ),
      });
    },
    [uploadScopeKey, view, tutorialMode],
  );
  const updateCourseCatalog = useCallback(
    (courses: readonly CourseIdentity[] | null) =>
      setPrivateCourses(courses ? { scope: stage2ScopeKey, courses } : null),
    [stage2ScopeKey],
  );
  const courseCreated = useCallback(
    () => setCourseCatalogRevision((value) => value + 1),
    [],
  );
  const requiresLogin = data?.storageMode === "cloud" || !!account;
  const accountReady = Boolean(
    accountSession &&
    !sessionValidationPending &&
    !sessionUnconfirmed &&
    !loggingOut,
  );
  const canBindEmail =
    accountReady &&
    accountSession?.account.role === "user" &&
    accountSession.emailMockAvailable;
  const canInvite = accountReady && accountSession?.emailInvitesAvailable;
  const canManagePasswords =
    accountSession?.account.canResetPasswords === true &&
    !sessionValidationPending &&
    !sessionUnconfirmed &&
    !loggingOut;

  const canOpenAdmin =
    !sessionValidationPending &&
    !sessionUnconfirmed &&
    !loggingOut &&
    canOpenAdminShell(stage2?.principal);
  const login = useCallback(() => {
    clearFocusClock();
    const cleared = clearSessionIndex();
    clearResultQueries();
    cancelFocusRestore.current?.();
    cancelFocusRestore.current = null;
    sessionEnded.current = true;
    // A document navigation can remain pending. Keep every private portal and
    // new write gated until the old account's document has actually gone away.
    document.documentElement.dataset.workbenchRevalidating = "true";
    document.documentElement.dataset.workbenchSessionHidden = "true";
    delete document.documentElement.dataset.workbenchAccount;
    confirmedSession.current = false;
    pendingWorkspace.current = null;
    confirmedWorkspace.current = null;
    confirmedAccountSession.current = null;
    confirmedReadScope.current = null;
    validationFocus.current = null;
    protection.current = false;
    protections.current = {};
    leavePrompts.current = new LeavePromptCoordinator();
    taskReadGeneration.current++;
    readSequence.current++;
    // Clear the private tree before document navigation can stall rendering.
    flushSync(() => {
      confirmProgressRows(null);
      setData(null);
      workspaceHasVisibleData.current = false;
      setTaskShellOnly(false);
      setAccountSession(null);
      setStage2Confirmation(null);
      setPrivateCourses(null);

      setSessionUnconfirmed(false);
      setSessionValidationPending(true);
    });
    // The private tree is already hidden. Give storage a bounded chance
    // to finish before navigation, even in browsers with blocked IndexedDB.
    void Promise.race([
      cleared,
      new Promise((resolve) => setTimeout(resolve, 400)),
    ]).then(() => {
      window.location.assign(
        new URL("/auth/login", window.location.origin).href,
      );
    });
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
  function openTask(task: Task, fromCalendar = false) {
    if (isPreview) return;
    const id = taskRouteId(task);
    if (id) {
      window.history.replaceState(
        {
          ...window.history.state,
          workbenchCalendarTaskFocusId: fromCalendar ? id : undefined,
        },
        "",
      );
      navigate({ view: "tasks", troute: id, tdetail: "" });
    }
  }
  function openNativePractice(
    sessionId?: string,
    mode: RecallMode = "recall",
    materialVersionId?: string,
    reviewStart = false,
    courseId?: string,
    entry?: "initial" | "review" | "recall" | "understanding",
  ) {
    const pentry =
      entry === "understanding" ? "" : entry || (reviewStart ? "review" : "");
    if (
      !navigate(
        {
          view: "practice",
          mode,
          pentry,
          ...(courseId
            ? { pcourse: courseId }
            : location.view === "courses" && location.course
              ? { pcourse: location.course }
              : {}),
          psid: sessionId || "",
          mid: materialVersionId ?? "",
          pbsid: "",
          pbaid: "",
          pbinvalid: false,
        },
        false,
        true,
        reviewStart ? "review-start" : undefined,
      )
    )
      return;
    setNativeLearningTarget((previous) => ({
      scope: stage2ScopeKey,
      sequence: (previous?.sequence ?? 0) + 1,
      mode,
      sessionId,
      materialVersionId,
      pentry,
      ...(entry === "understanding"
        ? { understandingIntent: materialVersionId }
        : {}),
    }));
  }
  function openNativeReview(basis: { sessionId: string; answerId: string }) {
    if (
      !navigate({
        view: "practice",
        mode: "recall",
        pentry: "review",
        psid: "",
        mid: "",
        pbsid: "",
        pbaid: "",
        pbinvalid: false,
      })
    )
      return;
    setNativeLearningTarget((previous) => ({
      scope: stage2ScopeKey,
      sequence: (previous?.sequence ?? 0) + 1,
      mode: "recall",
      pentry: "review",
      reviewBasis: basis,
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
      followupIntent: basis,
    }));
  }
  function openHistory(course = "", status = "", mode: "" | "drill" = "") {
    navigate({
      view: "history",
      hroute: course,
      hcourse: course,
      hstatus: status,
      hweek: "",
      hmode: mode,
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
  const refresh = useCallback(
    async (showBusy = true) => {
      initialWorkspaceStarted.current = true;
      setWorkspaceReadFailed(false);
      setError("");
      const sequence = ++readSequence.current;
      const attempt = ++workspaceAttempt.current;
      const busyId = showBusy ? ++workspaceBusyGeneration.current : 0;
      if (showBusy) beginPending(() => setBusy(true));
      const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 20000);
      try {
        const r = await fetch("/api/local/data", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (sequence !== readSequence.current || sessionEnded.current)
          return false;
        if (r.status === 401 || r.status === 403) {
          login();
          return false;
        }
        const d = (await r.json()) as Data & { error: string };
        if (!r.ok)
          throw new Error(
            typeof d.error === "string" && d.error.trim()
              ? d.error
              : "服务暂时不可用，请重试",
          );
        if (
          d.account &&
          sessionIdentity.current &&
          d.account.id !== sessionIdentity.current
        ) {
          // Workspace catalog is not identity evidence. A focus 503 can race
          // a quiet /api/local/data read against another cookie; only /auth/me
          // may destroy the confirmed account.
          if (
            document.documentElement.hasAttribute(
              "data-workbench-auth-recheck",
            ) ||
            document.documentElement.hasAttribute("data-workbench-revalidating")
          )
            return false;
          login();
          return false;
        }
        if (sequence === readSequence.current && !sessionEnded.current) {
          if (d.account) sessionIdentity.current = d.account.id;
          workspaceHasVisibleData.current = true;
          confirmProgressRows(d.tasks);
          setData(d);
          setTaskShellOnly(false);
          workspaceRecoveryCount.current = 0;
          workspaceRecoveryPending.current = false;
          const currentSession = confirmedAccountSession.current;
          if (
            confirmedSession.current &&
            currentSession &&
            currentSession.account.id === d.account?.id
          ) {
            confirmedWorkspace.current = d;
            cacheTaskWorkspace(currentSession.account.id, d);
          } else pendingWorkspace.current = d;
          setError("");
          setTaskReadError("");
          return true;
        }
        return false;
      } catch (e) {
        if (sequence === readSequence.current) {
          initialWorkspaceStarted.current = false;
          setWorkspaceReadFailed(true);
          setError(
            e instanceof Error && e.name === "AbortError"
              ? "状态读取超时，请重试"
              : e instanceof Error && e.message
                ? e.message
                : "服务暂时不可用，请重试",
          );
        }
        return false;
      } finally {
        clearTimeout(timeout);
        if (
          attempt === workspaceAttempt.current &&
          sequence !== readSequence.current &&
          !sessionEnded.current
        ) {
          // A task refresh or upload invalidated this full read. Never leave
          // the lightweight shell permanently marked as still loading.
          initialWorkspaceStarted.current = false;
          setWorkspaceReadFailed(true);
          setError("资料状态已更新，请重新读取。");
          if (workspaceRecoveryCount.current < 1) {
            workspaceRecoveryCount.current++;
            workspaceRecoveryPending.current = true;
            setWorkspaceRecoverySignal((value) => value + 1);
          }
        }
        if (showBusy && busyId === workspaceBusyGeneration.current)
          setBusy(false);
      }
    },
    [login],
  );
  useEffect(() => {
    if (!workspaceRecoverySignal) return;
    const resume = () => {
      const session = confirmedAccountSession.current;
      if (
        !workspaceRecoveryPending.current ||
        !session ||
        sessionEnded.current ||
        initialWorkspaceStarted.current
      )
        return;
      const scope = JSON.stringify([session.account.id, session.csrfToken]);
      if (!writeCoordinator.hasActive(scope)) {
        workspaceRecoveryPending.current = false;
        void refresh(false);
      }
    };
    const onWrite = (event: Event) => {
      const detail = (
        event as CustomEvent<{ accountId?: string; active?: boolean }>
      ).detail;
      if (
        detail?.accountId === confirmedAccountSession.current?.account.id &&
        detail.active === false
      )
        resume();
    };
    window.addEventListener("workbench-write-activity", onWrite);
    resume();
    return () =>
      window.removeEventListener("workbench-write-activity", onWrite);
  }, [refresh, workspaceRecoverySignal, accountSession?.account.id]);
  const refreshTasks = useCallback(async () => {
    taskReadGeneration.current++;
    const sequence = ++readSequence.current,
      controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const checkedOwner = confirmedAccountSession.current?.account.id;
      const version = taskVersion.current;
      const mayReuse = Boolean(
        checkedOwner &&
        version?.owner === checkedOwner &&
        version.snapshot === confirmedWorkspace.current,
      );
      const r = await fetch("/api/local/tasks/data", {
        signal: controller.signal,
        cache: "no-store",
        headers:
          mayReuse && version ? { "If-None-Match": version.etag } : undefined,
      });
      if (r.status === 401) {
        if (sequence === readSequence.current) login();
        return false;
      }
      if (r.status === 304) {
        if (
          !mayReuse ||
          !version ||
          confirmedWorkspace.current !== version.snapshot ||
          checkedOwner !== confirmedAccountSession.current?.account.id ||
          sequence !== readSequence.current ||
          sessionEnded.current
        )
          return false;
        const readAt = r.headers.get("X-Workbench-Read-At");
        if (readAt) {
          const snapshot = { ...version.snapshot, readAt };
          confirmedWorkspace.current = snapshot;
          taskVersion.current = { ...version, snapshot };
          setData((current) => (current ? { ...current, readAt } : current));
        }
        confirmProgressRows(version.snapshot.tasks);
        setTaskReadError("");
        return true;
      }
      const d = (await r.json()) as Pick<
        Data,
        "tasks" | "taskSync" | "sync" | "account" | "readAt" | "today" | "end"
      > & { error?: string };
      if (r.status === 403) {
        if (sequence === readSequence.current) login();
        return false;
      }
      if (!r.ok)
        throw new Error(
          typeof d.error === "string" ? d.error : "任务状态读取失败",
        );
      const owner = confirmedAccountSession.current?.account.id;
      if (
        !Array.isArray(d.tasks) ||
        !d.sync ||
        (owner && d.account?.id !== owner)
      ) {
        if (sequence === readSequence.current) login();
        return false;
      }
      if (
        sequence === readSequence.current &&
        !sessionEnded.current &&
        owner === sessionIdentity.current
      ) {
        setData((current) =>
          current
            ? {
                ...current,
                tasks: d.tasks,
                taskSync: d.taskSync,
                sync: d.sync,
                ...(typeof d.readAt === "string" ? { readAt: d.readAt } : {}),
                ...(typeof d.today === "string" ? { today: d.today } : {}),
                ...(typeof d.end === "string" ? { end: d.end } : {}),
              }
            : current,
        );
        confirmProgressRows(d.tasks);
        const snapshot = confirmedWorkspace.current;
        if (snapshot?.account?.id === owner) {
          const next = {
            ...snapshot,
            tasks: d.tasks,
            taskSync: d.taskSync,
            sync: d.sync,
            ...(typeof d.readAt === "string" ? { readAt: d.readAt } : {}),
            ...(typeof d.today === "string" ? { today: d.today } : {}),
            ...(typeof d.end === "string" ? { end: d.end } : {}),
          };
          confirmedWorkspace.current = next;
          const etag = r.headers.get("ETag");
          taskVersion.current = etag ? { owner, etag, snapshot: next } : null;
          cacheTaskWorkspace(owner, next);
        } else taskVersion.current = null;
        setTaskReadError("");
        return true;
      }
      return false;
    } catch (e) {
      if (sequence === readSequence.current)
        setTaskReadError(
          e instanceof Error && e.name !== "AbortError"
            ? e.message
            : "任务状态读取超时，请重试；上次读取的任务仍保留。",
        );
      return false;
    } finally {
      clearTimeout(timeout);
      // A task mutation can supersede the initial full read. Keep loading the
      // catalog after the lightweight shell rather than leaving it incomplete.
      if (
        taskShellOnly &&
        sequence === readSequence.current &&
        !sessionEnded.current
      )
        void refresh(false);
    }
  }, [login, refresh, taskShellOnly]);

  // The server remains the authority for the date. The local clock only
  // triggers a fresh read when Beijing's day appears to have changed.
  useEffect(() => {
    if (!data?.today || !accountSession?.account.id) return;
    let running = false;
    let active = true;
    const check = () => {
      if (!active || running || document.visibilityState !== "visible") return;
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date());
      const value = (type: string) =>
        parts.find((part) => part.type === type)?.value;
      const currentDay = `${value("year")}-${value("month")}-${value("day")}`;
      if (currentDay === data.today) return;
      const session = confirmedAccountSession.current;
      if (
        !session ||
        writeCoordinator.blocks(
          JSON.stringify([session.account.id, session.csrfToken]),
          "tasks:",
        )
      )
        return;
      running = true;
      void refreshTasks().finally(() => {
        running = false;
      });
    };
    const timer = window.setInterval(check, 60_000);
    const offset = (Date.now() + 8 * 60 * 60_000) % 86_400_000;
    const midnightTimer = window.setTimeout(check, 86_400_000 - offset + 100);
    check();
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(midnightTimer);
    };
  }, [data?.today, accountSession?.account.id, refreshTasks]);

  const reviewTaskRefreshScope = useRef("");
  const reviewTaskGeneration = useRef(0);
  const reviewTaskRetryGeneration = useRef(-1);
  const reviewTaskRead = useRef<string | null>(null);
  const currentReviewScope = useRef(uploadScopeKey);
  useLayoutEffect(() => {
    currentReviewScope.current = uploadScopeKey;
  }, [uploadScopeKey]);
  const refreshReviewTasks = useCallback(() => {
    if (
      currentReviewScope.current !== uploadScopeKey ||
      reviewTaskRefreshScope.current !== uploadScopeKey ||
      reviewTaskRead.current === uploadScopeKey ||
      !["today", "tasks"].includes(visibleLocation.current.view)
    )
      return;
    const session = confirmedAccountSession.current;
    if (
      !session ||
      writeCoordinator.blocks(
        JSON.stringify([session.account.id, session.csrfToken]),
        "tasks:",
      )
    )
      return;
    const generation = reviewTaskGeneration.current;
    reviewTaskRead.current = uploadScopeKey;
    const request = refreshTasks();
    const sequence = readSequence.current;
    let applied = false;
    void request
      .then((ok) => {
        applied = ok;
        if (
          ok &&
          currentReviewScope.current === uploadScopeKey &&
          generation === reviewTaskGeneration.current
        )
          reviewTaskRefreshScope.current = "";
      })
      .finally(() => {
        if (reviewTaskRead.current === uploadScopeKey)
          reviewTaskRead.current = null;
        const retrySuperseded =
          !applied &&
          sequence !== readSequence.current &&
          reviewTaskRetryGeneration.current !== generation;
        if (retrySuperseded) reviewTaskRetryGeneration.current = generation;
        if (
          currentReviewScope.current === uploadScopeKey &&
          (generation !== reviewTaskGeneration.current || retrySuperseded)
        )
          window.dispatchEvent(new Event("workbench-review-refresh-needed"));
      });
  }, [uploadScopeKey, refreshTasks]);
  const onReviewTasksChanged = useCallback(() => {
    if (currentReviewScope.current !== uploadScopeKey) return;
    const session = confirmedAccountSession.current;
    if (
      !session ||
      session.account.id !== accountSession?.account.id ||
      session.csrfToken !== accountSession?.csrfToken
    )
      return;
    reviewTaskRefreshScope.current = uploadScopeKey;
    reviewTaskGeneration.current++;
    // Prevent a read started before the write from restoring stale tasks.
    taskReadGeneration.current++;
    readSequence.current++;
    if (
      !writeCoordinator.blocks(
        JSON.stringify([session.account.id, session.csrfToken]),
        "tasks:",
      )
    )
      invalidatePrivateReads(session.account.id, ["tasks:"]);
  }, [uploadScopeKey, accountSession?.account.id, accountSession?.csrfToken]);
  useEffect(() => {
    if (materialChange?.scope === stage2ScopeKey) onReviewTasksChanged();
  }, [materialChange, stage2ScopeKey, onReviewTasksChanged]);
  useEffect(() => {
    refreshReviewTasks();
    const settled = (event: Event) => {
      const detail = (
        event as CustomEvent<{ accountId?: string; prefixes?: string[] }>
      ).detail;
      const session = confirmedAccountSession.current;
      if (
        !session ||
        detail?.accountId !== session.account.id ||
        (detail.prefixes?.length && !detail.prefixes.includes("tasks:"))
      )
        return;
      refreshReviewTasks();
    };
    window.addEventListener("workbench-private-write", settled);
    window.addEventListener(
      "workbench-review-refresh-needed",
      refreshReviewTasks,
    );
    return () => {
      window.removeEventListener("workbench-private-write", settled);
      window.removeEventListener(
        "workbench-review-refresh-needed",
        refreshReviewTasks,
      );
    };
  }, [view, refreshReviewTasks]);

  async function logout(discard = false) {
    if (loggingOut) return;
    if (shortFormNavigation.blocked()) {
      setLeaveNotice("操作结果尚未确认，请先核对原操作再退出。");
      return;
    }
    if (protection.current && !discard) {
      setExitError("");
      setExitScope(uploadScopeKey);
      return;
    }
    setExitScope(null);
    beginPending(() => {
      setLoggingOut(true);
      setError("");
    });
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
      if (session.account.id !== accountSession?.account.id)
        throw new Error("账号已切换，请刷新页面。");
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
      if (message.type === "email-verified") {
        window.dispatchEvent(new Event("workbench-email-verified"));
        return;
      }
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
  useEffect(() => {
    const invalidateProgress = (event: Event) => {
      const { accountId, prefixes } = (event as CustomEvent).detail ?? {};
      if (accountId && accountId !== sessionIdentity.current) return;
      if (
        !prefixes?.length ||
        prefixes.some((p: string) => p.startsWith("tasks:"))
      )
        confirmProgressRows(null);
    };
    window.addEventListener(
      "workbench-private-write-start",
      invalidateProgress,
    );
    window.addEventListener("workbench-private-write", invalidateProgress);
    const clear = (event: Event) => {
      const owner = (event as CustomEvent<{ accountId?: string }>).detail
        ?.accountId;
      if (owner && owner !== sessionIdentity.current) return;
      confirmedWorkspace.current = null;
      pendingWorkspace.current = null;
    };
    window.addEventListener("workbench-device-cache-cleared", clear);
    window.addEventListener("workbench-result-removed", clear);
    return () => {
      window.removeEventListener(
        "workbench-private-write-start",
        invalidateProgress,
      );
      window.removeEventListener("workbench-private-write", invalidateProgress);
      window.removeEventListener("workbench-device-cache-cleared", clear);
      window.removeEventListener("workbench-result-removed", clear);
    };
  }, []);
  // WebKit may still run the deferred first read between beforeunload and
  // pagehide. A cancelled navigation must leave the normal read available.
  const workspaceDeparture = useRef<BeforeUnloadEvent | null>(null);
  useLayoutEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      workspaceDeparture.current = event;
    };
    const resume = () => {
      workspaceDeparture.current = null;
    };
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pageshow", resume);
    };
  }, []);
  // Let the authenticated task shell paint before starting the full catalog.
  // Other routes need the full workspace immediately; the fallback also covers
  // older accounts for which a task-only read is unavailable.
  useEffect(() => {
    if (initialWorkspaceStarted.current) return;
    if (view !== "today") {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled && !initialWorkspaceStarted.current) void refresh();
      });
      return () => {
        cancelled = true;
      };
    }
    let firstFrame = 0,
      secondFrame = 0;
    const start = () => {
      const departure = workspaceDeparture.current;
      if (departure && !departure.defaultPrevented) return;
      if (!initialWorkspaceStarted.current) void refresh(false);
    };
    const fallback = window.setTimeout(start, 2000);
    if (data)
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(start);
      });
    return () => {
      window.clearTimeout(fallback);
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [refresh, view, data]);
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
      // Mark the cookie check in-flight without concealing a confirmed
      // account. Quiet workspace SWR must not treat another cookie's data as
      // a completed identity change while this request can still 503.
      // This flag is not data-workbench-revalidating: that attribute blocks
      // writes and is reserved for the privacy gate.
      document.documentElement.dataset.workbenchAuthRecheck = "true";
      if (!silent && !confirmedSession.current) {
        concealSession();
        setSessionValidationPending(true);
      }
      validationController?.abort();
      const controller = new AbortController(),
        sequence = ++validationSequence;
      validationController = controller;
      const finishCheck =
        silent && confirmedSession.current ? sessionWrites.begin() : undefined;
      const current = () => active && sequence === validationSequence;
      const unavailable = () => {
        if (!current() || sessionEnded.current) return;
        if (
          confirmedSession.current &&
          !document.documentElement.hasAttribute(
            "data-workbench-session-hidden",
          )
        ) {
          // A transport failure adds no new identity evidence. Keep only the
          // previously confirmed account/scope and its mounted drafts usable;
          // every write still revalidates the current cookie/CSRF on the server.
          // One delayed retry belongs to this focus check, never to mutations.
          if (retryOnce)
            silentRetry = setTimeout(() => {
              silentRetry = null;
              void validate(true, false);
            }, SILENT_SESSION_RETRY_MS);
          else delete document.documentElement.dataset.workbenchAuthRecheck;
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
      // On a cold Today visit, overlap the lightweight task GET with
      // validation. It cannot populate the UI until both identity checks pass.
      const coldController = new AbortController();
      let adopted = false;
      const readTasks = () =>
        fetch("/api/local/tasks/data", {
          cache: "no-store",
          priority: "high",
          credentials: "same-origin",
          signal: AbortSignal.any([
            coldController.signal,
            AbortSignal.timeout(20000),
          ]),
        });
      const initialGeneration = taskReadGeneration.current;
      const earlyTasks =
        !confirmedSession.current &&
        ["/", "/today"].includes(window.location.pathname) &&
        !window.location.search &&
        !mayHaveTaskWorkspace()
          ? readTasks()
          : null;
      void earlyTasks?.catch(() => {});
      try {
        // Only first-entry identity checks run in parallel, behind the privacy
        // gate. Confirmed-session rechecks keep their existing auth-first path.
        const accessRead = !confirmedSession.current
          ? fetch("/api/local/v2/me", {
              cache: "no-store",
              priority: "high",
              credentials: "same-origin",
              signal: controller.signal,
            })
          : null;
        void accessRead?.catch(() => {});
        const response = await fetch("/auth/me", {
          cache: "no-store",
          priority: "high",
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
            !confirmedAccountStillOwnsSession(previousSession, session)
          ) {
            login();
            return;
          }
          let access: Stage2Access | null = null;
          if (session.account.role === "user") {
            const accessResponse = await (accessRead ??
              fetch("/api/local/v2/me", {
                cache: "no-store",
                priority: "high",
                credentials: "same-origin",
                signal: controller.signal,
              }));
            if (pausedForMaintenance(accessResponse)) return;
            access = await readStage2Access(accessResponse, session.account.id);
            if (access.mode === "disabled") access.modelCheck = "pending";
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
          const scopeChanged =
            confirmedReadScope.current?.ownerId !== nextReadScope?.ownerId ||
            confirmedReadScope.current?.grantRevision !==
              nextReadScope?.grantRevision;
          if (scopeChanged) {
            if (nextReadScope)
              activateDeviceReadScope(
                nextReadScope.ownerId,
                nextReadScope.grantRevision,
              );
            if (confirmedReadScope.current) {
              confirmedWorkspace.current = null;
              pendingWorkspace.current = null;
              taskReadGeneration.current++;
              readSequence.current++;
              void refresh(false);
            }
            confirmedReadScope.current = nextReadScope;
          }
          if (
            !previousSession ||
            previousSession.csrfToken !== session.csrfToken ||
            scopeChanged
          ) {
            if (nextReadScope && session.csrfToken)
              activateSessionIndex(
                nextReadScope.ownerId,
                nextReadScope.grantRevision,
                session.csrfToken,
              );
            else clearSessionIndex();
          }
          const cachedWorkspace = readTaskWorkspace(session.account.id);
          if (cachedWorkspace) {
            workspaceHasVisibleData.current = true;
            setTaskShellOnly(false);
            setData(
              (current) =>
                current ?? {
                  ...cachedWorkspace,
                  userRole: session.account.role,
                },
            );
          }
          confirmedSession.current = true;
          confirmedAccountSession.current = session;
          finishCheck?.(true);
          const freshWorkspace = pendingWorkspace.current;
          pendingWorkspace.current = null;
          if (freshWorkspace?.account?.id === session.account.id) {
            confirmedWorkspace.current = freshWorkspace;
            cacheTaskWorkspace(session.account.id, freshWorkspace);
          }
          // A fresh task-only read can reveal Today while the full catalog is
          // still loading. It is never cached as a complete workspace and may
          // not replace a confirmed full or device-cached snapshot.
          if (!cachedWorkspace && !freshWorkspace && access) {
            const sequence = ++taskReadGeneration.current;
            const ownsTaskRead = () =>
              active &&
              !sessionEnded.current &&
              sequence === taskReadGeneration.current &&
              confirmedAccountSession.current?.account.id ===
                session.account.id &&
              confirmedAccountSession.current?.csrfToken ===
                session.csrfToken &&
              confirmedReadScope.current?.grantRevision ===
                access.principal.grantRevision;
            adopted = true;
            void (
              earlyTasks && initialGeneration === sequence - 1
                ? earlyTasks
                : readTasks()
            )
              .then(async (response) => {
                if (response.status === 401 || response.status === 403) {
                  if (ownsTaskRead()) login();
                  return;
                }
                if (!response.ok) return;
                const value = (await response.json()) as Partial<Data>;
                if (
                  !ownsTaskRead() ||
                  confirmedWorkspace.current ||
                  workspaceHasVisibleData.current ||
                  value.account?.id !== session.account.id ||
                  !Array.isArray(value.tasks) ||
                  !value.sync ||
                  typeof value.today !== "string" ||
                  !value.today ||
                  typeof value.end !== "string" ||
                  typeof value.readAt !== "string"
                )
                  return;
                confirmProgressRows(value.tasks);
                setTaskShellOnly(true);
                setData(
                  (current) =>
                    current ?? {
                      today: value.today!,
                      end: value.end!,
                      readAt: value.readAt!,
                      week: "未登记",
                      project: "我的课程空间",
                      storageMode: "cloud",
                      account: value.account,
                      userRole: "user",
                      accountPreview: true,
                      courses: [],
                      questions: [],
                      sessions: [],
                      feedback: [],
                      recordings: null,
                      cloudSync: null,
                      tasks: value.tasks!,
                      taskSync: value.taskSync,
                      sync: value.sync!,
                    },
                );
              })
              .catch(() => {
                /* Full workspace read remains authoritative. */
              });
          }
          setStage2Confirmation((previous) =>
            JSON.stringify(previous) === JSON.stringify(access)
              ? previous
              : access,
          );
          if (access) {
            const confirmedAccess = access;
            void fetch("/api/local/v2/model-status", {
              cache: "no-store",
              credentials: "same-origin",
              signal: AbortSignal.timeout(10000),
            })
              .then((response) =>
                readStage2ModelStatus(response, confirmedAccess),
              )
              .then((mode) => {
                if (!current() || sessionEnded.current) return;
                setStage2Confirmation((previous) =>
                  current() &&
                  !sessionEnded.current &&
                  previous?.owner === confirmedAccess.owner &&
                  previous.principal.grantRevision ===
                    confirmedAccess.principal.grantRevision
                    ? {
                        ...previous,
                        mode: mode ?? "disabled",
                        modelCheck: mode === null ? "unavailable" : undefined,
                      }
                    : previous,
                );
              })
              .catch((error: unknown) => {
                if (!current() || sessionEnded.current) return;
                if (error instanceof Stage2IdentityError) {
                  login();
                  return;
                }
                setStage2Confirmation((previous) =>
                  current() &&
                  !sessionEnded.current &&
                  previous?.owner === confirmedAccess.owner &&
                  previous.principal.grantRevision ===
                    confirmedAccess.principal.grantRevision
                    ? {
                        ...previous,
                        mode: "disabled",
                        modelCheck: "unavailable",
                      }
                    : previous,
                );
              });
          }
          setAccountSession((previous) =>
            JSON.stringify(previous) === JSON.stringify(session)
              ? previous
              : session,
          );
          setSessionUnconfirmed(false);
          setSessionValidationPending(false);
          revealSession();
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
        controller.abort();
        if (!adopted) coldController.abort();
        finishCheck?.(false);
        if (validationController === controller) validationController = null;
      }
    };
    const retry = () => validate();
    retrySessionValidation.current = retry;
    const stopResume = subscribeForegroundResume((event) => {
      if (event.persisted) {
        taskReadGeneration.current++;
        readSequence.current++;
        if (confirmedSession.current) void validate(true);
        else
          void validate().then(() => {
            if (!sessionEnded.current) void refresh(false);
          });
        return;
      }
      if (!event.visible) return;
      if (
        validationController ||
        (!emailReturnPending.current &&
          Date.now() - lastSessionValidation.current <
            SESSION_RECHECK_INTERVAL_MS)
      )
        return;
      emailReturnPending.current = false;
      // Confirmed identity stays on screen during the silent recheck. An
      // unconfirmed or failed identity still conceals private content first.
      void validate(confirmedSession.current);
    });
    void validate();
    const onReadMismatch = () => {
      concealSession();
      if (!validationController) void validate();
    };
    const onEmailVerified = () => void validate(true);
    window.addEventListener("workbench-email-verified", onEmailVerified);
    window.addEventListener("workbench-private-read-mismatch", onReadMismatch);
    window.addEventListener("workbench-auth-expired", login);
    return () => {
      active = false;
      if (silentRetry) clearTimeout(silentRetry);
      validationController?.abort();
      cancelFocusRestore.current?.();
      cancelFocusRestore.current = null;
      delete document.documentElement.dataset.workbenchAuthRecheck;
      delete document.documentElement.dataset.workbenchRevalidating;
      delete document.documentElement.dataset.workbenchSessionHidden;
      validationFocus.current = null;
      if (retrySessionValidation.current === retry)
        retrySessionValidation.current = null;
      window.removeEventListener("workbench-email-verified", onEmailVerified);
      window.removeEventListener(
        "workbench-private-read-mismatch",
        onReadMismatch,
      );
      window.removeEventListener("workbench-auth-expired", login);
      stopResume();
    };
  }, [
    login,
    refresh,
    suspendSession,
    revealSession,
    concealSession,
    sessionWrites,
  ]);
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
    const calendarOrigin =
      location.view === "today" &&
      window.history.state?.workbenchCalendarTaskFocusId === focusId;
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
            element.getClientRects().length > 0 &&
            (location.view !== "today" ||
              Boolean(element.closest(".today-calendar")) === calendarOrigin),
        );
        if (entry) {
          entry.focus({ preventScroll: true });
          if (document.activeElement === entry) {
            restoredTaskFocus.current = location;
            stop();
          }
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
    if (location.view === "report" || calendarOrigin) {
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
  const openModule = (view: string, mode?: string) => {
    if (!navigateRoot(view, mode)) return false;
    onUploadOpenChange(false);
    setUploadNotice(null);
    setSidebarRootRevision((value) => value + 1);
    return true;
  };
  const progress = useTodayProgress(
    learningOpen && todaySnapshot.visited ? (stage2?.owner ?? "") : "",
    stage2?.principal.grantRevision ?? "",
    accountSession?.csrfToken ?? "",
  );
  const initialLoading = !data && !error;
  // Match the anonymous first paint to the pending validation screen.
  // Confirmed sessions can keep using the workspace's own loading state.
  const openingWorkspace = initialLoading && !accountSession;
  const identityPending =
    !isPreview &&
    !account?.username &&
    (initialLoading ||
      sessionValidationPending ||
      !data ||
      data.storageMode === "cloud");
  return (
    <SessionModelProvider.Provider value={accountSession?.modelProvider}>
      <style>{sessionValidationCss}</style>
      {(openingWorkspace || sessionUnconfirmed || sessionValidationPending) && (
        <WorkbenchLoadingScreen failed={sessionUnconfirmed}>
          {sessionUnconfirmed ? (
            <div className="error-box session-unconfirmed" role="alert">
              <h1>无法确认当前账号</h1>
              <p>
                暂时无法确认账号。请保留此标签页并重试，关闭页面可能丢失未保存的内容。
              </p>
              <Button
                disabled={sessionValidationPending}
                onClick={() => void retrySessionValidation.current?.()}
              >
                <ControlIcon icon={RefreshCw} />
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
      <WorkbenchUploads
        accountId={account?.id ?? ""}
        csrfToken={accountSession?.csrfToken ?? ""}
        safe={() => {
          const session = confirmedAccountSession.current;
          return (
            !!session &&
            confirmedSession.current &&
            !sessionEnded.current &&
            !sessionWrites.pending &&
            !loggingOut &&
            !sessionUnconfirmed &&
            !maintenanceBlocked &&
            !protection.current &&
            retainedPlanScope.current !== uploadScopeKey &&
            !shortFormNavigation.blocked() &&
            !uploadOpen &&
            !writeCoordinator.hasActive(
              JSON.stringify([session.account.id, session.csrfToken]),
            )
          );
        }}
      >
        <SidebarProvider
          className="paper-workbench academic-folio"
          data-session-owner={account?.id}
          inert={
            maintenanceBlocked ||
            openingWorkspace ||
            sessionUnconfirmed ||
            (sessionValidationPending && !initialLoading) ||
            undefined
          }
          style={
            {
              "--sidebar-width": "228px",
              visibility: openingWorkspace ? "hidden" : undefined,
            } as CSSProperties
          }
        >
          <ActionPressRoot />
          <WorkbenchNavProgress />
          <a
            className="workbench-skip-link"
            href="#workbench-main"
            onClick={() => {
              document
                .getElementById("workbench-main")
                ?.setAttribute("tabindex", "-1");
            }}
          >
            跳到主要内容
          </a>
          <Sidebar className="study-sidebar">
            <SidebarHeader className="paper-sidebar-header">
              <WorkbenchBrand />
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
                      followupLocked={followupEntryLocked}
                      onNavigate={openModule}
                    />
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>
            <SidebarFooter>
              {canOpenAdmin && (
                <WorkbenchAdminLink
                  active={view === "admin"}
                  onNavigate={() => openModule("admin")}
                />
              )}
              <WorkbenchSettingsLink
                label={settingsLabel}
                showQuota={isAccountPreview && learningOpen}
                active={view === "sync"}
                onNavigate={() => openModule("sync")}
              />
              {canManagePasswords && (
                <AccountActionDialog session={accountSession} action="reset">
                  <Button
                    className="account-logout min-h-11"
                    variant="ghost"
                    type="button"
                  >
                    <ControlIcon icon={KeyRound} />
                    密码重置
                  </Button>
                </AccountActionDialog>
              )}
              {accountSession &&
                canBindEmail &&
                !accountSession.verifiedEmail && (
                  <AccountActionDialog
                    session={accountSession}
                    action="binding"
                  >
                    <Button
                      className="account-logout min-h-11"
                      variant="ghost"
                      type="button"
                    >
                      <ControlIcon icon={Mail} />
                      验证邮箱
                    </Button>
                  </AccountActionDialog>
                )}
              {accountSession && canInvite && (
                <AccountActionDialog session={accountSession} action="invite">
                  <Button
                    className="account-logout min-h-11"
                    variant="ghost"
                    type="button"
                  >
                    <Mail size={16} aria-hidden="true" />
                    指定邮箱邀请
                  </Button>
                </AccountActionDialog>
              )}
              <Button
                variant="ghost"
                className="account-logout"
                disabled={busy || manualRefresh || loggingOut}
                {...actionPendingProps(manualRefresh)}
                onClick={() => {
                  refreshExamReads();
                  const token = ++manualRefreshGeneration.current;
                  beginPending(() => {
                    setManualRefresh(true);
                    setManualRefreshResult(null);
                  });
                  void refresh()
                    .then((ok) => {
                      if (token !== manualRefreshGeneration.current) return;
                      setManualRefreshResult(
                        ok
                          ? { tone: "status", message: "资料已更新" }
                          : {
                              tone: "alert",
                              message: "刷新失败，请重试",
                            },
                      );
                    })
                    .finally(() => {
                      if (token === manualRefreshGeneration.current)
                        setManualRefresh(false);
                    });
                }}
              >
                <RefreshCw size={16} aria-hidden="true" />
                <ActionPendingLabel
                  pending={manualRefresh}
                  pendingLabel="正在刷新…"
                >
                  刷新资料
                </ActionPendingLabel>
              </Button>
              <ActionLive result={manualRefreshResult} />
              {requiresLogin && (
                <Button
                  className="account-logout"
                  variant="ghost"
                  onClick={() => void logout()}
                  disabled={loggingOut || manualRefresh}
                  {...actionPendingProps(loggingOut)}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <ActionPendingLabel
                    pending={loggingOut}
                    pendingLabel="正在退出…"
                  >
                    退出登录
                  </ActionPendingLabel>
                </Button>
              )}
              <div className="profile">
                <div>
                  {identityPending
                    ? "…"
                    : account?.username?.slice(0, 1).toUpperCase() ||
                      (isPreview ? "访" : "P")}
                </div>
                <span>
                  {identityPending
                    ? "账号"
                    : account?.username || (isPreview ? "未登录" : "个人账号")}
                  <small>
                    {identityPending
                      ? "正在确认账号"
                      : isAccountPreview
                        ? "个人账号"
                        : isPreview
                          ? "请登录后查看"
                          : data?.storageMode === "cloud"
                            ? "云端已同步"
                            : "个人版 · 本机运行"}
                  </small>
                </span>
              </div>
            </SidebarFooter>
          </Sidebar>
          {/* SidebarInset renders a main. Keep the single landmark on the skip target. */}
          <div
            data-slot="sidebar-inset"
            className="relative flex w-full flex-1 flex-col"
          >
            <header className="workbench-mobile-bar">
              <SidebarTrigger
                className="workbench-nav-toggle"
                aria-label="打开导航"
              />
              <span className="workbench-mobile-title">
                <span className="workbench-monogram" aria-hidden="true">
                  S
                </span>
                SaliStudy
              </span>
            </header>
            <nav className="studio-topbar" aria-label="书桌主导航">
              <div className="studio-topbar-inner">
                <button
                  type="button"
                  className="studio-brand-trigger"
                  onClick={() => openModule("today")}
                  aria-label="返回今天"
                >
                  <WorkbenchBrand />
                </button>
                <div className="studio-nav-links">
                  {primarySections.map((item) => {
                    const isPracticeLocked = sectionLocked(
                      item.id,
                      isAccountPreview,
                      learningOpen,
                    );
                    const active = sectionActive(item.id, view);
                    if (isPracticeLocked) {
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled
                          aria-label={item.label}
                          className="studio-nav-tab is-locked"
                          title="正在准备回忆练习…"
                        >
                          <item.icon size={18} aria-hidden="true" />
                          <span>{item.short}</span>
                        </button>
                      );
                    }
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.label}
                        className={`studio-nav-tab${active ? " is-active" : ""}`}
                        aria-current={active ? "page" : undefined}
                        onClick={() => openModule(item.id)}
                      >
                        <item.icon size={18} aria-hidden="true" />
                        <span>{item.short}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="studio-topbar-actions">
                  <a
                    className="studio-icon-btn"
                    href="/hub"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="在新标签页打开工具箱"
                  >
                    工具箱
                  </a>
                  {canOpenAdmin && (
                    <button
                      type="button"
                      className={`studio-icon-btn${view === "admin" ? " is-active" : ""}`}
                      onClick={() => openModule("admin")}
                      title="网站管理"
                      aria-label="网站管理"
                    >
                      管理
                    </button>
                  )}
                  {accountSession && canInvite && (
                    <AccountActionDialog
                      session={accountSession}
                      action="invite"
                    >
                      <button
                        type="button"
                        className="studio-icon-btn"
                        title="指定邮箱邀请"
                      >
                        邀请
                      </button>
                    </AccountActionDialog>
                  )}
                  <button
                    type="button"
                    className={`studio-icon-btn${view === "sync" ? " is-active" : ""}`}
                    onClick={() => openModule("sync")}
                    title={
                      isAccountPreview && learningOpen
                        ? "状态与设置 · 今日批改额度"
                        : settingsLabel
                    }
                    aria-label={settingsLabel}
                  >
                    设置
                  </button>
                  <button
                    type="button"
                    className="studio-icon-btn"
                    disabled={manualRefresh || loggingOut}
                    onClick={() => {
                      refreshExamReads();
                      void refresh();
                    }}
                    aria-label={manualRefresh ? "正在刷新资料" : "刷新资料"}
                    aria-busy={manualRefresh}
                    title="刷新资料"
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                  </button>
                  {requiresLogin && (
                    <button
                      type="button"
                      className="studio-icon-btn"
                      disabled={loggingOut || manualRefresh}
                      onClick={() => void logout()}
                      aria-label={loggingOut ? "正在退出登录" : "退出登录"}
                      aria-busy={loggingOut}
                      title="退出登录"
                    >
                      <LogOut size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="studio-avatar-chip"
                    onClick={() => navigate({ view: "sync" })}
                    title={account?.username || "我的账号"}
                  >
                    <span className="studio-avatar-dot" aria-hidden="true">
                      {identityPending
                        ? "…"
                        : account?.username?.slice(0, 1).toUpperCase() || "P"}
                    </span>
                    <span className="studio-avatar-name">
                      {identityPending ? "账号" : account?.username || "个人"}
                    </span>
                  </button>
                </div>
              </div>
            </nav>
            <main
              id="workbench-main"
              data-section={view}
              onBlur={(event) => {
                if (event.target === event.currentTarget)
                  event.currentTarget.removeAttribute("tabindex");
              }}
              className={
                "workspace" +
                (view === "today"
                  ? " today-page"
                  : view === "courses"
                    ? " course-workspace"
                    : view === "practice"
                      ? " practice-workspace"
                      : view === "processing"
                        ? " processing-workspace"
                        : view === "monitor"
                          ? " monitor-workspace"
                          : view === "history"
                            ? " history-workspace"
                            : "")
              }
            >
              {/* The public notice stays mounted while a learner's account is
                  confirmed. Only the owner has a private maintenance editor. */}
              <SiteMaintenance
                key={
                  stage2?.principal.role === "platform_owner"
                    ? stage2ScopeKey
                    : "public"
                }
                courseScope={
                  stage2?.principal.kind === "account"
                    ? {
                        accountId: stage2.principal.accountId,
                        grantRevision: stage2.principal.grantRevision,
                      }
                    : undefined
                }
                courses={
                  privateCourses?.scope === stage2ScopeKey
                    ? privateCourses.courses
                    : undefined
                }
                canManage={stage2?.principal.role === "platform_owner"}
                canBypass={
                  stage2?.principal.role === "platform_owner" ||
                  stage2?.principal.role === "administrator"
                }
                csrfToken={accountSession?.csrfToken ?? ""}
                showControls={view === "admin"}
                onBlocked={setMaintenanceBlocked}
              />
              {data?.readWarnings
                ?.filter((warning) => warning.area !== "device-cache")
                .map((warning, i) => (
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
                  任务加载失败，当前显示的是上次保存的内容。
                  <Button variant="outline" onClick={() => void refreshTasks()}>
                    <ControlIcon icon={RefreshCw} />
                    重新加载
                  </Button>
                </div>
              )}
              {workspaceReadFailed && (
                <div role="alert" className="error-box">
                  课程与资料读取失败：{error || "请重试。"}
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void refresh()}
                  >
                    <ControlIcon icon={RefreshCw} />
                    重试读取课程与资料
                  </Button>
                </div>
              )}
              <Dialog
                open={exitScope === uploadScopeKey}
                onOpenChange={(open) => {
                  if (!open && !savingExit) setExitScope(null);
                }}
              >
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>退出账号前要保存吗？</DialogTitle>
                    <DialogDescription>
                      退出会丢失未保存的内容和仅保留在本页的草稿。
                      {!leaveSaves?.size && "请先返回编辑器保存或导出。"}
                    </DialogDescription>
                  </DialogHeader>
                  {exitError && <p role="alert">{exitError}</p>}
                  <DialogFooter>
                    <Button
                      variant="outline"
                      disabled={savingExit}
                      onClick={() => setExitScope(null)}
                    >
                      继续编辑
                    </Button>
                    <Button
                      variant="destructive"
                      disabled={savingExit}
                      onClick={() => void logout(true)}
                    >
                      放弃更改并退出
                    </Button>
                    {!!leaveSaves?.size && (
                      <Button
                        disabled={savingExit}
                        onClick={async () => {
                          setSavingExit(true);
                          try {
                            for (const save of Array.from(leaveSaves)) {
                              if (currentReviewScope.current !== uploadScopeKey)
                                return;
                              if (!leaveSaves.has(save) || !(await save()))
                                throw new Error();
                            }
                            await new Promise((resolve) =>
                              requestAnimationFrame(() =>
                                requestAnimationFrame(resolve),
                              ),
                            );
                            if (currentReviewScope.current !== uploadScopeKey)
                              return;
                            if (
                              protection.current ||
                              shortFormNavigation.blocked()
                            )
                              throw new Error();
                            await logout();
                          } catch {
                            setExitError(
                              "仍有内容未确认保存，请继续编辑并核对。",
                            );
                          } finally {
                            setSavingExit(false);
                          }
                        }}
                      >
                        {savingExit ? "正在保存…" : "保存并退出"}
                      </Button>
                    )}
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              {uploadNotice?.scope === uploadScopeKey &&
                view !== "processing" && (
                  <UploadProgressNotice
                    reference={uploadNotice.reference}
                    onOpen={(intake) => {
                      if (navigate({ view: "processing", intake }))
                        setUploadNotice(null);
                    }}
                    onClose={() => setUploadNotice(null)}
                  />
                )}
              {leaveNotice && (
                <p className="sync-warning" role="status">
                  {leaveNotice}
                  {shortFormNavigation.blocked() && (
                    <Button
                      variant="link"
                      onClick={() => {
                        if (protections.current.intake)
                          onUploadOpenChange(true);
                        requestAnimationFrame(() =>
                          document
                            .querySelector<HTMLElement>("[data-pending-reset]")
                            ?.focus(),
                        );
                      }}
                    >
                      返回核对
                    </Button>
                  )}
                </p>
              )}
              {initialLoading ? (
                view === "today" && progress.saved ? (
                  <section className="today-calendar today-surface">
                    <ProgressPreview saved={progress.saved} />
                  </section>
                ) : (
                  <ContentLoading
                    label="正在读取学习内容…"
                    rows={4}
                    onRetry={() => void refresh()}
                  />
                )
              ) : !data ? null : (
                <WorkbenchPageTransition
                  location={location}
                  cacheScope={uploadScopeKey}
                  cacheAccountId={accountSession?.account.id}
                  cacheSessionToken={accountSession?.csrfToken}
                  onUnderstandingMemoryProtection={
                    onUnderstandingMemoryProtection
                  }
                >
                  <WorkspaceHeader
                    today={view === "today"}
                    hidden={
                      (view === "tasks" && Boolean(location.troute)) ||
                      view === "exams" ||
                      view === "report" ||
                      (view === "courses" && Boolean(location.course)) ||
                      (view === "monitor" &&
                        (Boolean(location.course) || Boolean(location.mid))) ||
                      view === "admin"
                    }
                    context={
                      <div
                        className="eyebrow"
                        hidden={view === "monitor" || view === "courses"}
                      >
                        {headingContext}
                        {data.importedAt && (
                          <>
                            {headingContext && " · "}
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
                    }
                    title={
                      view === "today" ? (
                        <TodayGreetingTitle
                          identity={accountSession?.account ?? account ?? null}
                        />
                      ) : view === "practice" ? (
                        <h1>
                          {
                            resolvePracticeTheme({
                              mode: practiceMode,
                              pentry: location.pentry,
                              reviewStartBasis:
                                nativeLearningTarget?.scope === stage2ScopeKey
                                  ? nativeLearningTarget.reviewBasis
                                  : undefined,
                            }).title
                          }
                        </h1>
                      ) : (
                        <h1>
                          {view === "sync" && isAccountPreview
                            ? settingsLabel
                            : [...nav, ...secondaryPages, adminPage].find(
                                (n) => n.id === view,
                              )?.label}
                        </h1>
                      )
                    }
                    actions={
                      <>
                        {" "}
                        {view === "practice" && (
                          <Button
                            variant="link"
                            className="study-text-action"
                            onClick={() => openHistory()}
                          >
                            练习记录
                          </Button>
                        )}
                        {view === "today" && (
                          <div className="home-upload-actions">
                            <span
                              className="calendar-check-indicator"
                              role="status"
                              title={
                                calendarChecking
                                  ? "正在核对上次读取的日历与复习安排"
                                  : undefined
                              }
                              aria-label={
                                calendarChecking
                                  ? "正在核对上次读取的日历与复习安排"
                                  : undefined
                              }
                            >
                              {calendarChecking && (
                                <svg
                                  viewBox="0 0 32 32"
                                  aria-hidden="true"
                                  focusable="false"
                                >
                                  <rect
                                    className="calendar-check-shape"
                                    x="3"
                                    y="3"
                                    width="10"
                                    height="10"
                                    rx="2"
                                  />
                                  <circle
                                    className="calendar-check-shape"
                                    cx="23"
                                    cy="8"
                                    r="5"
                                  />
                                  <path
                                    className="calendar-check-shape"
                                    d="M8 18 14 28H2Z"
                                  />
                                  <rect
                                    className="calendar-check-shape"
                                    x="18"
                                    y="18"
                                    width="10"
                                    height="10"
                                    rx="1"
                                    transform="rotate(45 23 23)"
                                  />
                                </svg>
                              )}
                            </span>
                            <Button
                              className="home-upload-button"
                              aria-haspopup="dialog"
                              aria-label="上传资料"
                              title="上传资料"
                              disabled={
                                !canUseIntake(
                                  stage2?.principal ?? null,
                                  "own:uploads:write",
                                ) || !accountSession?.csrfToken
                              }
                              onClick={() => onUploadOpenChange(true)}
                            >
                              <Upload aria-hidden="true" /> 上传
                            </Button>
                          </div>
                        )}
                      </>
                    }
                  />
                  {view === "today" && <TodayHaiku />}
                  <FocusClock
                    key={accountSession?.account.id}
                    accountId={accountSession?.account.id}
                    active={view === "study"}
                    onOpen={() => navigate({ view: "study" })}
                  />
                  {view === "study" && (
                    <section
                      className="study-room studio-flow-room"
                      aria-label="自习书签"
                    >
                      <StudyPanel
                        title="自习书签"
                        actions={
                          <Button
                            variant="link"
                            className="study-text-action"
                            onClick={() => openHistory()}
                          >
                            回看练习记录
                          </Button>
                        }
                      >
                        {stage2 && accountSession?.csrfToken && learningOpen ? (
                          <ContinueLearning
                            principal={stage2.principal}
                            csrfToken={accountSession.csrfToken}
                            onResume={openNativePractice}
                            onReport={openGradingReport}
                            onHistory={() => openHistory()}
                            onCourses={() => navigateRoot("courses")}
                          />
                        ) : (
                          <Button onClick={() => navigateRoot("courses")}>
                            查看课程资料
                          </Button>
                        )}
                      </StudyPanel>
                      <StudyPanel
                        title="安排下一步"
                        className="studio-flow-room-actions"
                      >
                        <div>
                          {prepareReview && (
                            <button type="button" onClick={prepareReview}>
                              安排明日复习 <PenLine size={17} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => navigateRoot("courses")}
                          >
                            课程与资料 <BookOpen size={17} />
                          </button>
                          <button
                            type="button"
                            disabled={isAccountPreview && !learningOpen}
                            onClick={() => navigateRoot("practice", "recall")}
                          >
                            选择练习资料 <Lightbulb size={17} />
                          </button>
                          <button
                            type="button"
                            onClick={() => navigateRoot("tasks")}
                          >
                            查看任务中心 <Layers size={17} />
                          </button>
                        </div>
                      </StudyPanel>
                    </section>
                  )}
                  {stage2?.principal.kind === "account" &&
                    accountSession?.csrfToken &&
                    learningOpen &&
                    !["admin", "monitor", "sync", "exams", "history"].includes(
                      view,
                    ) && (
                      <FirstUseGuide
                        key={"first-practice-guide:" + uploadScopeKey}
                        accountId={stage2.principal.accountId}
                        grantRevision={stage2.principal.grantRevision}
                        csrfToken={accountSession.csrfToken}
                        location={location}
                        onActiveChange={onFirstPracticeActiveChange}
                        onRecognitionSuggestion={onRecognitionSuggestion}
                        onCourses={(course) =>
                          navigate({
                            view: "courses",
                            course: course ?? "",
                            ctab: "materials",
                            mid: "",
                          })
                        }
                        onClearProcessing={() =>
                          navigate(
                            { view: "processing", intake: "" },
                            true,
                            false,
                          )
                        }
                        onProcessing={(intake) =>
                          navigate({ view: "processing", intake: intake ?? "" })
                        }
                        onPractice={(mid, sid) =>
                          openNativePractice(sid, "recall", mid)
                        }
                        onReport={(sid) => openGradingReport(sid)}
                      />
                    )}
                  {stage2 && accountSession?.csrfToken && learningOpen && (
                    <>
                      <PageWarmup
                        accountId={stage2.owner}
                        library={
                          !retainWorkspace &&
                          canUseIntake(stage2.principal, "own:uploads:write")
                        }
                      />
                      <WarmCourseMonitor
                        principal={stage2.principal}
                        csrfToken={accountSession.csrfToken}
                      />
                    </>
                  )}
                  {stage2 && accountSession?.csrfToken && (
                    <HistoryWarmup
                      principal={stage2.principal}
                      csrfToken={accountSession.csrfToken}
                      enabled={
                        view !== "today" &&
                        view !== "history" &&
                        view !== "practice" &&
                        view !== "exams" &&
                        view !== "monitor"
                      }
                    />
                  )}
                  {view === "exams" &&
                    (stage2 && accountSession?.csrfToken && learningOpen ? (
                      <Exams
                        onPlanRetained={retainPlan}
                        key={stage2ScopeKey}
                        owner={stage2.owner}
                        grantRevision={stage2.principal.grantRevision!}
                        csrf={accountSession.csrfToken}
                        provider={String(
                          accountSession.modelProvider ?? "站内 AI",
                        )}
                        initialCourse={location.course}
                        onCourseChange={(course) =>
                          navigate({ view: "exams", course }, true, false)
                        }
                        onCourses={(course) =>
                          navigate({
                            view: "courses",
                            course,
                            ctab: "materials",
                          })
                        }
                      />
                    ) : (
                      <p role="status">请登录后查看考前讲义与模拟卷。</p>
                    ))}
                  {view === "monitor" &&
                    stage2 &&
                    accountSession?.csrfToken && (
                      <CourseMonitor
                        key={uploadScopeKey}
                        principal={stage2.principal}
                        csrfToken={accountSession.csrfToken}
                        courseId={location.course}
                        materialVersionId={location.mid}
                        onCourseChange={(course) =>
                          navigate({ view: "monitor", course, mid: "" })
                        }
                        onSelectMaterial={(mid, course) =>
                          navigate({ view: "monitor", course, mid })
                        }
                        onMaterial={openNativeMaterial}
                        onMaterials={(course) =>
                          navigate({
                            view: "courses",
                            course,
                            ctab: "materials",
                            mid: "",
                          })
                        }
                        onPractice={(materialVersionId, entry = "recall") =>
                          openNativePractice(
                            undefined,
                            "recall",
                            materialVersionId,
                            entry === "review",
                            undefined,
                            entry,
                          )
                        }
                        onDrill={(materialVersionId) =>
                          openNativePractice(
                            undefined,
                            "drill",
                            materialVersionId,
                          )
                        }
                        onReport={(sessionId, answerId) =>
                          openGradingReport(sessionId, undefined, answerId)
                        }
                        onHistory={() => openHistory()}
                        onOpenReview={(sessionId) =>
                          openNativePractice(
                            sessionId,
                            "recall",
                            undefined,
                            true,
                            undefined,
                            "review",
                          )
                        }
                      />
                    )}
                  {todaySnapshot.visited && isAccountPreview && (
                    <AccountToday
                      hidden={view !== "today"}
                      principal={stage2?.principal}
                      csrfToken={accountSession?.csrfToken}
                      onChanged={() => void refreshTasks()}
                      data={data}
                      calendar={
                        stage2?.principal.kind === "account" &&
                        accountSession?.csrfToken &&
                        learningOpen ? (
                          <LearningCalendar
                            progress={progress}
                            tasksConfirmed={
                              progressRows === data.tasks &&
                              !taskReadError &&
                              !workspaceReadFailed &&
                              !data.readWarnings?.some(
                                (item) => item.area === "device-cache",
                              )
                            }
                            onCreateTask={
                              beginTask ? (date) => beginTask(date) : undefined
                            }
                            onCheckingChange={setCalendarChecking}
                            active={view === "today"}
                            taskActions={(task) => (
                              <TaskCompletion
                                checkbox
                                task={task}
                                principal={stage2.principal}
                                csrfToken={accountSession.csrfToken}
                                onSaved={() => void refreshTasks()}
                              />
                            )}
                            key={
                              uploadScopeKey +
                              todayTarget.crdate +
                              todayTarget.crsid +
                              todayTarget.craid
                            }
                            today={data.today}
                            tasks={data.tasks}
                            accountId={stage2.principal.accountId}
                            csrfToken={accountSession.csrfToken}
                            initialView={
                              calendarView?.scope === uploadScopeKey &&
                              calendarView.target ===
                                [
                                  todayTarget.crdate,
                                  todayTarget.crsid,
                                  todayTarget.craid,
                                ].join(":")
                                ? calendarView.view
                                : todayTarget.crdate &&
                                    todayTarget.crsid &&
                                    todayTarget.craid
                                  ? {
                                      selected: todayTarget.crdate,
                                      module: "review",
                                    }
                                  : undefined
                            }
                            reviewTarget={
                              todayTarget.crdate &&
                              todayTarget.crsid &&
                              todayTarget.craid
                                ? {
                                    date: todayTarget.crdate,
                                    sessionId: todayTarget.crsid,
                                    answerId: todayTarget.craid,
                                  }
                                : undefined
                            }
                            onViewChange={(value) =>
                              setCalendarView({
                                scope: uploadScopeKey,
                                target: [
                                  todayTarget.crdate,
                                  todayTarget.crsid,
                                  todayTarget.craid,
                                ].join(":"),
                                view: value,
                              })
                            }
                            onPractice={() =>
                              openNativePractice(undefined, "recall")
                            }
                            onTasks={() => navigate({ view: "tasks" })}
                            onTask={(task) => openTask(task, true)}
                            onTasksChanged={() => void refreshTasks()}
                            onOpen={(sessionId) =>
                              openNativePractice(
                                sessionId,
                                "recall",
                                undefined,
                                true,
                                undefined,
                                "review",
                              )
                            }
                            onReviewStart={(sessionId, answerId) =>
                              openNativeReview({ sessionId, answerId })
                            }
                          />
                        ) : undefined
                      }
                      continuation={
                        stage2 && accountSession?.csrfToken && learningOpen ? (
                          <ContinueLearning
                            key={uploadScopeKey}
                            principal={stage2.principal}
                            csrfToken={accountSession.csrfToken}
                            onResume={openNativePractice}
                            onReport={openGradingReport}
                            onHistory={() => openHistory()}
                            onCourses={() => navigate({ view: "courses" })}
                          />
                        ) : undefined
                      }
                      onTask={openTask}
                      onTasks={() => navigate({ view: "tasks" })}
                      onCourse={(course) =>
                        navigate({
                          view: "courses",
                          course,
                          ctab: "materials",
                          mid: "",
                        })
                      }
                      onCourses={() => navigate({ view: "courses" })}
                    />
                  )}{" "}
                  {view === "tasks" && location.troute && (
                    <TaskDetailView
                      principal={stage2?.principal}
                      csrfToken={accountSession?.csrfToken}
                      onChanged={() => void refreshTasks()}
                      data={data}
                      readyForFocus={
                        !sessionValidationPending && !sessionUnconfirmed
                      }
                      taskId={location.troute}
                      onBack={backToTaskSource}
                      onOpenReview={(sessionId) =>
                        openNativePractice(
                          sessionId,
                          "recall",
                          undefined,
                          true,
                          undefined,
                          "review",
                        )
                      }
                      onReviewCalendar={() => navigate({ view: "today" })}
                    />
                  )}{" "}
                  {view === "tasks" &&
                    location.troute &&
                    stage2?.principal.kind === "account" &&
                    accountSession?.csrfToken &&
                    data.tasks.some(
                      (t) =>
                        taskRouteId(t) === location.troute &&
                        !t.reviewLink &&
                        !t.completed &&
                        !t.archived &&
                        t.title.startsWith("复测 ·"),
                    ) && (
                      <ReviewTaskStart
                        key={uploadScopeKey + location.troute}
                        answerId={location.troute.replace(/^site_/, "")}
                        accountId={stage2.principal.accountId}
                        csrfToken={accountSession.csrfToken}
                        onHistory={() =>
                          navigate({ view: "history", hroute: "" })
                        }
                        onOpen={(sessionId) =>
                          openNativePractice(
                            sessionId,
                            "recall",
                            undefined,
                            true,
                          )
                        }
                      />
                    )}
                  {view === "tasks" && !location.troute && (
                    <AccountTasksView
                      catalogPending={waitingForCatalog}
                      taskCatalog={
                        privateCourses?.scope === stage2ScopeKey
                          ? privateCourses.courses
                          : []
                      }
                      initialTask={
                        taskIntent?.scope === uploadScopeKey
                          ? taskIntent
                          : undefined
                      }
                      onTaskConsumed={() => setTaskIntent(null)}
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
                    >
                      {waitingForCatalog ||
                      (taskShellOnly &&
                        (location.file ||
                          (location.course &&
                            !privateCourses?.courses.some(
                              (c) => c.courseId === location.course,
                            )))) ? (
                        workspaceReadFailed ? null : (
                          <ContentLoading
                            label="正在读取课程与资料…"
                            layout="cards"
                            rows={4}
                          />
                        )
                      ) : (
                        <CoursesView
                          onCreateTask={
                            beginTask
                              ? (course) => beginTask(data.today, course)
                              : undefined
                          }
                          key={sidebarRootRevision}
                          onMaterialSlot={setCourseMaterialSlot}
                          onProcessing={() => navigate({ view: "processing" })}
                          onExams={
                            learningOpen
                              ? () =>
                                  navigate({
                                    view: "exams",
                                    course: location.course,
                                  })
                              : undefined
                          }
                          onMonitor={() => navigate({ view: "monitor" })}
                          data={data}
                          principal={stage2?.principal ?? null}
                          csrfToken={accountSession?.csrfToken}
                          privateCourses={
                            privateCourses?.scope === stage2ScopeKey
                              ? privateCourses.courses
                              : []
                          }
                          onCourseCreated={courseCreated}
                          onCoursePreferenceSaved={() => {
                            const accountId =
                              stage2?.principal.kind === "account"
                                ? stage2.principal.accountId
                                : "";
                            if (accountId)
                              invalidatePrivateReads(accountId, ["courses:"]);
                            courseCreated();
                            void refresh(false);
                          }}
                          onChanged={() => void refreshTasks()}
                          onHistory={openHistory}
                          location={location}
                          navigate={navigate}
                          onProtectionChange={onCourseProtection}
                          onConfirmLeave={confirmCourseLeave}
                        />
                      )}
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
                  {stage2 && accountSession?.csrfToken && retainWorkspace && (
                    <CourseWorkspaceSurface
                      target={view === "courses" ? courseMaterialSlot : null}
                      hidden={
                        !["today", "courses", "practice"].includes(view) ||
                        (view === "courses" &&
                          ((!location.course && !location.mid) ||
                            location.ctab !== "materials"))
                      }
                    >
                      <Stage2Workspace
                        reviewTasks={data.tasks}
                        onFollowupBack={backFromFollowup}
                        followupBackLabel={sourceBackLabel(
                          "workbenchFollowupSource",
                          location.pbsid ||
                            (typeof window !== "undefined" &&
                              window.history.state
                                ?.workbenchFollowupParentSession)
                            ? "返回批改报告"
                            : "返回回忆练习",
                        )}
                        key={stage2ScopeKey}
                        sidebarRootRevision={sidebarRootRevision}
                        presentation={
                          view === "today"
                            ? "home"
                            : view === "practice" || view === "report"
                              ? "practice"
                              : view === "courses"
                                ? "courses"
                                : "processing"
                        }
                        uploadOpen={uploadOpen}
                        tutorialMode={Boolean(
                          uploadOpen && uploadRequest?.suggestRecognition,
                        )}
                        uploadKind={uploadKind}
                        onUploadKindChange={
                          view === "today"
                            ? (kind) => {
                                if (
                                  kind !== uploadKind &&
                                  protections.current.intake &&
                                  !confirmLeave(
                                    "intake",
                                    "当前上传还有未保存内容，切换上传类别会替换这份草稿。继续吗？",
                                    true,
                                  )
                                )
                                  return false;
                                setUploadKind(kind);
                              }
                            : undefined
                        }
                        onUploadStarted={(reference) => {
                          onUploadOpenChange(false);
                          setUploadNotice({ scope: uploadScopeKey, reference });
                        }}
                        onUploadOpenChange={onUploadOpenChange}
                        uploadDialogId={uploadDialogId}
                        onQueued={(intakeId) => {
                          onUploadOpenChange(false);
                          navigate({ view: "processing", intake: intakeId });
                        }}
                        principal={stage2.principal}
                        csrfToken={accountSession.csrfToken}
                        modelCheck={stage2.modelCheck}
                        mode={stage2.mode}
                        learningEnabled={retainLearningWorkspace}
                        materialLifecycleEnabled={view === "courses"}
                        materialChange={
                          materialChange?.scope === stage2ScopeKey
                            ? materialChange
                            : undefined
                        }
                        learningMode={stage2.mode}
                        practiceMode={practiceMode}
                        pentry={location.pentry}
                        onPracticeHistory={(mode) => openHistory("", "", mode)}
                        practiceRequestId={
                          nativeLearningTarget?.scope === stage2ScopeKey
                            ? nativeLearningTarget.sequence
                            : undefined
                        }
                        practiceSessionId={
                          view === "processing"
                            ? undefined
                            : location.psid || undefined
                        }
                        onNextReview={openNativeReview}
                        reviewStartBasis={
                          nativeLearningTarget?.scope === stage2ScopeKey
                            ? nativeLearningTarget.reviewBasis
                            : undefined
                        }
                        startUnderstanding={Boolean(
                          nativeLearningTarget?.scope === stage2ScopeKey &&
                          nativeLearningTarget?.understandingIntent &&
                          nativeLearningTarget.understandingIntent ===
                            location.mid,
                        )}
                        startFromReport={Boolean(
                          nativeLearningTarget?.scope === stage2ScopeKey &&
                          nativeLearningTarget?.followupIntent &&
                          nativeLearningTarget.followupIntent.sessionId ===
                            location.pbsid &&
                          nativeLearningTarget.followupIntent.answerId ===
                            location.pbaid,
                        )}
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
                        active={view === "practice" || view === "courses"}
                        onPracticeSessionOpen={(sessionId, mode = "recall") => {
                          if (
                            visibleLocation.current.view !== "practice" ||
                            visibleLocation.current.mode !== mode ||
                            visibleLocation.current.mid !== location.mid ||
                            visibleLocation.current.psid !== location.psid
                          )
                            return;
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
                          const moved = navigate({
                            psid: "",
                            mid: "",
                            pbsid: "",
                            pbaid: "",
                            pbinvalid: false,
                          });
                          if (moved) setNativeLearningTarget(null);
                          return moved;
                        }}
                        practiceMaterialVersionId={
                          view === "processing"
                            ? undefined
                            : location.mid || undefined
                        }
                        practiceCourseId={location.pcourse}
                        onPracticeCourseChange={(courseId) => {
                          if (protections.current.practice) return false;
                          const moved = navigate({
                            view: "practice",
                            mode: practiceMode,
                            pcourse: courseId,
                            mid: "",
                            psid: "",
                            pbsid: "",
                            pbaid: "",
                            pbinvalid: false,
                          });
                          if (moved) setNativeLearningTarget(null);
                          return moved;
                        }}
                        onPractice={openNativePractice}
                        onMaterial={openNativeMaterial}
                        onMaterialClose={(materialVersionId) => {
                          const current =
                            window.history.state?.workbenchLocation;
                          if (
                            current?.view === "courses" &&
                            current.mid === materialVersionId
                          )
                            // The card has already accepted its own close guard.
                            navigate({ mid: "" }, true, false);
                        }}
                        onCourseMaterials={(course) =>
                          navigate({
                            view: "courses",
                            course: course ?? "",
                            ctab: "materials",
                            mid: "",
                          })
                        }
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
                        onReviewTaskChanged={onReviewTasksChanged}
                        onProtectionChange={onIntakeProtection}
                        onPracticeProtectionChange={onPracticeProtection}
                      />
                    </CourseWorkspaceSurface>
                  )}
                  {view === "report" && stage2 && accountSession?.csrfToken && (
                    <GradingReportPage
                      tasks={data.tasks}
                      onNextReview={openNativeReview}
                      onLater={() => navigate({ view: "today" })}
                      onToday={(target) =>
                        navigate({
                          view: "today",
                          crdate: target.date,
                          crsid: target.sessionId,
                          craid: target.answerId,
                        })
                      }
                      onScheduled={() => void refreshTasks()}
                      onTasks={() => navigate({ view: "tasks" })}
                      onTask={(task) => {
                        if (beginTask && task.reviewLink)
                          beginTask("", "", false, taskRouteId(task));
                        else openTask(task);
                      }}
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
                      onReturnReviewSource={(() => {
                        if (typeof window === "undefined") return undefined;
                        const source =
                          window.history.state?.workbenchReviewSource;
                        return source?.sessionId === location.rroute &&
                          ["today", "tasks", "monitor"].includes(
                            source.location?.view,
                          ) &&
                          Number.isSafeInteger(source.index) &&
                          source.index >= 0 &&
                          source.index < window.history.state?.workbenchIndex
                          ? {
                              label: (
                                {
                                  today: "返回今天",
                                  tasks: "返回原任务",
                                  monitor: "返回掌握情况",
                                } as Record<string, string>
                              )[source.location.view],
                              onReturn: backToReviewSource,
                            }
                          : undefined;
                      })()}
                      backLabel={sourceBackLabel(
                        "workbenchReportSource",
                        "返回练习记录",
                      )}
                      onDeleted={backToHistory}
                      onResume={(mode) =>
                        openNativePractice(location.rroute, mode)
                      }
                      onPractice={(mid) =>
                        openNativePractice(undefined, "recall", mid)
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
                        <ChoiceBar
                          className="workbench-record-modes"
                          label="学习记录类型"
                          value={
                            location.hmode === "understanding" ||
                            location.hmode === "drill"
                              ? location.hmode
                              : "practice"
                          }
                          options={[
                            {
                              value: "practice",
                              label: "全部练习",
                              icon: History,
                            },
                            {
                              value: "drill",
                              label: "错题追问记录",
                              icon: History,
                            },
                            {
                              value: "understanding",
                              label: "理解记录",
                              icon: Brain,
                            },
                          ]}
                          onChange={(mode) =>
                            mode === "understanding"
                              ? openUnderstandingRecord()
                              : openHistory(
                                  "",
                                  "",
                                  mode === "drill" ? "drill" : "",
                                )
                          }
                        />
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
                        ) : historicalReadRequested ? null : (
                          <PrivateLearningPanel
                            tasks={data.tasks}
                            onReviewTaskChanged={onReviewTasksChanged}
                            onMaterial={openNativeMaterial}
                            principal={stage2.principal}
                            csrfToken={accountSession.csrfToken}
                            mode={stage2.mode}
                            presentation="history"
                            drillHistory={location.hmode === "drill"}
                            onStartPractice={() =>
                              openNativePractice(undefined, "recall")
                            }
                            onPrepareReview={prepareReview}
                            onUnderstandingRecord={openUnderstandingRecord}
                            onContinue={openNativePractice}
                            onViewReport={openGradingReport}
                            onFollowup={openNativeFollowup}
                            onProtectionChange={onHistoryProtection}
                          />
                        )}
                      </div>
                    )}
                  {view === "history" && !isAccountPreview && (
                    <HistoryView
                      data={data}
                      location={location}
                      navigate={navigate}
                      onPractice={() => navigate({ view: "practice" })}
                      onCourseBack={backToHistory}
                    />
                  )}
                  {view === "practice" && !isAccountPreview && (
                    <section className="retired-feature-note" role="status">
                      <h2>登录个人账号开启回忆练习</h2>
                      <p>
                        请登录你的 SaliStudy
                        账号，从「课程与资料」中选择课件发起主动回忆与批改。
                      </p>
                      <a href="/auth/login?returnTo=%2Fpractice%2Frecall">
                        登录并进入回忆练习
                      </a>
                      <Button
                        variant="outline"
                        onClick={() =>
                          navigate({
                            view: "history",
                            hmode: "",
                            hsid: "",
                            hquestion: "",
                            hstatus: "",
                            hcourse: "",
                            hq: "",
                          })
                        }
                      >
                        <ControlIcon icon={History} />
                        查看练习记录
                      </Button>
                    </section>
                  )}
                  {isAccountPreview &&
                    accountFeatures[view] &&
                    !learningOpen &&
                    !(
                      view === "practice" &&
                      practiceMode === "drill" &&
                      followupEntryLocked
                    ) && (
                      <AccountFeatureUnavailable
                        feature={accountFeatures[view]}
                        onCourses={() => navigate({ view: "courses" })}
                      />
                    )}{" "}
                  {view === "sync" &&
                    accountSession &&
                    accountReady &&
                    (accountSession.verifiedEmail ||
                      canBindEmail ||
                      canManagePasswords ||
                      canInvite) && (
                      <section
                        className="settings-card"
                        aria-label="账号与安全"
                      >
                        <h2>账号与安全</h2>
                        {accountSession.verifiedEmail && (
                          <p>已验证邮箱：{accountSession.verifiedEmail}</p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          {canBindEmail && (
                            <AccountActionDialog
                              session={accountSession}
                              action="binding"
                            >
                              <Button variant="outline" type="button">
                                <ControlIcon icon={Mail} />
                                {accountSession.verifiedEmail
                                  ? "更改邮箱"
                                  : "验证邮箱"}
                              </Button>
                            </AccountActionDialog>
                          )}
                          {canManagePasswords && (
                            <AccountActionDialog
                              session={accountSession}
                              action="reset"
                            >
                              <Button variant="outline" type="button">
                                <ControlIcon icon={KeyRound} />
                                密码重置
                              </Button>
                            </AccountActionDialog>
                          )}
                          {canInvite && (
                            <AccountActionDialog
                              session={accountSession}
                              action="invite"
                            >
                              <Button variant="outline" type="button">
                                <ControlIcon icon={Mail} />
                                指定邮箱邀请
                              </Button>
                            </AccountActionDialog>
                          )}
                        </div>
                      </section>
                    )}
                  {view === "sync" && (
                    <AccountStatusView
                      key={stage2ScopeKey}
                      access={stage2}
                      csrfToken={accountSession?.csrfToken ?? null}
                      onPractice={() => navigate({ view: "practice" })}
                      onHistory={() => openHistory()}
                    />
                  )}
                  {view === "admin" && (
                    <div className="settings-stack">
                      <div className="page-heading">
                        <div>
                          <div className="eyebrow">管理员</div>
                          <h1>网站管理</h1>
                        </div>
                      </div>
                      {!canOpenAdmin && (
                        <section className="settings-card" role="status">
                          <p>这个页面只对网站管理员开放。</p>
                        </section>
                      )}
                      <div id="admin-maintenance-host" />
                      {canOpenAdmin && stage2 && accountSession?.csrfToken && (
                        <AccountManagement
                          principal={stage2.principal}
                          csrfToken={accountSession.csrfToken}
                        />
                      )}
                    </div>
                  )}
                </WorkbenchPageTransition>
              )}
            </main>
          </div>
        </SidebarProvider>
      </WorkbenchUploads>
    </SessionModelProvider.Provider>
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
        <ControlIcon icon={BookOpen} />
        查看我的课程
      </Button>
    </section>
  );
}
