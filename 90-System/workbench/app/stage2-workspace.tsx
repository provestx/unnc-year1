"use client";
import { ChoiceBar } from "../components/studio/workspace";
import {
  PracticeMaterialOptions,
  MaterialDirectoryLabel,
} from "./materials/PracticeMaterialOptions";
import { FileTypeEmblem } from "@/components/ui/studio";
import { matchesWords, searchWords } from "../lib/catalog-search";
import { DisclosureSummary } from "../components/disclosure-summary";
import {
  useFirstPracticeEvidence,
  useGuideLibraryControls,
} from "./account/first-practice-state";
import { MaterialNameEditor } from "./materials/MaterialNameEditor";
import { CourseUploadSync } from "./materials/CourseUploadSync";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFollowupAvailability } from "../hooks/use-followup-availability";
import { useTakeIdleRead, useRetainedState } from "../hooks/use-retained-state";
import { useMaterialWithdrawals } from "../hooks/use-material-withdrawals";
import { readSharedCourseCatalog } from "../lib/materials/course-catalog-read";
import {
  registerResultQuery,
  discardResultQuery,
  deviceReadEpoch,
  refreshResultQuery,
} from "../lib/device-result-cache";
import { LeavePromptCoordinator } from "../lib/leave-prompt.mjs";
import { practiceOwnerIdentity } from "../lib/practice-owner.mjs";
import { z } from "zod";
import { Button } from "../components/ui/button";
import { InlinePending } from "../components/inline-pending";
import { ControlIcon } from "../components/control-icon";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  FilterX,
  FolderOpen,
  History,
  MessageCircleQuestion,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { PracticeUploadCard } from "../components/practice-upload-card";
import { canUseIntake } from "../lib/intake/client";
import { canUsePrivateLearning } from "../lib/learning/client";
import { IntakePanel } from "./intake/IntakePanel";
import { MaterialBatchList } from "./materials/MaterialBatchList";
import { canUseMaterialLifecycle } from "../lib/materials/lifecycle-client";
import { MaterialActionsCard } from "./materials/MaterialActionsCard";
import { MaterialUnderstanding } from "./materials/MaterialUnderstanding";
import { MaterialPreview } from "./materials/material-preview";
import { ConnectedAdminBodyView } from "./admin/connected-body-view";
import { AdminTargetView } from "./admin/target-view";
import { MaterialLifecyclePanel } from "./materials/MaterialLifecyclePanel";
import type { FollowupBasis } from "../lib/learning/followup-context";
import type { MaterialLifecycleView } from "../lib/materials/lifecycle";
import { RecallPreparationState } from "./learning/RecallPreparationState";
import { PrivateLearningPanel } from "./learning/PrivateLearningPanel";
import { NativeFollowupPanel } from "./learning/NativeFollowupPanel";
import { QuestionRegeneration } from "./materials/QuestionRegeneration";
import { createInitialQuestionReader } from "../lib/materials/initial-question-read";
import {
  personalOriginalSchema,
  ownedMaterialSchema,
  resolveMaterialCourseId,
  materialsForCourse,
  type PersonalOriginal,
  type OwnedMaterial,
} from "../lib/materials/display";
import {
  resolvePracticeWorkspaceSource,
  preferredPracticeMaterial,
  practiceLaunchState,
  rankPracticeMaterials,
} from "../lib/materials/practice-source";
import {
  uuid,
  isLegacyOwnerPrincipal,
  type CourseIdentity,
  type TrustedPrincipal,
  type ConfirmationReceipt,
} from "../lib/stage2-contracts";
import type { Data, RecallMode } from "../lib/workbench-types";
import "./stage2-workspace.css";
import "./material-directory.css";
import "./sidebar-root-navigation.css";
import "./practice-search.css";

function drawMaterial(items: readonly OwnedMaterial[]) {
  return items[Math.floor(Math.random() * items.length)];
}

const course = z
  .object({
    courseId: uuid,
    academicYear: z.string(),
    term: z.enum(["semester_1", "semester_2", "summer", "other"]),
    name: z.string(),
    code: z.string(),
    aliases: z.array(
      z
        .object({ source: z.enum(["legacy", "display"]), value: z.string() })
        .strict(),
    ),
  })
  .strict();
export type MaterialChange = {
  sequence: number;
  materialVersionId: string;
  action: "withdraw" | "restore";
};
type WorkspaceProps = {
  // Standalone business previews keep their existing inline presentation.
  presentation?: "courses" | "practice" | "processing" | "home" | "inline";
  onUploadKindChange?: (kind: "material" | "schedule") => void;
  uploadKind?: "schedule" | "material";
  tutorialMode?: boolean;
  uploadOpen?: boolean;
  onUploadOpenChange?: (open: boolean) => void;
  uploadDialogId?: string;
  onUploadStarted?: (reference: string) => void;
  onQueued?: (intakeId: string) => void;
  onMaterial?: (materialVersionId: string, courseId?: string) => void;
  onMaterialClose?: (materialVersionId: string) => void;
  onCourseMaterials?: (courseId?: string) => void;
  onMastery?: (materialVersionId: string, courseId?: string) => void;
  onUnderstandingRecord?: (sessionId?: string) => void;
  materialChange?: MaterialChange;
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic" | "approved_live";
  modelCheck?: "pending" | "unavailable";
  learningEnabled?: boolean;
  materialLifecycleEnabled?: boolean;
  learningMode?: "disabled" | "synthetic" | "approved_live";
  practiceMode?: RecallMode;
  pentry?: string;
  reviewTasks?: Data["tasks"];
  onPracticeHistory?: (mode?: "drill") => void;
  practiceSessionId?: string;
  practiceRequestId?: number;
  reviewStartBasis?: FollowupBasis;
  onNextReview?: (basis: FollowupBasis) => void;
  practiceMaterialVersionId?: string;
  practiceCourseId?: string;
  onPracticeCourseChange?: (courseId: string) => boolean;
  sidebarRootRevision?: number;
  onPracticeSessionOpen?: (sessionId: string, mode?: RecallMode) => void;
  followupBasis?: FollowupBasis;
  startFromReport?: boolean;
  startUnderstanding?: boolean;
  invalidFollowupTarget?: boolean;
  onFollowup?: (basis: FollowupBasis) => void;
  onFollowupBack?: () => void;
  followupBackLabel?: string;
  onPracticeSessionClose?: () => boolean | void;
  onViewReport?: (
    sessionId: string,
    operationId?: string,
    answerId?: string,
  ) => void;
  reportOpen?: boolean;
  active?: boolean;
  onPractice?: (
    sessionId?: string,
    mode?: RecallMode,
    materialVersionId?: string,
    reviewStart?: boolean,
    courseId?: string,
    entry?: "understanding",
  ) => void;
  onChanged: () => void;
  onReviewTaskChanged?: () => void;
  currentCourseId?: string;
  courseRevision?: number;
  onCoursesChanged?: (courses: readonly CourseIdentity[] | null) => void;
  onCourseCreated?: () => void;
  onProtectionChange: (
    value: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
  onPracticeProtectionChange?: (
    value: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
};
export async function loadMaterialLibrary(signal: AbortSignal) {
  const response = await fetch("/api/local/v2/materials/mine", {
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "X-Workbench-Material-Course": "1",
      "X-Workbench-Material-Details": "1",
    },
  });
  if (!response.ok) throw Error();
  return z
    .object({
      contractVersion: z.literal("unnc-stage2-v1"),
      materials: ownedMaterialSchema.array().max(1000),
    })
    .strict()
    .parse(await response.json()).materials;
}

export function Stage2Workspace(props: WorkspaceProps) {
  const actor = props.principal;
  if (isLegacyOwnerPrincipal(actor))
    return (
      <section className="stage2-workspace" aria-label="平台主人管理">
        <h2>网站管理</h2>
        <AdminTargetView principal={actor} csrfToken={props.csrfToken} />
        <ConnectedAdminBodyView
          enabled={actor.capabilities.includes("business:body:read")}
          accessKey={`legacy:admin:${actor.grantRevision}:${props.csrfToken}`}
          csrfToken={props.csrfToken}
        />
      </section>
    );
  // Model availability can resolve after a file is selected. Only identity
  // or session changes should replace the editor.
  return (
    <WorkspaceSession
      key={`${actor.kind}:${actor.accountId}:${actor.grantRevision}:${props.csrfToken}`}
      {...props}
    />
  );
}
function WorkspaceSession({
  presentation = "inline",
  onUploadKindChange,
  uploadKind = "material",
  tutorialMode = false,
  uploadOpen,
  onUploadOpenChange,
  uploadDialogId,
  onUploadStarted,
  onQueued,
  onMaterial,
  onMaterialClose,
  onCourseMaterials,
  onMastery,
  onUnderstandingRecord,
  materialChange,
  principal,
  csrfToken,
  mode,
  modelCheck,
  onChanged,
  onReviewTaskChanged,
  onProtectionChange,
  learningEnabled = false,
  learningMode = "disabled",
  practiceMode = "recall",
  pentry = "",
  onPracticeHistory,
  reviewTasks,
  practiceSessionId,
  practiceRequestId = 0,
  reviewStartBasis,
  onNextReview,
  practiceMaterialVersionId,
  practiceCourseId,
  onPracticeCourseChange,
  sidebarRootRevision = 0,
  onPracticeSessionOpen,
  followupBasis,
  startFromReport,
  startUnderstanding,
  invalidFollowupTarget,
  onFollowup,
  onFollowupBack,
  followupBackLabel,
  onPracticeSessionClose,
  onViewReport,
  reportOpen = false,
  active = true,
  onPractice,
  materialLifecycleEnabled = false,
  currentCourseId,
  courseRevision = 0,
  onCoursesChanged,
  onCourseCreated,
  onPracticeProtectionChange,
}: WorkspaceProps) {
  type PracticeTarget = {
    ownerIdentity?: string;
    sourceConfirmed?: boolean;
    sessionId?: string;
    materialId?: string;
    requestId: number;
    basis?: FollowupBasis;
    invalid?: boolean;
  };
  const [retainedPractice, setRetainedPractice] = useState<{
    recall?: PracticeTarget;
    drill?: PracticeTarget;
  }>({});
  const hasPracticeTarget = Boolean(
    practiceSessionId ||
    practiceMaterialVersionId ||
    followupBasis ||
    reviewStartBasis ||
    invalidFollowupTarget,
  );
  const practiceRoot =
    presentation === "practice" && !hasPracticeTarget && !reportOpen;
  // The drill page still mounts the followup panel when this account cannot
  // use private learning. The panel renders its lock and does not open a
  // session. Permitted accounts keep the existing learningEnabled path.
  const followupEntryLocked =
    principal.kind === "account" &&
    Boolean(csrfToken) &&
    !canUsePrivateLearning(principal);
  const rootPresentation = useRef({
    practiceRoot,
    active,
    presentation,
    mode: practiceMode,
  });
  useLayoutEffect(() => {
    rootPresentation.current = {
      practiceRoot,
      active,
      presentation,
      mode: practiceMode,
    };
  }, [practiceRoot, active, presentation, practiceMode]);
  if (presentation === "practice" && hasPracticeTarget) {
    const next: PracticeTarget = {
      sessionId: practiceSessionId,
      materialId: practiceMaterialVersionId,
      requestId: practiceRequestId,
      ...(followupBasis ? { basis: followupBasis } : {}),
      ...(invalidFollowupTarget ? { invalid: true } : {}),
    };
    const previous = retainedPractice[practiceMode];
    // A sid-only link must keep an already verified material for that same
    // round. A different round gets its source from its actual session read.
    if (
      !next.materialId &&
      next.sessionId &&
      next.sessionId === previous?.sessionId
    )
      next.materialId = previous.materialId;
    if (
      !next.sessionId &&
      next.materialId &&
      previous?.materialId === next.materialId &&
      previous.requestId === next.requestId
    )
      next.sessionId = previous.sessionId;
    next.ownerIdentity = practiceOwnerIdentity(previous, next);
    if (
      previous?.sourceConfirmed &&
      next.sessionId === previous.sessionId &&
      next.materialId === previous.materialId
    )
      next.sourceConfirmed = true;
    if (JSON.stringify(previous) !== JSON.stringify(next))
      setRetainedPractice({ ...retainedPractice, [practiceMode]: next });
  }
  // Native routes share this identity-bound workspace. Keep material write
  // owners mounted after first use: presentation changes must not destroy an
  // uncertain operation (or its exact retry body) or a name draft.
  const [directoryMounted, setDirectoryMounted] = useState(
    presentation === "courses",
  );
  const [directoryLifecycleMounted, setDirectoryLifecycleMounted] = useState(
    presentation === "courses" && materialLifecycleEnabled,
  );
  if (presentation === "courses" && !directoryMounted)
    setDirectoryMounted(true);
  if (
    presentation === "courses" &&
    materialLifecycleEnabled &&
    !directoryLifecycleMounted
  )
    setDirectoryLifecycleMounted(true);
  // Explicit standalone inline mode keeps its original selectors and actions.
  const directoryPresentation = directoryMounted && presentation !== "inline";
  const courseScope = JSON.stringify(principal);
  const queryAccountId =
    principal.kind === "account" ? principal.accountId : "";
  const courseGrantRevision =
    principal.kind === "account" ? principal.grantRevision : "";
  const [courses, setCourses] = useRetainedState<readonly CourseIdentity[]>(
    "courses:catalog",
    [],
  );
  const [coursesRetry, setCoursesRetry] = useState(0);
  const [coursesReady, setCoursesReady] = useState(false);
  const [coursesError, setCoursesError] = useState("");
  const [receipt, setReceipt] = useState<ConfirmationReceipt | null>(null);
  const [tasks, setTasks] = useState<Data["tasks"]>([]);
  const [personalOriginal, setPersonalOriginal] =
    useState<PersonalOriginal | null>(null);
  const takeWarmLibrary = useTakeIdleRead<OwnedMaterial[]>(
    "materials:library:first",
  );
  const [storedLibrary, setLibrary] = useRetainedState<OwnedMaterial[]>(
    "materials:library",
    [],
  );
  // Keep confirmed question availability separate from strict directory DTOs.
  // An older list response can arrive after a successful generation.
  const [questionCounts, setQuestionCounts] = useRetainedState<
    Record<string, number>
  >("question-counts:" + queryAccountId + ":" + courseGrantRevision, {});
  const rememberQuestions = useCallback(
    (id: string, count: number) => {
      if (!Number.isSafeInteger(count) || count < 1) return;
      setQuestionCounts((previous) =>
        previous[id] === count ? previous : { ...previous, [id]: count },
      );
    },
    [setQuestionCounts],
  );
  const library = useMemo(
    () =>
      storedLibrary.map((item) =>
        questionCounts[item.materialVersionId] &&
        item.sourceReady !== "questions"
          ? { ...item, sourceReady: "questions" as const }
          : item,
      ),
    [storedLibrary, questionCounts],
  );
  const [libraryLoaded, setLibraryLoaded] = useRetainedState(
    "materials:loaded",
    false,
  );
  const withdrawalPages = useRef(
    new Map<
      string,
      { scope: string; all: boolean; page: number; afterPage: number }
    >(),
  );
  const withdrawals = useMaterialWithdrawals({
    accountId: queryAccountId,
    csrfToken,
    onRestored: (id) => {
      const before = withdrawalPages.current.get(id);
      if (
        before &&
        before.scope === libraryPageScope &&
        before.all === showAllCourses &&
        pagination.page === before.afterPage
      )
        setPagination({
          scope: before.scope,
          all: before.all,
          page: before.page,
        });
      withdrawalPages.current.delete(id);
    },
    onConfirmed: (view) => {
      if (view.state === "withdrawn") {
        setLibrary((items) =>
          items.filter(
            (item) => item.materialVersionId !== view.materialVersionId,
          ),
        );
      }
      onChanged();
    },
  });
  const presentLibrary = library.filter(
    (item) => !withdrawals.hiddenIds.has(item.materialVersionId),
  );
  const [localPracticeCourse, setLocalPracticeCourse] = useState("all");
  const [practiceCourseNotice, setPracticeCourseNotice] = useState("");
  const [practiceSearch, setPracticeSearch] = useRetainedState(
    "ui:practice-search:" + queryAccountId,
    "",
  );
  const practiceSourceMaterial =
    practiceMaterialVersionId ??
    (practiceSessionId &&
    retainedPractice.recall?.sessionId === practiceSessionId &&
    retainedPractice.recall.sourceConfirmed
      ? retainedPractice.recall.materialId
      : undefined);
  const currentPracticeMaterial = presentLibrary.find(
    (item) => item.materialVersionId === practiceSourceMaterial,
  );
  // Reset before rendering the next source, without a second effect commit.
  const [sourcePanel, setSourcePanel] = useState({
    source: practiceSourceMaterial,
    expanded: false,
  });
  if (sourcePanel.source !== practiceSourceMaterial)
    setSourcePanel({ source: practiceSourceMaterial, expanded: false });
  const practiceSourceExpanded = sourcePanel.expanded;
  const requestedPracticeCourse = currentPracticeMaterial
    ? (currentPracticeMaterial.courseId ?? "all")
    : practiceSourceMaterial
      ? "__unknown__"
      : (practiceCourseId ?? localPracticeCourse);
  const resolvedPracticeCourse = resolveMaterialCourseId(
    requestedPracticeCourse,
    courses,
  );
  const practiceCourse =
    requestedPracticeCourse === "all"
      ? "all"
      : (resolvedPracticeCourse ?? requestedPracticeCourse);
  const practiceMaterials =
    practiceCourse === "all"
      ? presentLibrary
      : materialsForCourse(presentLibrary, practiceCourse);
  const searchTerms = searchWords(practiceSearch);
  const matchingPracticeMaterials = practiceMaterials.filter((item) =>
    matchesWords(searchTerms, item.displayName, item.filename),
  );
  const drill = practiceMode === "drill";
  const availability = useFollowupAvailability(
    queryAccountId,
    csrfToken,
    active &&
      practiceRoot &&
      drill &&
      learningEnabled &&
      !followupEntryLocked &&
      library.length > 0,
  );
  const rankedPracticeMaterials = rankPracticeMaterials(
    matchingPracticeMaterials,
    drill ? "drill" : "recall",
  );
  const eligibleForPractice = (item: OwnedMaterial) =>
    drill
      ? (availability.count(item.materialVersionId) ?? 0) > 0
      : item.sourceReady === "questions";
  if (drill)
    rankedPracticeMaterials.sort(
      (a, b) => Number(eligibleForPractice(b)) - Number(eligibleForPractice(a)),
    );
  const practiceDraw = rankedPracticeMaterials.filter(eligibleForPractice);
  const preferredMaterial = drill
    ? practiceDraw[0]
    : preferredPracticeMaterial(practiceDraw, "recall");
  const exitPracticeMaterial = () => {
    onPractice?.(undefined, practiceMode);
  };
  const choosePracticeCourse = (courseId: string) => {
    if (courseId === practiceCourse) return;
    if (onPracticeCourseChange && !onPracticeCourseChange(courseId)) {
      setPracticeCourseNotice("当前练习仍有未完成操作，请先处理后切换课程。");
      return;
    }
    setPracticeCourseNotice("");
    setPracticeSearch("");
    setLocalPracticeCourse(courseId);
  };
  const practiceCoursePicker = (
    <>
      <label className="practice-root-picker">
        <span>课程</span>
        <select
          aria-label="练习课程"
          value={practiceCourse}
          onChange={(event) => choosePracticeCourse(event.target.value)}
        >
          <option value="all">全部课程</option>
          {practiceCourse !== "all" &&
            !courses.some((course) => course.courseId === practiceCourse) && (
              <option value={practiceCourse} disabled>
                当前课程名称暂不可用
              </option>
            )}
          {courses.map((course) => (
            <option key={course.courseId} value={course.courseId}>
              {course.name}
            </option>
          ))}
        </select>
        {practiceCourseNotice && (
          <span role="status">{practiceCourseNotice}</span>
        )}
      </label>
      {coursesError && (
        <div role="status">
          课程读取失败。{" "}
          <button type="button" onClick={() => setCoursesRetry((n) => n + 1)}>
            <ControlIcon icon={RefreshCw} />
            重试读取课程
          </button>
        </div>
      )}
    </>
  );
  const libraryCourseScope = currentCourseId ?? "";
  const [libraryFilter, setLibraryFilter] = useRetainedState(
    `ui:materials:filter:${libraryCourseScope}`,
    {
      course: libraryCourseScope,
      all: false,
    },
  );
  if (libraryFilter.course !== libraryCourseScope)
    setLibraryFilter({ course: libraryCourseScope, all: false });
  const selectedCourseId = resolveMaterialCourseId(currentCourseId, courses);
  // Switching courses always starts with that course, even after viewing all.
  const showAllCourses =
    libraryFilter.course === libraryCourseScope && libraryFilter.all;
  const [materialSearch, setMaterialSearch] = useRetainedState(
    `ui:materials:search:${libraryCourseScope}`,
    "",
  );
  const [previousSearch, setPreviousSearch] = useState<{
    course: string;
    query: string;
    page: typeof pagination;
  } | null>(null);
  const materialQuery = directoryPresentation
    ? materialSearch.trim().toLocaleLowerCase()
    : "";
  const libraryPageScope = JSON.stringify([libraryCourseScope, materialQuery]);
  // Keep the current directory's reading order across background refreshes.
  // Only IDs are pinned. Names, permissions and removals always use live data.
  const orderScope =
    presentation === "courses"
      ? JSON.stringify([courseScope, libraryCourseScope, showAllCourses])
      : null;
  const [order, setOrder] = useState<{
    scope: string | null;
    ids: Map<string, number>;
  }>({ scope: null, ids: new Map() });
  if (
    order.scope !== orderScope ||
    (orderScope &&
      storedLibrary.some((item) => !order.ids.has(item.materialVersionId)))
  ) {
    const ids =
      order.scope === orderScope
        ? new Map(order.ids)
        : new Map<string, number>();
    if (orderScope)
      for (const item of storedLibrary) {
        if (!ids.has(item.materialVersionId))
          ids.set(item.materialVersionId, ids.size);
      }
    setOrder({ scope: orderScope, ids });
  }
  const scopedLibrary =
    directoryPresentation && !showAllCourses
      ? materialsForCourse(presentLibrary, selectedCourseId)
      : presentLibrary;
  if (orderScope)
    scopedLibrary.sort(
      (a, b) =>
        (order.ids.get(a.materialVersionId) ?? Infinity) -
        (order.ids.get(b.materialVersionId) ?? Infinity),
    );
  const materialTerms = searchWords(materialQuery);
  const visibleLibrary = materialTerms.length
    ? scopedLibrary.filter((item) =>
        matchesWords(materialTerms, item.displayName, item.filename),
      )
    : scopedLibrary;
  const [pagination, setPagination] = useRetainedState("ui:materials:page", {
    scope: libraryPageScope,
    all: showAllCourses,
    page: 1,
  });
  const pageCount = Math.max(1, Math.ceil(visibleLibrary.length / 10));
  const materialPage =
    pagination.scope === libraryPageScope && pagination.all === showAllCourses
      ? Math.min(pagination.page, pageCount)
      : 1;
  if (libraryLoaded && pagination.page > pageCount)
    setPagination({
      scope: libraryPageScope,
      all: showAllCourses,
      page: pageCount,
    });
  const pagedLibrary = visibleLibrary.slice(
    (materialPage - 1) * 10,
    materialPage * 10,
  );
  const [batchLocked, setBatchLocked] = useState(false);
  const [trashLocked, setTrashLocked] = useState(false);
  const [actionMaterial, setActionMaterial] = useState<OwnedMaterial | null>(
    null,
  );
  if (
    pagination.scope !== libraryPageScope ||
    pagination.all !== showAllCourses
  ) {
    setPagination({ scope: libraryPageScope, all: showAllCourses, page: 1 });
    if (
      actionMaterial &&
      actionMaterial.materialVersionId !== practiceMaterialVersionId
    )
      setActionMaterial(null);
  }
  const directorySearch = useRef<HTMLInputElement>(null);
  const practiceSearchInput = useRef<HTMLInputElement>(null);
  const clearDirectorySearch = () => {
    setMaterialSearch("");
    const input = directorySearch.current;
    const panel = input?.closest("details");
    (panel && !panel.open ? panel.querySelector("summary") : input)?.focus();
  };
  const initializeDirectoryFilters = useCallback(
    (panel: HTMLDetailsElement | null) => {
      if (panel) panel.open = window.matchMedia("(min-width: 769px)").matches;
    },
    [],
  );
  const [trashCount, setTrashCount] = useState("读取中");
  const recyclePanel = useRef<HTMLDetailsElement>(null);
  const [selectedMaterial, setSelectedMaterial] =
    useState<OwnedMaterial | null>(null);
  // A changed practice target must not paint controls for the old material.
  if (
    practiceMaterialVersionId &&
    selectedMaterial &&
    selectedMaterial.materialVersionId !== practiceMaterialVersionId
  )
    setSelectedMaterial(null);
  if (
    practiceMaterialVersionId &&
    actionMaterial &&
    actionMaterial.materialVersionId !== practiceMaterialVersionId
  )
    setActionMaterial(null);
  const observedSidebarRoot = useRef(sidebarRootRevision);
  useEffect(() => {
    if (observedSidebarRoot.current === sidebarRootRevision) return;
    observedSidebarRoot.current = sidebarRootRevision;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      setActionMaterial(null);
      if (recyclePanel.current) recyclePanel.current.open = false;
    });
    return () => {
      current = false;
    };
  }, [sidebarRootRevision]);
  const [withdrawnPreview, setWithdrawnPreview] = useState<string | null>(null);
  const [nameEditing, setNameEditing] = useState(false);
  const [questionPreparationControl, setQuestionPreparationControl] =
    useState<HTMLButtonElement | null>(null);
  const [learningPurposeChoice, setLearningPurposeChoice] = useState({
    materialId: "",
    requestId: practiceRequestId,
    purpose: "practice" as "practice" | "understanding",
  });
  const [nameLifecycleBusy, setNameLifecycleBusy] = useState(false);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [questionRevision, setQuestionRevision] = useState(0);
  const [libraryRetry, setLibraryRetry] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail && detail.accountId !== queryAccountId) return;
      if (detail?.material) {
        const view = detail.material;
        setLibrary((items) =>
          items.map((item) =>
            item.materialVersionId === view.materialVersionId
              ? {
                  ...item,
                  displayName: view.displayName,
                  nameRevision: view.revision,
                }
              : item,
          ),
        );
        setSelectedMaterial((item) =>
          item && item.materialVersionId === view.materialVersionId
            ? {
                ...item,
                displayName: view.displayName,
                nameRevision: view.revision,
              }
            : item,
        );
      }
      setLibraryRevision((value) => value + 1);
    };
    window.addEventListener("material-name-changed", changed);
    return () => window.removeEventListener("material-name-changed", changed);
  }, [queryAccountId, setLibrary]);
  const [originalRetry, setOriginalRetry] = useState(0);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [coursesBusy, setCoursesBusy] = useState(false);
  const [originalBusy, setOriginalBusy] = useState(false);
  const [libraryErrorMessage, setLibraryError] = useState("");
  const [libraryFailureKey, setLibraryFailureKey] = useState("");
  const libraryReadKey = JSON.stringify([
    queryAccountId,
    presentation,
    libraryRevision,
    libraryRetry,
  ]);
  const libraryReadKeyRef = useRef(libraryReadKey);
  useLayoutEffect(() => {
    libraryReadKeyRef.current = libraryReadKey;
  }, [libraryReadKey]);
  const [moreMaterialsBusy, setMoreMaterialsBusy] = useState(false);
  const [moreMaterialsError, setMoreMaterialsError] = useState("");
  const [hasMoreMaterials, setHasMoreMaterials] = useState(false);
  const [confirmedLibraryRead, setConfirmedLibraryRead] = useState("");
  const libraryReadConfirmed = confirmedLibraryRead === libraryReadKey;
  const libraryError =
    libraryFailureKey === libraryReadKey ? libraryErrorMessage : "";
  const [originalError, setOriginalError] = useState<{
    materialVersionId: string;
    message: string;
  } | null>(null);
  const guideLibrary = useGuideLibraryControls();
  const visibleIds = materialQuery
    ? new Set(visibleLibrary.map((item) => item.materialVersionId))
    : null;
  const filteredOut = visibleIds
    ? scopedLibrary
        .map((item) => item.materialVersionId)
        .filter((id) => !visibleIds.has(id))
    : [];
  useFirstPracticeEvidence(queryAccountId, "library", {
    confirmed: libraryReadConfirmed && presentation !== "processing",
    busy: coursesBusy || libraryBusy,
    directory:
      presentation === "courses" && libraryCourseScope
        ? {
            courseId: libraryCourseScope,
            filteredOut,
            locked: batchLocked || trashLocked,
          }
        : undefined,
    coursesReady: coursesReady && !coursesError && !coursesBusy,
    ready: libraryLoaded && coursesReady,
    error: Boolean(libraryError || coursesError),
    courses,
    materials: library,
  });
  const readLocks = useRef({ library: false, courses: false, original: false });
  useImperativeHandle(guideLibrary, () => ({
    accountId: queryAccountId,
    refresh: () => {
      if (!readLocks.current.courses) {
        readLocks.current.courses = true;
        setCoursesBusy(true);
        setCoursesRetry((v) => v + 1);
      }
      if (presentation !== "processing" && !readLocks.current.library) {
        readLocks.current.library = true;
        setLibraryBusy(true);
        setLibraryRetry((v) => v + 1);
      }
    },
    reveal: (id: string) => {
      if (batchLocked || trashLocked || presentation !== "courses") return;
      const clear = filteredOut.includes(id);
      const index = (clear ? scopedLibrary : visibleLibrary).findIndex(
        (item) => item.materialVersionId === id,
      );
      if (index < 0) return;
      if (clear) {
        setPreviousSearch({
          course: libraryCourseScope,
          query: materialSearch,
          page: pagination,
        });
        setMaterialSearch("");
      }
      setPagination({
        scope: clear
          ? JSON.stringify([libraryCourseScope, ""])
          : libraryPageScope,
        all: showAllCourses,
        page: Math.floor(index / 10) + 1,
      });
    },
  }));
  const [error, setError] = useState("");
  const requestedMaterial = useRef<string | null>(null);
  const protection = useRef({
    intake: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
    learning: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
    understanding: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
    followup: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
    materials: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
  });
  const [learningProtectionId] = useState(() => crypto.randomUUID());
  const learningVersion = useRef({ content: "", version: 0 });
  const practiceVersion = useRef(0);
  const withdrawalConsent = useRef<{
    materialVersionId: string;
    practiceVersion: number;
  } | null>(null);
  const protectionMounted = useRef(true);
  const leavePrompts = useRef(new LeavePromptCoordinator());
  const reportProtection = useCallback(() => {
    if (!protectionMounted.current) return;
    const retainedSlots = [
      protection.current.learning,
      protection.current.followup,
      protection.current.understanding,
    ];
    const slots = onPracticeProtectionChange
      ? [protection.current.intake, protection.current.materials]
      : Object.values(protection.current);
    onProtectionChange(
      slots.some((slot) => slot.active),
      slots.flatMap((slot) => (slot.active ? slot.contents : [])),
    );
    onPracticeProtectionChange?.(
      retainedSlots.some((slot) => slot.active),
      retainedSlots.flatMap((slot) => (slot.active ? slot.contents : [])),
    );
  }, [onProtectionChange, onPracticeProtectionChange]);
  useLayoutEffect(() => {
    protectionMounted.current = true;
    reportProtection();
    return () => {
      protectionMounted.current = false;
      onProtectionChange(false, []);
      onPracticeProtectionChange?.(false, []);
    };
  }, [reportProtection, onProtectionChange, onPracticeProtectionChange]);
  const protectIntake = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }> = []) => {
      protection.current.intake = { active: value, contents };
      reportProtection();
    },
    [reportProtection],
  );
  const protectLearning = useCallback(
    (value: boolean, content = "") => {
      if (
        protection.current.learning.active !== value ||
        learningVersion.current.content !== content
      )
        practiceVersion.current++;
      if (learningVersion.current.content !== content) {
        learningVersion.current.content = content;
        learningVersion.current.version += 1;
      }
      protection.current.learning = {
        active: value,
        contents: [
          {
            id: learningProtectionId,
            content: String(learningVersion.current.version),
          },
        ],
      };
      reportProtection();
      leavePrompts.current.set("learning", value, [{ id: "draft", content }]);
    },
    [reportProtection, learningProtectionId],
  );
  const protectMaterials = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }> = []) => {
      const incoming = new Set(contents.map((item) => item.id));
      const retained = protection.current.materials.contents.filter(
        (item) => !incoming.has(item.id),
      );
      const next = value ? [...retained, ...contents] : retained;
      protection.current.materials = {
        active: next.length > 0,
        contents: next,
      };
      for (const item of contents)
        leavePrompts.current.set(item.id, value, [item]);
      reportProtection();
    },
    [reportProtection],
  );
  const protectFollowup = useCallback(
    (value: boolean, content = "") => {
      if (
        protection.current.followup.active !== value ||
        protection.current.followup.contents[0]?.content !== content
      )
        practiceVersion.current++;
      protection.current.followup = {
        active: value,
        contents: [{ id: `${learningProtectionId}:followup`, content }],
      };
      reportProtection();
      leavePrompts.current.set("followup", value, [
        { id: "followup", content },
      ]);
    },
    [reportProtection, learningProtectionId],
  );
  const protectUnderstanding = useCallback(
    (value: boolean, content = "") => {
      if (
        protection.current.understanding.active !== value ||
        protection.current.understanding.contents[0]?.content !== content
      )
        practiceVersion.current++;
      protection.current.understanding = {
        active: value,
        contents: [{ id: `${learningProtectionId}:understanding`, content }],
      };
      reportProtection();
      leavePrompts.current.set("understanding", value, [
        { id: "understanding", content },
      ]);
    },
    [reportProtection, learningProtectionId],
  );
  // The first-use guide may have already loaded this exact list on Today.
  // Reuse only its first handoff, never a retry or a result predating a write.
  const homeLibrary = useRef<{
    epoch: number;
    savedAt: number;
    key: string;
  } | null>(null);
  useEffect(() => {
    if (presentation === "processing") return;
    const accountId = queryAccountId;
    const key = JSON.stringify([
      accountId,
      courseGrantRevision,
      libraryRevision,
      libraryRetry,
    ]);
    const home = homeLibrary.current;
    homeLibrary.current = null;
    const load = () =>
      takeWarmLibrary(() => loadMaterialLibrary(AbortSignal.timeout(30000)));
    const unsubscribe = registerResultQuery(
      accountId,
      "materials:library",
      load,
      (materials) => {
        if (presentation === "home")
          homeLibrary.current = {
            epoch: deviceReadEpoch(accountId),
            savedAt: Date.now(),
            key,
          };
        setLibrary(materials);
        setHasMoreMaterials(materials.length === 1000);
        setMoreMaterialsBusy(false);
        setMoreMaterialsError("");
        setLibraryLoaded(true);
        setConfirmedLibraryRead(libraryReadKey);
        setSelectedMaterial((current) =>
          current
            ? (materials.find(
                (item) => item.materialVersionId === current.materialVersionId,
              ) ??
              // A refreshed list can omit a withdrawn source. Keep its scope
              // while a draft or unresolved learning operation still lives here;
              // lifecycle readback hides the source, and explicit leave is guarded.
              (protection.current.learning.active ||
              protection.current.followup.active ||
              protection.current.understanding.active
                ? current
                : null))
            : null,
        );
      },
    );
    if (
      presentation === "courses" &&
      home?.key === key &&
      home.epoch === deviceReadEpoch(accountId) &&
      Date.now() - home.savedAt < 15000
    ) {
      setConfirmedLibraryRead(libraryReadKey);
      setLibraryBusy(false);
      return unsubscribe;
    }
    const locks = readLocks.current;
    let alive = true;
    locks.library = true;
    void Promise.resolve()
      .then(async () => {
        if (!alive) return;
        setLibraryBusy(true);
        await refreshResultQuery(accountId, "materials:library");
        if (alive) {
          setLibraryError("");
        }
      })
      .catch(() => {
        if (alive) {
          setLibraryFailureKey(libraryReadKey);
          setLibraryError("资料列表加载失败，请稍后重试。");
        }
      })
      .finally(() => {
        if (alive) {
          locks.library = false;
          setLibraryBusy(false);
        }
      });
    return () => {
      alive = false;
      unsubscribe();
      locks.library = false;
    };
  }, [
    libraryRevision,
    libraryRetry,
    libraryReadKey,
    presentation,
    queryAccountId,
    courseGrantRevision,
    takeWarmLibrary,
    setLibrary,
    setLibraryLoaded,
  ]);
  const previewVersion =
    practiceMaterialVersionId ??
    (presentation === "practice"
      ? undefined
      : (selectedMaterial?.materialVersionId ?? receipt?.materialVersionId));
  const previewLibraryItem = library.find(
    (item) => item.materialVersionId === previewVersion,
  );
  const previewCourseName = courses.find(
    (course) => course.courseId === previewLibraryItem?.courseId,
  )?.name;
  const compactRecallSource =
    Boolean(previewLibraryItem) && !practiceSourceExpanded;
  const publicRecallTarget =
    presentation === "practice" &&
    practiceMode === "recall" &&
    hasPracticeTarget;
  const publicDrillTarget =
    presentation === "practice" &&
    practiceMode === "drill" &&
    hasPracticeTarget;
  const recallTarget = retainedPractice.recall;
  const drillTarget = retainedPractice.drill;
  const verifiedRecallMaterial =
    practiceSessionId &&
    recallTarget?.sessionId === practiceSessionId &&
    recallTarget.sourceConfirmed
      ? recallTarget.materialId
      : undefined;
  const recallMaterial = reviewStartBasis
    ? undefined
    : publicRecallTarget
      ? resolvePracticeWorkspaceSource({
          presentation,
          practiceMode,
          practiceSessionId,
          practiceMaterialVersionId,
          selectedMaterialVersionId: selectedMaterial?.materialVersionId,
          receiptMaterialVersionId: receipt?.materialVersionId,
          verifiedSessionMaterialId: verifiedRecallMaterial,
        })
      : presentation === "practice"
        ? (recallTarget?.materialId ?? previewVersion)
        : previewVersion;
  const requestedRouteMaterial =
    practiceMaterialVersionId ??
    (presentation === "practice" && practiceMode === "recall"
      ? verifiedRecallMaterial
      : undefined);
  const recallSession = publicRecallTarget
    ? practiceSessionId
    : presentation === "practice"
      ? recallTarget?.sessionId
      : undefined;
  const drillSession = publicDrillTarget
    ? practiceSessionId
    : presentation === "practice"
      ? drillTarget?.sessionId
      : undefined;
  const rememberRecallSession = useCallback(
    (sessionId: string, materialId: string) => {
      setRetainedPractice((previous) => {
        const old = previous.recall;
        if (
          !old ||
          (old.materialId && old.materialId !== materialId) ||
          (old.sessionId &&
            old.sessionId !== sessionId &&
            rootPresentation.current.practiceRoot)
        )
          return previous;
        if (
          old.sessionId === sessionId &&
          old.materialId === materialId &&
          old.sourceConfirmed
        )
          return previous;
        const ownerIdentity =
          old.sessionId && old.sessionId !== sessionId
            ? practiceOwnerIdentity(undefined, {
                sessionId,
                materialId,
                requestId: old.requestId,
              })
            : old.ownerIdentity;
        return {
          ...previous,
          recall: {
            ...old,
            sessionId,
            materialId,
            ownerIdentity,
            sourceConfirmed: true,
          },
        };
      });
    },
    [],
  );
  const openVisiblePracticeReport = useCallback(
    (sessionId: string, operationId?: string) => {
      const current = rootPresentation.current;
      if (
        current.presentation === "inline" ||
        (current.active &&
          current.presentation === "practice" &&
          !current.practiceRoot)
      )
        onViewReport?.(sessionId, operationId);
    },
    [onViewReport],
  );
  // A missing row is not proof of withdrawal. Hide cached source content while
  // retaining its identity for drafts and pending operations until readback.
  const unavailablePreview =
    selectedMaterial &&
    libraryReadConfirmed &&
    !libraryError &&
    !library.some(
      (item) => item.materialVersionId === selectedMaterial.materialVersionId,
    )
      ? selectedMaterial.materialVersionId
      : withdrawnPreview;
  const requestedReadMaterial =
    practiceMaterialVersionId ?? previewVersion ?? null;
  useFirstPracticeEvidence(queryAccountId, "materialRead", {
    materialId: requestedReadMaterial,
    state: !requestedReadMaterial
      ? "ready"
      : unavailablePreview === requestedReadMaterial
        ? "unavailable"
        : library.some(
              (item) => item.materialVersionId === requestedReadMaterial,
            )
          ? "ready"
          : libraryError
            ? "failed"
            : libraryReadConfirmed
              ? "unavailable"
              : "loading",
  });
  const previewCourseId =
    selectedMaterial?.courseId ??
    library.find(
      (item) => item.materialVersionId === receipt?.materialVersionId,
    )?.courseId;
  const previewInCourse =
    (!practiceMaterialVersionId ||
      previewVersion === practiceMaterialVersionId) &&
    (!previewVersion ||
      presentation !== "courses" ||
      showAllCourses ||
      Boolean(selectedCourseId && previewCourseId === selectedCourseId));
  const initialAccountId =
    principal.kind === "account" ? principal.accountId : undefined;
  const initialQuestionRead = useMemo(
    () => ({
      revision: questionRevision,
      reader:
        initialAccountId &&
        previewVersion &&
        previewVersion !== unavailablePreview
          ? createInitialQuestionReader({
              accountId: initialAccountId,
              csrfToken,
              materialVersionId: previewVersion,
            })
          : undefined,
    }),
    [
      initialAccountId,
      csrfToken,
      previewVersion,
      questionRevision,
      unavailablePreview,
    ],
  );
  const initialQuestionReader = initialQuestionRead.reader;
  const learningPurpose =
    !practiceSessionId &&
    learningPurposeChoice.materialId === previewVersion &&
    learningPurposeChoice.requestId === practiceRequestId
      ? learningPurposeChoice.purpose
      : startUnderstanding &&
          !practiceSessionId &&
          previewVersion === practiceMaterialVersionId
        ? "understanding"
        : "practice";
  const chooseLearningPurpose = (purpose: "practice" | "understanding") =>
    setLearningPurposeChoice({
      materialId: previewVersion ?? "",
      requestId: practiceRequestId,
      purpose,
    });
  const observedMaterialChange = useRef(0);
  useEffect(() => {
    if (
      !materialChange ||
      observedMaterialChange.current === materialChange.sequence
    )
      return;
    let current = true;
    void Promise.resolve().then(() => {
      if (
        !current ||
        observedMaterialChange.current === materialChange.sequence
      )
        return;
      observedMaterialChange.current = materialChange.sequence;
      if (materialChange.action === "withdraw")
        setLibrary((items) =>
          items.filter(
            (item) =>
              item.materialVersionId !== materialChange.materialVersionId,
          ),
        );
      setLibraryRevision((value) => value + 1);
      if (materialChange.materialVersionId !== previewVersion) return;
      setWithdrawnPreview(
        materialChange.action === "withdraw"
          ? materialChange.materialVersionId
          : null,
      );
      setPersonalOriginal(null);
      setQuestionRevision((value) => value + 1);
    });
    return () => {
      current = false;
    };
  }, [materialChange, previewVersion, setLibrary]);
  const clearPreview = () => {
    setSelectedMaterial(null);
    setReceipt(null);
    setPersonalOriginal(null);
    setTasks([]);
  };
  const confirmLearningDiscard = () =>
    leavePrompts.current.request({
      sources: ["learning", "followup", "understanding"],
      destructive: true,
      message: "当前练习有未保存的作答或待核对操作。是否继续并离开本页练习？",
      confirm: (message: string) => window.confirm(message),
    });
  const getWithdrawWarning = () =>
    protection.current.learning.active ||
    protection.current.followup.active ||
    protection.current.understanding.active
      ? "当前练习或理解辅助有未保存的内容或待核对操作。继续可能关闭当前资料窗口，未保存内容不会自动保存。"
      : "";
  const markWithdrawn = (versionId: string) => {
    setWithdrawnPreview(versionId);
    setPersonalOriginal(null);
    setOriginalError(null);
    setOriginalBusy(false);
  };
  const observedLifecycle = useRef(new Map<string, string>());
  const reconcileLifecycle = (view: MaterialLifecycleView) => {
    withdrawals.reconcile(view);
    const signature = `${view.state}:${view.revision}`;
    const previous = observedLifecycle.current.get(view.materialVersionId);
    observedLifecycle.current.set(view.materialVersionId, signature);
    if (
      previous === signature ||
      (previous === undefined && view.state === "active")
    )
      return;
    setLibraryRevision((value) => value + 1);
    if (view.materialVersionId !== previewVersion) return;
    if (view.state === "withdrawn") {
      markWithdrawn(view.materialVersionId);
    } else {
      setWithdrawnPreview(null);
    }
  };
  const prepareQuestions =
    questionPreparationControl?.isConnected &&
    questionPreparationControl
      .closest("[data-question-preparation]")
      ?.getAttribute("data-question-preparation") === previewVersion
      ? () => {
          chooseLearningPurpose("practice");
          window.requestAnimationFrame(() => {
            questionPreparationControl.scrollIntoView({ block: "center" });
            questionPreparationControl.focus({ preventScroll: true });
          });
        }
      : undefined;
  const currentOriginal =
    personalOriginal?.materialVersionId === previewVersion
      ? personalOriginal
      : null;
  useEffect(() => {
    if (!previewVersion) return;
    if (unavailablePreview === previewVersion) return;
    let alive = true;
    const controller = new AbortController();
    const locks = readLocks.current;
    locks.original = true;
    void Promise.resolve()
      .then(async () => {
        if (!alive) return;
        setOriginalBusy(true);
        const response = await fetch(
          "/api/local/v2/materials/preview?materialVersionId=" + previewVersion,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) throw Error();
        const metadata = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            materialVersionId: uuid,
            personalOriginal: personalOriginalSchema.nullable(),
          })
          .strict()
          .parse(await response.json());
        if (metadata.materialVersionId !== previewVersion) throw Error();
        if (alive) {
          setPersonalOriginal(metadata.personalOriginal);
          setOriginalError(null);
        }
      })
      .catch(() => {
        if (alive)
          setOriginalError({
            materialVersionId: previewVersion,
            message: "原文件加载失败，请稍后重试。",
          });
      })
      .finally(() => {
        if (alive) {
          locks.original = false;
          setOriginalBusy(false);
        }
      });
    return () => {
      alive = false;
      controller.abort();
      locks.original = false;
    };
  }, [previewVersion, unavailablePreview, libraryRevision, originalRetry]);
  useEffect(() => {
    const accountId = queryAccountId;
    let alive = true;
    const courseController = new AbortController();
    const load = async () => {
      if (principal.kind !== "account") throw Error("课程目录读取未完成");
      const epoch = deviceReadEpoch(accountId);
      try {
        const response = await readSharedCourseCatalog(
          {
            accountId: queryAccountId,
            grantRevision: courseGrantRevision,
            csrfToken,
          },
          alive
            ? AbortSignal.any([
                courseController.signal,
                AbortSignal.timeout(30000),
              ])
            : AbortSignal.timeout(30000),
          {
            retainForNavigation: true,
            force: coursesRetry > 0 || courseRevision > 0,
          },
        );
        return z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            courses: z.array(course),
          })
          .strict()
          .parse(response).courses;
      } catch (error) {
        if (
          error instanceof Error &&
          "status" in error &&
          (error.status === 401 || error.status === 403) &&
          discardResultQuery(accountId, "courses:catalog", load, epoch) &&
          alive
        ) {
          setCourses([]);
          setCoursesReady(false);
          onCoursesChanged?.(null);
          setCoursesError("课程目录读取未完成，请稍后重试。");
        }
        throw error;
      }
    };
    const unsubscribe = registerResultQuery(
      accountId,
      "courses:catalog",
      load,
      (items) => {
        setCourses(items);
        setCoursesReady(true);
        setCoursesError("");
        onCoursesChanged?.(items);
      },
      { supersedePending: true },
    );
    const locks = readLocks.current;
    locks.courses = true;
    void Promise.resolve()
      .then(async () => {
        if (!alive) return;
        setCoursesBusy(true);
        await refreshResultQuery(accountId, "courses:catalog");
        if (alive) {
          setCoursesError("");
        }
      })
      .catch(() => {
        if (alive) setCoursesError("课程目录读取未完成，请稍后重试。");
      })
      .finally(() => {
        if (alive) {
          locks.courses = false;
          setCoursesBusy(false);
        }
      });
    return () => {
      alive = false;
      courseController.abort();
      unsubscribe();
      locks.courses = false;
    };
  }, [
    courseScope,
    courseGrantRevision,
    coursesRetry,
    courseRevision,
    csrfToken,
    onCoursesChanged,
    principal.kind,
    queryAccountId,
    setCourses,
  ]);
  const committed = (saved: ConfirmationReceipt) => {
    setReceipt(saved);
    setSelectedMaterial(null);
    setLibraryRevision((value) => value + 1);
    onChanged();
    void fetch("/api/local/data", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("reload failed");
        const own = (await response.json()) as Data;
        if (
          principal.kind === "account" &&
          own.account?.id === principal.accountId &&
          Array.isArray(own.tasks)
        )
          setTasks(
            own.tasks.filter((task) => saved.taskIds.includes(task.id || "")),
          );
      })
      .catch(() => setError("保存已确认，本人任务读取未完成，请刷新核对。"));
  };
  const selectMaterial = (item: OwnedMaterial) => {
    if (item.materialVersionId === previewVersion) return;
    const sameConfirmedSession = Boolean(
      practiceMode === "recall" &&
      practiceSessionId &&
      recallTarget?.sessionId === practiceSessionId &&
      recallTarget.sourceConfirmed &&
      recallTarget.materialId === item.materialVersionId,
    );
    if (
      !sameConfirmedSession &&
      !leavePrompts.current.request({
        sources: [
          "learning",
          "followup",
          "understanding",
          ...protection.current.materials.contents.map((content) => content.id),
        ],
        destructive: true,
        message:
          "当前课件有未保存的作答或待核对操作，切换课件可能丢失本页状态。是否继续？",
        confirm: (message: string) => window.confirm(message),
      })
    )
      return;
    setSelectedMaterial(item);
    setReceipt(null);
    setTasks([]);
  };
  useEffect(() => {
    const request = `${presentation}:${practiceRequestId}:${requestedRouteMaterial}`;
    if (!requestedRouteMaterial) {
      if (presentation === "courses" && requestedMaterial.current)
        setActionMaterial(null);
      requestedMaterial.current = null;
      return;
    }
    if (requestedMaterial.current === request) return;
    const item = library.find(
      (material) => material.materialVersionId === requestedRouteMaterial,
    );
    if (!item) return;
    requestedMaterial.current = request;
    void Promise.resolve().then(() => {
      if (presentation === "courses") {
        const visibleIndex = visibleLibrary.findIndex(
          (visible) => visible.materialVersionId === item.materialVersionId,
        );
        // A row already in this directory keeps its source filters and page.
        // Only an external target hidden by those filters needs a broader scope.
        if (visibleIndex >= 0) {
          setPagination({
            scope: libraryPageScope,
            all: showAllCourses,
            page: Math.floor(visibleIndex / 10) + 1,
          });
        } else {
          setLibraryFilter({ course: libraryCourseScope, all: true });
          setMaterialSearch("");
          setPagination({
            scope: JSON.stringify([libraryCourseScope, ""]),
            all: true,
            page: Math.floor(library.indexOf(item) / 10) + 1,
          });
        }
        setActionMaterial(item);
      } else selectMaterial(item);
    });
  });
  const practiceNoMatch = searchTerms.length > 0 &&
    matchingPracticeMaterials.length === 0 && (
      <div className="practice-picker-empty">
        <span role="status">没有匹配的课件，请换个关键词或清空搜索。</span>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setPracticeSearch("");
            practiceSearchInput.current?.focus();
          }}
        >
          清空搜索
        </Button>
      </div>
    );
  const practiceSearchPicker = (
    <label className="practice-root-picker">
      搜索练习资料
      <input
        type="search"
        ref={practiceSearchInput}
        aria-label="搜索练习资料"
        data-first-practice={
          searchTerms.length > 0 && matchingPracticeMaterials.length === 0
            ? "adjust-material-search"
            : undefined
        }
        value={practiceSearch}
        onChange={(event) => setPracticeSearch(event.target.value)}
        placeholder="输入课件名称或文件名"
      />
    </label>
  );
  const originalFailure = originalError &&
    originalError.materialVersionId === previewVersion && (
      <div>
        <p role="alert">{originalError.message}</p>
        <Button
          type="button"
          variant="outline"
          disabled={originalBusy}
          aria-busy={originalBusy}
          onClick={() => {
            if (readLocks.current.original) return;
            readLocks.current.original = true;
            setOriginalBusy(true);
            setOriginalRetry((value) => value + 1);
          }}
        >
          <ControlIcon icon={RefreshCw} />
          {originalBusy ? "正在重新加载原文件…" : "重新加载原文件"}
        </Button>
      </div>
    );
  return (
    <section
      className="stage2-workspace"
      data-presentation={presentation}
      data-practice-root={practiceRoot ? "true" : undefined}
    >
      {canUseIntake(principal, "own:uploads:write") && (
        <CourseUploadSync
          accountId={queryAccountId}
          active={presentation === "courses" && !!currentCourseId}
          courseId={showAllCourses ? undefined : currentCourseId}
          library={storedLibrary}
        />
      )}
      {followupEntryLocked &&
        presentation === "practice" &&
        practiceMode === "drill" &&
        practiceRoot && (
          <div className="followup-entry-lock">
            <NativeFollowupPanel
              onBack={onFollowupBack}
              backLabel={followupBackLabel}
              principal={principal}
              csrfToken={csrfToken}
              mode={learningMode}
              active={Boolean(active) && !reportOpen}
            />
          </div>
        )}
      {practiceRoot && !(followupEntryLocked && practiceMode === "drill") && (
        <section
          className={`practice-root-entry practice-launchpad${rankedPracticeMaterials.length > 0 ? " has-launchpad-shelf" : ""}`}
          aria-label={
            practiceMode === "drill" ? "错题追问首页" : "回忆练习首页"
          }
        >
          <div className="practice-launchpad-main">
            <ChoiceBar
              label="选择练习方式"
              className="studio-flow-mode"
              value={practiceMode}
              onChange={(mode) =>
                onPractice?.(
                  undefined,
                  mode,
                  undefined,
                  false,
                  resolvedPracticeCourse ?? undefined,
                )
              }
              options={[
                {
                  value: "recall",
                  label: "回忆练习",
                  icon: BookOpen,
                  detail: "选题后独立作答",
                },
                {
                  value: "drill",
                  label: "错题追问",
                  icon: MessageCircleQuestion,
                  detail: "系统提问，你来回答",
                },
              ]}
            />
            {drill && availability.failed && (
              <p role="alert">
                未能核对错题数量。
                <button type="button" onClick={availability.retry}>
                  重新核对
                </button>
              </p>
            )}
            <p className="practice-mode-guide">
              {practiceMode === "drill"
                ? "系统会根据错题提问。需要解释原文时，可在课程资料中提问。"
                : pentry === "review" || reviewStartBasis
                  ? "按复习安排重做先前的题目，批改后更新掌握进度。"
                  : pentry === "initial"
                    ? "首次作答会记录掌握情况，供后续复习参考。"
                    : "一次可选多题，作答后统一查看反馈。"}
            </p>
            {preferredMaterial && onPractice && !previewVersion && (
              <div className="practice-preferred-source studio-flow-resume">
                <div className="practice-resume-copy">
                  <span className="practice-resume-eyebrow">
                    {drill
                      ? availability.count(
                          preferredMaterial.materialVersionId,
                        ) + " 道错题可练"
                      : "推荐资料"}
                  </span>
                  <p>
                    最近可用资料：
                    <strong>
                      {preferredMaterial.displayName ??
                        preferredMaterial.filename}
                    </strong>
                  </p>
                </div>
                <Button
                  data-preferred-practice-source={
                    preferredMaterial.materialVersionId
                  }
                  onClick={() =>
                    onPractice(
                      undefined,
                      practiceMode,
                      preferredMaterial.materialVersionId,
                    )
                  }
                >
                  <ControlIcon icon={BookOpen} />
                  {drill ? "开始追问" : "选择题目"}
                </Button>
              </div>
            )}
            <div className="studio-flow-source-choice">
              {practiceCoursePicker}
              {practiceMode === "drill" &&
                !libraryReadConfirmed &&
                !libraryError &&
                library.length === 0 && (
                  <p role="status">
                    <InlinePending>正在读取课程资料…</InlinePending>
                  </p>
                )}
              {library.length > 0 && (
                <>
                  <label className="practice-root-picker">
                    <span>练习资料</span>
                    <select
                      aria-label="练习资料"
                      value=""
                      onChange={(event) => {
                        if (event.target.value)
                          onPractice?.(
                            undefined,
                            practiceMode,
                            event.target.value,
                          );
                      }}
                    >
                      <option value="" disabled>
                        {preferredMaterial
                          ? "选择课件，已按最近可用正文排序"
                          : "选择已上传的课件"}
                      </option>
                      <PracticeMaterialOptions
                        items={rankedPracticeMaterials}
                        count={drill ? availability.count : undefined}
                        mode={practiceMode === "drill" ? "drill" : "recall"}
                        courses={courses}
                        groupByCourse={practiceCourse === "all"}
                      />
                    </select>
                  </label>
                  {practiceSearchPicker}
                  {practiceNoMatch}
                </>
              )}
              {libraryReadConfirmed &&
                coursesReady &&
                !coursesError &&
                !libraryError &&
                (practiceCourse === "all" || Boolean(resolvedPracticeCourse)) &&
                practiceMaterials.length === 0 && (
                  <p className="practice-picker-empty">
                    未在已读取的资料中找到课件，请前往课程资料查看或上传。
                  </p>
                )}
            </div>
            {hasMoreMaterials && library.length > 0 && (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={moreMaterialsBusy}
                  onClick={() => {
                    const key = libraryReadKey;
                    const before =
                      library[library.length - 1].materialVersionId;
                    setMoreMaterialsBusy(true);
                    setMoreMaterialsError("");
                    void fetch(
                      `/api/local/v2/materials/mine?before=${encodeURIComponent(before)}`,
                      {
                        signal: AbortSignal.timeout(30000),
                        credentials: "same-origin",
                        cache: "no-store",
                        headers: {
                          "X-Workbench-Material-Course": "1",
                          "X-Workbench-Material-Details": "1",
                        },
                      },
                    )
                      .then(async (response) => {
                        if (!response.ok) throw Error();
                        return z
                          .object({
                            contractVersion: z.literal("unnc-stage2-v1"),
                            materials: ownedMaterialSchema.array().max(1000),
                          })
                          .strict()
                          .parse(await response.json()).materials;
                      })
                      .then((items) => {
                        if (libraryReadKeyRef.current !== key) return;
                        const existing = new Set(
                          library.map((item) => item.materialVersionId),
                        );
                        const fresh = items.filter(
                          (item) => !existing.has(item.materialVersionId),
                        );
                        if (items.length && !fresh.length) {
                          setMoreMaterialsError(
                            "较早资料未能继续读取，请稍后重试。",
                          );
                          return;
                        }
                        setLibrary((current) => {
                          const seen = new Set(
                            current.map((item) => item.materialVersionId),
                          );
                          return [
                            ...current,
                            ...fresh.filter(
                              (item) => !seen.has(item.materialVersionId),
                            ),
                          ];
                        });
                        setHasMoreMaterials(items.length === 1000);
                      })
                      .catch(() => {
                        if (libraryReadKeyRef.current === key)
                          setMoreMaterialsError("较早资料读取未完成，请重试。");
                      })
                      .finally(() => {
                        if (libraryReadKeyRef.current === key)
                          setMoreMaterialsBusy(false);
                      });
                  }}
                >
                  <ControlIcon icon={ChevronDown} />
                  {moreMaterialsBusy ? "正在读取较早资料…" : "加载较早资料"}
                </Button>
                {moreMaterialsError && <p role="alert">{moreMaterialsError}</p>}
              </div>
            )}
            <div className="studio-flow-source-actions">
              <div className="flex flex-wrap gap-2">
                {practiceMode === "drill" &&
                  libraryReadConfirmed &&
                  coursesReady &&
                  !coursesError &&
                  !libraryError &&
                  practiceMaterials.length === 0 &&
                  onCourseMaterials && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        onCourseMaterials(resolvedPracticeCourse ?? undefined)
                      }
                    >
                      <ControlIcon icon={Upload} />
                      查看或上传课程资料
                    </Button>
                  )}
                {drill &&
                  (onPracticeHistory ? (
                    <Button
                      variant="outline"
                      onClick={() => onPracticeHistory("drill")}
                    >
                      <ControlIcon icon={History} />
                      回看错题追问记录
                    </Button>
                  ) : (
                    <a href="/history?hmode=drill">回看错题追问记录</a>
                  ))}
                {onUnderstandingRecord ? (
                  <Button
                    variant="outline"
                    onClick={() => onUnderstandingRecord()}
                  >
                    接着问 AI
                  </Button>
                ) : (
                  <a href="/history?hmode=understanding">接着问 AI</a>
                )}
                {practiceMode === "recall" && !preferredMaterial && (
                  <Button
                    data-first-practice="choose-course-material"
                    onClick={() =>
                      onCourseMaterials?.(resolvedPracticeCourse ?? undefined)
                    }
                  >
                    <ControlIcon icon={FolderOpen} />
                    选择课程资料
                  </Button>
                )}
                {(practiceMode === "recall" ? recallTarget : drillTarget) && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const target =
                        practiceMode === "recall"
                          ? retainedPractice.recall
                          : retainedPractice.drill;
                      if (
                        target?.basis &&
                        !target.sessionId &&
                        practiceMode === "drill"
                      )
                        onFollowup?.(target.basis);
                      else if (target)
                        onPractice?.(
                          target.sessionId,
                          practiceMode,
                          target.materialId,
                        );
                    }}
                  >
                    <ControlIcon icon={RotateCcw} />
                    恢复上次{practiceMode === "drill" ? "追问" : "作答"}
                  </Button>
                )}
              </div>
            </div>
          </div>
          {rankedPracticeMaterials.length > 0 && onPractice && (
            <details className="practice-launchpad-shelf">
              <summary className="practice-shelf-header">
                <h3>最近的练习资料</h3>
                <span>{Math.min(6, rankedPracticeMaterials.length)} 份</span>
              </summary>
              {practiceDraw.length > 1 && onPractice && !previewVersion && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    const selected = drawMaterial(practiceDraw);
                    onPractice(
                      undefined,
                      practiceMode,
                      selected.materialVersionId,
                    );
                  }}
                >
                  从当前结果随机选一份课件
                </Button>
              )}

              <ul className="practice-shelf-list">
                {rankedPracticeMaterials.slice(0, 6).map((item) => {
                  const courseName = courses.find(
                    (c) => c.courseId === item.courseId,
                  )?.name;
                  const count = questionCounts[item.materialVersionId];
                  const available = availability.count(item.materialVersionId);
                  const noText = item.sourceReady === "none";
                  const textOnly =
                    item.sourceReady === "page_text" ||
                    item.sourceReady === "empty_questions";
                  const fallback = drill && available === 0;
                  const entry = noText
                    ? "需要补识别"
                    : textOnly
                      ? "查看原文与讲解"
                      : drill
                        ? available === undefined
                          ? "错题数量待核对"
                          : fallback
                            ? "暂无可追问的错题 · 先练一道题"
                            : available + " 道错题可练"
                        : count
                          ? count + " 道回忆题"
                          : item.sourceReady === "questions"
                            ? "可做回忆题"
                            : "查看资料";
                  return (
                    <li key={item.materialVersionId}>
                      <button
                        type="button"
                        className="practice-shelf-item"
                        disabled={noText || (textOnly && !onMaterial)}
                        onClick={() =>
                          textOnly
                            ? onMaterial?.(
                                item.materialVersionId,
                                item.courseId ?? undefined,
                              )
                            : onPractice(
                                undefined,
                                fallback ? "recall" : practiceMode,
                                item.materialVersionId,
                              )
                        }
                      >
                        <FileTypeEmblem filename={item.filename} size="sm" />
                        <span className="practice-shelf-copy">
                          <strong>{item.displayName ?? item.filename}</strong>
                          <small>
                            {courseName ? `${courseName} · ` : ""}
                            {entry} ·{" "}
                            {new Date(item.committedAt).toLocaleDateString(
                              "zh-CN",
                              {
                                timeZone: "Asia/Shanghai",
                                month: "numeric",
                                day: "numeric",
                              },
                            )}
                          </small>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </section>
      )}
      {presentation === "inline" && (
        <AdminTargetView principal={principal} csrfToken={csrfToken} />
      )}
      {error && <p role="alert">{error}</p>}
      {practiceMaterialVersionId &&
        !libraryReadConfirmed &&
        !libraryError &&
        !library.some(
          (item) => item.materialVersionId === practiceMaterialVersionId,
        ) && (
          <p className="stage2-preparing" role="status">
            <InlinePending>正在准备这份资料…</InlinePending>
          </p>
        )}
      {practiceMaterialVersionId &&
        libraryReadConfirmed &&
        !libraryError &&
        !library.some(
          (item) => item.materialVersionId === practiceMaterialVersionId,
        ) && (
          <div className="stage2-empty-action" data-material-unavailable>
            <p role="alert">这份资料暂不可用或已移入回收站。</p>
            <p>
              可以重新读取资料列表。若刚完成保存，读完后会显示在对应课程下。
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={libraryBusy}
              onClick={() => {
                if (readLocks.current.library) return;
                readLocks.current.library = true;
                setLibraryBusy(true);
                setLibraryRetry((value) => value + 1);
              }}
            >
              <ControlIcon icon={RefreshCw} />
              {libraryBusy ? "正在重新读取资料列表…" : "重新读取资料列表"}
            </Button>
            {onCourseMaterials && (
              <Button
                variant="outline"
                onClick={() => onCourseMaterials(currentCourseId)}
              >
                <ControlIcon icon={FolderOpen} />
                查看课程资料
              </Button>
            )}
          </div>
        )}
      {libraryError && (
        <div>
          <p role="alert">{libraryError}</p>
          <Button
            type="button"
            variant="outline"
            disabled={libraryBusy}
            aria-busy={libraryBusy}
            data-first-practice="prepare-retry"
            onClick={() => {
              if (readLocks.current.library) return;
              readLocks.current.library = true;
              setLibraryBusy(true);
              setLibraryRetry((value) => value + 1);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            {libraryBusy ? "正在重新读取资料…" : "重新读取资料"}
          </Button>
        </div>
      )}
      {presentation !== "courses" && originalFailure}
      <PracticeUploadCard
        description="关闭卡片后，当前文件与上传草稿仍会保留。"
        title={uploadKind === "schedule" ? "上传日程" : "上传资料"}
        serviceNotice={
          modelCheck === "unavailable"
            ? "AI 服务状态暂未确认"
            : mode === "synthetic"
              ? "当前为演示数据"
              : mode === "disabled" && !modelCheck
                ? "AI 草稿服务尚未启用。"
                : undefined
        }
        floating={presentation !== "inline"}
        showTrigger={false}
        open={uploadOpen}
        onOpenChange={onUploadOpenChange}
        id={uploadDialogId}
        canUpload={
          presentation !== "processing" &&
          canUseIntake(principal, "own:uploads:write")
        }
      >
        {onUploadKindChange && (
          <div className="upload-kind" role="group" aria-label="上传内容">
            {(["material", "schedule"] as const).map((kind) => (
              <Button
                type="button"
                key={kind}
                aria-pressed={kind === uploadKind}
                variant={kind === uploadKind ? "default" : "ghost"}
                onClick={() => onUploadKindChange(kind)}
              >
                {kind === "material" ? "上传资料" : "上传日程"}
              </Button>
            ))}
          </div>
        )}
        {uploadKind === "schedule" && (
          <p className="stage2-preview-notice">
            上传包含日程的
            PDF、文档或截图。系统识别其中的安排；无法确认的日期需在处理队列核对，不会凭空补全。
          </p>
        )}
        {presentation === "inline" &&
          mode !== "approved_live" &&
          !modelCheck && (
            <p className="stage2-preview-notice">
              {mode === "synthetic"
                ? "当前为演示数据"
                : "AI 草稿服务尚未启用。上传资料与原件仅供本人使用。"}
            </p>
          )}
        {coursesError && (
          <div>
            <p role="alert">{coursesError}</p>
            <Button
              type="button"
              variant="outline"
              disabled={coursesBusy}
              aria-busy={coursesBusy}
              onClick={() => {
                if (readLocks.current.courses) return;
                readLocks.current.courses = true;
                setCoursesBusy(true);
                setCoursesRetry((value) => value + 1);
              }}
            >
              <ControlIcon icon={RefreshCw} />
              {coursesBusy ? "正在重新读取课程目录…" : "重新读取课程目录"}
            </Button>
          </div>
        )}
        <IntakePanel
          key={uploadKind}
          uploadKind={uploadKind}
          tutorialMode={tutorialMode}
          principal={principal}
          csrfToken={csrfToken}
          exactCourses={courses}
          courseCatalogState={
            coursesError ? "failed" : coursesReady ? "ready" : "loading"
          }
          initialCourseId={
            courses.some((course) => course.courseId === currentCourseId)
              ? currentCourseId
              : undefined
          }
          queueUploads={presentation !== "inline"}
          onUploadStarted={onUploadStarted}
          onQueued={onQueued}
          onPractice={(id) => onPractice?.(undefined, "recall", id)}
          onMaterial={onMaterial}
          onCourseCreated={(course) => {
            setCourses((previous) => [
              ...previous.filter((item) => item.courseId !== course.courseId),
              course,
            ]);
            onCourseCreated?.();
            onChanged();
          }}
          onCommitted={committed}
          onProtectionChange={protectIntake}
        />
      </PracticeUploadCard>
      {presentation === "practice" &&
        practiceMode === "recall" &&
        !practiceSessionId &&
        !practiceMaterialVersionId &&
        !previewVersion &&
        onCourseMaterials && (
          <RecallPreparationState
            onUpload={
              onUploadOpenChange && canUseIntake(principal, "own:uploads:write")
                ? () => onUploadOpenChange(true)
                : undefined
            }
            state={
              libraryError
                ? "failed"
                : libraryReadConfirmed
                  ? "ready"
                  : "loading"
            }
            materialCount={library.length}
            onCourses={() =>
              onCourseMaterials(resolvedPracticeCourse ?? undefined)
            }
          />
        )}
      {presentation === "practice" &&
        practiceMode === "recall" &&
        !practiceSessionId &&
        !practiceRoot &&
        library.length > 0 && (
          <section
            className="practice-material-picker"
            aria-label="选择练习资料"
          >
            {compactRecallSource ? (
              <>
                <details className="practice-source-summary">
                  <DisclosureSummary>
                    <span>
                      当前资料：
                      {previewLibraryItem?.displayName ??
                        previewLibraryItem?.filename}
                    </span>
                    <span className="practice-source-change">更换</span>
                  </DisclosureSummary>
                  <p className="practice-current-course">
                    当前课程：{previewCourseName ?? "未指定课程"}
                  </p>
                  <p className="practice-current-source">
                    <button
                      type="button"
                      onClick={() =>
                        setSourcePanel({
                          source: practiceSourceMaterial,
                          expanded: true,
                        })
                      }
                    >
                      <ControlIcon icon={RefreshCw} />
                      更换
                    </button>
                    <button type="button" onClick={exitPracticeMaterial}>
                      退出当前课件
                    </button>
                  </p>
                </details>
              </>
            ) : (
              <>
                {practiceCoursePicker}
                <label>
                  练习资料
                  <select
                    aria-label="练习资料"
                    value={
                      library.some(
                        (item) => item.materialVersionId === previewVersion,
                      ) &&
                      practiceMaterials.some(
                        (item) => item.materialVersionId === previewVersion,
                      )
                        ? previewVersion
                        : ""
                    }
                    onChange={(event) => {
                      if (!event.target.value) {
                        exitPracticeMaterial();
                        return;
                      }
                      const item = library.find(
                        (item) => item.materialVersionId === event.target.value,
                      );
                      if (item) {
                        if (onPractice)
                          onPractice(
                            undefined,
                            "recall",
                            item.materialVersionId,
                          );
                        else selectMaterial(item);
                      }
                    }}
                  >
                    <option value="" disabled={!previewVersion}>
                      {previewVersion
                        ? "不选择课件"
                        : preferredMaterial
                          ? "选择课件，已按最近可用正文排序"
                          : "选择已上传的课件"}
                    </option>
                    <PracticeMaterialOptions
                      items={rankPracticeMaterials(
                        practiceMaterials.filter(
                          (item) =>
                            item.materialVersionId === previewVersion ||
                            matchingPracticeMaterials.includes(item),
                        ),
                        "recall",
                      )}
                      mode="recall"
                      courses={courses}
                      groupByCourse={practiceCourse === "all"}
                    />
                  </select>
                </label>
                <label>
                  搜索练习资料
                  <input
                    type="search"
                    ref={practiceSearchInput}
                    aria-label="搜索练习资料"
                    value={practiceSearch}
                    onChange={(event) => setPracticeSearch(event.target.value)}
                    placeholder="输入课件名称或文件名"
                  />
                </label>
                {practiceNoMatch}
                {preferredMaterial && onPractice && !previewVersion && (
                  <div className="practice-preferred-source">
                    <p>
                      最近可用资料：
                      {preferredMaterial.displayName ??
                        preferredMaterial.filename}
                    </p>
                    <Button
                      data-preferred-practice-source={
                        preferredMaterial.materialVersionId
                      }
                      onClick={() =>
                        onPractice(
                          undefined,
                          "recall",
                          preferredMaterial.materialVersionId,
                        )
                      }
                    >
                      <ControlIcon icon={BookOpen} />
                      选择题目
                    </Button>
                  </div>
                )}
                {libraryReadConfirmed &&
                  coursesReady &&
                  !coursesError &&
                  !libraryError &&
                  (practiceCourse === "all" ||
                    Boolean(resolvedPracticeCourse)) &&
                  practiceMaterials.length === 0 && (
                    <p className="practice-picker-empty">
                      未在已读取的资料中找到课件，可前往课程资料查看。
                    </p>
                  )}
              </>
            )}
          </section>
        )}
      {(directoryPresentation || presentation !== "home") &&
        (directoryPresentation || library.length > 0) && (
          <section
            id="owned-material-library"
            aria-label="本人已上传课件"
            aria-busy={libraryBusy}
            hidden={!["courses", "inline"].includes(presentation)}
          >
            <div className="material-library-heading">
              <div>
                <h3>资料目录</h3>
                <p role="status" aria-live="polite" aria-atomic="true">
                  {libraryLoaded
                    ? materialQuery
                      ? `找到 ${visibleLibrary.length} / ${scopedLibrary.length} 份资料`
                      : directoryPresentation &&
                          !showAllCourses &&
                          currentCourseId &&
                          visibleLibrary.length === 0
                        ? "这个课程还没有资料"
                        : `${visibleLibrary.length} 份已保存的资料`
                    : libraryError
                      ? "资料数量尚未确认"
                      : "正在读取课程资料…"}
                  {libraryLoaded &&
                    !libraryError &&
                    materialQuery &&
                    visibleLibrary.length === 0 && (
                      <span>。没有匹配的资料。</span>
                    )}
                </p>
              </div>
              {directoryPresentation &&
                onUploadOpenChange &&
                canUseIntake(principal, "own:uploads:write") && (
                  <Button
                    type="button"
                    hidden={
                      libraryLoaded &&
                      !libraryError &&
                      !materialQuery &&
                      !showAllCourses &&
                      Boolean(currentCourseId) &&
                      scopedLibrary.length === 0
                    }
                    data-first-practice="upload"
                    onClick={() => onUploadOpenChange(true)}
                  >
                    <ControlIcon icon={Upload} />
                    上传资料
                  </Button>
                )}
            </div>
            {withdrawals.entries.some(
              (entry) => entry.phase !== "confirmed",
            ) && (
              <div
                className="material-withdrawal-status"
                aria-label="移入回收站进度"
              >
                {withdrawals.entries
                  .filter(
                    (entry) =>
                      entry.phase !== "confirmed" &&
                      (!selectedCourseId ||
                        !library.find(
                          (item) => item.materialVersionId === entry.id,
                        )?.courseId ||
                        library.find(
                          (item) => item.materialVersionId === entry.id,
                        )?.courseId === selectedCourseId),
                  )
                  .map((entry) => (
                    <div key={entry.id} role="status">
                      <span>{entry.message}</span>
                      {entry.phase === "unknown" && (
                        <Button
                          variant="ghost"
                          onClick={() => void withdrawals.retry(entry.id)}
                        >
                          <ControlIcon icon={Trash2} />
                          核对上次移入回收站的操作
                        </Button>
                      )}
                      {entry.phase === "failed" && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            const item = library.find(
                              (material) =>
                                material.materialVersionId === entry.id,
                            );
                            if (item) {
                              setActionMaterial(item);
                              onMaterial?.(
                                item.materialVersionId,
                                item.courseId ?? undefined,
                              );
                            }
                          }}
                        >
                          <ControlIcon icon={RefreshCw} />
                          重新操作
                        </Button>
                      )}
                    </div>
                  ))}
              </div>
            )}
            {directoryPresentation && (
              <details
                className="material-directory-filters"
                ref={initializeDirectoryFilters}
              >
                <DisclosureSummary>
                  搜索与筛选
                  {materialSearch || showAllCourses ? " · 已筛选" : ""}
                </DisclosureSummary>
                <div className="material-directory-toolbar">
                  <label className="material-directory-search">
                    <Search size={17} aria-hidden="true" />
                    <input
                      type="search"
                      ref={directorySearch}
                      aria-label="搜索资料"
                      placeholder="查找文件名或资料名称"
                      maxLength={100}
                      value={materialSearch}
                      disabled={!libraryLoaded || batchLocked || trashLocked}
                      onChange={(event) => {
                        setPreviousSearch(null);
                        setMaterialSearch(event.target.value);
                      }}
                    />
                  </label>
                  {materialSearch && (
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={batchLocked || trashLocked}
                      onClick={clearDirectorySearch}
                    >
                      <ControlIcon icon={FilterX} />
                      清除搜索
                    </Button>
                  )}
                  <label className="material-library-scope">
                    资料课程范围
                    <select
                      disabled={batchLocked || trashLocked}
                      value={showAllCourses ? "all" : "current"}
                      onChange={(event) =>
                        setLibraryFilter({
                          course: libraryCourseScope,
                          all: event.target.value === "all",
                        })
                      }
                    >
                      <option value="current">当前课程</option>
                      <option value="all">全部课程</option>
                    </select>
                  </label>
                </div>
              </details>
            )}
            {!libraryLoaded && !libraryError && (
              <p role="status">正在读取资料…</p>
            )}
            {previousSearch?.course === libraryCourseScope &&
              !materialQuery && (
                <div className="stage2-empty-action">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={batchLocked || trashLocked}
                    onClick={() => {
                      setMaterialSearch(previousSearch.query);
                      setPagination(previousSearch.page);
                      setPreviousSearch(null);
                    }}
                  >
                    恢复上次搜索
                  </Button>
                </div>
              )}
            {libraryLoaded &&
              !libraryError &&
              materialQuery &&
              visibleLibrary.length === 0 && (
                <div className="stage2-empty-action">
                  <Button
                    variant="outline"
                    disabled={batchLocked || trashLocked}
                    onClick={clearDirectorySearch}
                  >
                    <ControlIcon icon={FilterX} />
                    清除搜索
                  </Button>
                </div>
              )}
            {libraryLoaded &&
              !libraryError &&
              !materialQuery &&
              visibleLibrary.length === 0 &&
              !(
                directoryPresentation &&
                !showAllCourses &&
                currentCourseId &&
                scopedLibrary.length === 0
              ) && (
                <p>
                  {directoryPresentation && !showAllCourses
                    ? currentCourseId
                      ? "这个课程还没有资料"
                      : "请选择课程以查看对应资料，或切换至全部课程。"
                    : "暂无已上传课件。"}
                </p>
              )}
            {directoryPresentation &&
              libraryLoaded &&
              !libraryError &&
              !materialQuery &&
              !showAllCourses &&
              currentCourseId &&
              scopedLibrary.length === 0 && (
                <div className="stage2-empty-action material-directory-empty">
                  {onUploadOpenChange &&
                    canUseIntake(principal, "own:uploads:write") && (
                      <Button
                        type="button"
                        data-first-practice="upload"
                        onClick={() => onUploadOpenChange(true)}
                      >
                        <ControlIcon icon={Upload} />
                        上传资料
                      </Button>
                    )}
                  <p className="intake-help">
                    上传课件或笔记，保存后即可开始练习。
                  </p>
                </div>
              )}
            {directoryPresentation &&
              !showAllCourses &&
              libraryLoaded &&
              library.some((item) => !item.courseId) && (
                <p>部分资料的课程归属尚未确认，可切换“全部课程”查看。</p>
              )}
            {libraryError && libraryLoaded && (
              <p>以下是上次成功读取的资料；最新列表尚未确认。</p>
            )}
            {directoryPresentation &&
            directoryLifecycleMounted &&
            canUseMaterialLifecycle(principal) &&
            principal.kind === "account" ? (
              <MaterialBatchList
                accountId={principal.accountId}
                csrfToken={csrfToken}
                action="withdraw"
                temporaryHiddenIds={
                  new Set(
                    withdrawals.entries
                      .filter(
                        (entry) =>
                          entry.phase === "sending" ||
                          entry.phase === "unknown",
                      )
                      .map((entry) => entry.id),
                  )
                }
                active={presentation === "courses"}
                selectionRows={visibleLibrary.map((item) => ({
                  materialVersionId: item.materialVersionId,
                  name: item.displayName ?? item.filename,
                }))}
                rows={pagedLibrary.map((item) => ({
                  materialVersionId: item.materialVersionId,
                  name: item.displayName ?? item.filename,
                }))}
                selectionScope={JSON.stringify([
                  "courses",
                  libraryCourseScope,
                  showAllCourses,
                  materialQuery,
                ])}
                disabled={!libraryLoaded || !!libraryError || trashLocked}
                retryDisabled={trashLocked}
                className="material-library-list"
                onLockChange={setBatchLocked}
                onProtectionChange={protectMaterials}
                getWithdrawWarning={getWithdrawWarning}
                onBeforeWithdraw={async () => true}
                onReconciled={reconcileLifecycle}
                onResult={({ receipt, lifecycle }) => {
                  if (lifecycle.state === "withdrawn") {
                    setLibrary((items) =>
                      items.filter(
                        (item) =>
                          item.materialVersionId !==
                          lifecycle.materialVersionId,
                      ),
                    );
                    if (lifecycle.materialVersionId === previewVersion)
                      markWithdrawn(lifecycle.materialVersionId);
                  }
                  reconcileLifecycle(lifecycle);
                  setLibraryRevision((value) => value + 1);
                  if (receipt.action === "withdraw") onChanged();
                }}
              >
                {(row, locked) => {
                  const item = pagedLibrary.find(
                    (item) => item.materialVersionId === row.materialVersionId,
                  )!;
                  const launch = practiceLaunchState(item, learningEnabled);
                  const confirmed = questionCounts[item.materialVersionId];
                  const practiceLabel =
                    launch.ready && confirmed ? `练习 ${confirmed} 题` : "练习";
                  return (
                    <div className="material-directory-row-actions">
                      <button
                        type="button"
                        disabled={locked}
                        aria-label={item.displayName ?? item.filename}
                        data-guide-material={
                          launch.ready ? undefined : item.materialVersionId
                        }
                        aria-haspopup="dialog"
                        onClick={() =>
                          onMaterial
                            ? onMaterial(
                                item.materialVersionId,
                                currentCourseId,
                              )
                            : setActionMaterial(item)
                        }
                      >
                        <MaterialDirectoryLabel
                          item={item}
                          count={questionCounts[item.materialVersionId]}
                        />
                      </button>
                      {item.originalId && (
                        <a
                          className="material-direct-open"
                          href={
                            locked
                              ? undefined
                              : "/api/local/v2/materials/original?originalId=" +
                                encodeURIComponent(item.originalId)
                          }
                          aria-disabled={locked || undefined}
                          aria-label={`打开资料：${item.displayName ?? item.filename}（新标签页）`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <FileText size={16} aria-hidden="true" />
                          打开资料
                        </a>
                      )}
                      {learningEnabled &&
                        onPractice &&
                        canUsePrivateLearning(principal) && (
                          <Button
                            data-guide-material={
                              launch.ready ? item.materialVersionId : undefined
                            }
                            className="material-direct-practice"
                            disabled={locked || !launch.ready}
                            title={launch.reason}
                            onClick={() =>
                              onPractice(
                                undefined,
                                "recall",
                                item.materialVersionId,
                                false,
                                item.courseId ?? undefined,
                              )
                            }
                            aria-label={
                              launch.ready
                                ? `${practiceLabel}：${item.displayName ?? item.filename}`
                                : `练习本资料不可用：${launch.reason}`
                            }
                          >
                            <ControlIcon icon={BookOpen} />
                            {practiceLabel}
                          </Button>
                        )}
                    </div>
                  );
                }}
              </MaterialBatchList>
            ) : (
              <ul className="material-library-list">
                {pagedLibrary.map((item) => (
                  <li key={item.materialVersionId}>
                    <button
                      type="button"
                      aria-label={item.displayName ?? item.filename}
                      aria-haspopup="dialog"
                      onClick={() =>
                        directoryPresentation
                          ? onMaterial
                            ? onMaterial(
                                item.materialVersionId,
                                currentCourseId,
                              )
                            : setActionMaterial(item)
                          : selectMaterial(item)
                      }
                    >
                      <ControlIcon icon={FileText} />
                      <MaterialDirectoryLabel
                        item={item}
                        count={questionCounts[item.materialVersionId]}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <nav
              className="material-pagination"
              aria-label="资料分页"
              hidden={pageCount <= 1}
            >
              <span>
                每页 10 份 · 共 {visibleLibrary.length} 份 · 第 {materialPage} /{" "}
                {pageCount} 页
              </span>
              <div>
                <Button
                  variant="outline"
                  disabled={batchLocked || trashLocked || materialPage <= 1}
                  onClick={() =>
                    setPagination({
                      scope: libraryPageScope,
                      all: showAllCourses,
                      page: materialPage - 1,
                    })
                  }
                >
                  <ControlIcon icon={ChevronLeft} />
                  上一页
                </Button>
                {[
                  { key: "desktop", radius: 2 },
                  { key: "mobile", radius: 0 },
                ].map(({ key, radius }) => (
                  <span
                    className={`material-pagination-pages material-pagination-${key}`}
                    key={key}
                  >
                    {Array.from({ length: pageCount }, (_, index) => index + 1)
                      .filter(
                        (page) =>
                          pageCount <= 3 ||
                          page === 1 ||
                          page === pageCount ||
                          Math.abs(page - materialPage) <= radius,
                      )
                      .map((page, index, pages) => (
                        <span key={page}>
                          {index > 0 && page - pages[index - 1] > 1 && (
                            <span
                              className="material-pagination-gap"
                              aria-hidden="true"
                            >
                              …
                            </span>
                          )}
                          <Button
                            variant={
                              page === materialPage ? "default" : "outline"
                            }
                            disabled={batchLocked || trashLocked}
                            aria-label={`第 ${page} 页`}
                            aria-current={
                              page === materialPage ? "page" : undefined
                            }
                            onClick={() =>
                              setPagination({
                                scope: libraryPageScope,
                                all: showAllCourses,
                                page,
                              })
                            }
                          >
                            <ControlIcon icon={FileText} />
                            {page}
                          </Button>
                        </span>
                      ))}
                  </span>
                ))}
                <Button
                  variant="outline"
                  disabled={
                    batchLocked || trashLocked || materialPage >= pageCount
                  }
                  onClick={() =>
                    setPagination({
                      scope: libraryPageScope,
                      all: showAllCourses,
                      page: materialPage + 1,
                    })
                  }
                >
                  <ControlIcon icon={ChevronRight} />
                  下一页
                </Button>
              </div>
            </nav>
            {directoryPresentation && directoryLifecycleMounted && (
              <details ref={recyclePanel} className="material-legacy-entry">
                <DisclosureSummary>
                  资料回收站（{trashCount}）
                </DisclosureSummary>
                <MaterialLifecyclePanel
                  onTrashCountChange={setTrashCount}
                  principal={principal}
                  csrfToken={csrfToken}
                  externallyLocked={batchLocked}
                  active={presentation === "courses"}
                  onBusyChange={setTrashLocked}
                  onProtectionChange={protectMaterials}
                  onReconciled={reconcileLifecycle}
                  getWithdrawWarning={getWithdrawWarning}
                  onBeforeWithdraw={async () => true}
                  onChange={() => {
                    setLibraryRevision((value) => value + 1);
                    onChanged();
                  }}
                />
              </details>
            )}
          </section>
        )}
      {presentation === "courses" &&
        actionMaterial &&
        ((!onMaterial && !practiceMaterialVersionId) ||
          actionMaterial.materialVersionId === practiceMaterialVersionId) &&
        (showAllCourses ||
          actionMaterial.courseId === selectedCourseId ||
          actionMaterial.materialVersionId === practiceMaterialVersionId) && (
          <MaterialActionsCard
            originalFailure={originalFailure}
            key={actionMaterial.materialVersionId}
            questionCount={questionCounts[actionMaterial.materialVersionId]}
            onQuestionsReady={rememberQuestions}
            material={
              library.find(
                (item) =>
                  item.materialVersionId === actionMaterial.materialVersionId,
              ) ?? actionMaterial
            }
            courseName={
              courses.find(
                (course) => course.courseId === actionMaterial.courseId,
              )?.name
            }
            principal={principal}
            csrfToken={csrfToken}
            learningEnabled={learningEnabled}
            lifecycleEnabled={materialLifecycleEnabled}
            mode={learningMode}
            onClose={() => {
              setActionMaterial(null);
              onMaterialClose?.(actionMaterial.materialVersionId);
            }}
            onPractice={onPractice}
            onFollowup={onFollowup}
            onMastery={onMastery}
            onUnderstandingRecord={onUnderstandingRecord}
            onChanged={onChanged}
            getWithdrawWarning={getWithdrawWarning}
            onBeforeWithdraw={async () => true}
            onWithdraw={(view) => {
              withdrawalPages.current.set(view.materialVersionId, {
                scope: libraryPageScope,
                all: showAllCourses,
                page: materialPage,
                afterPage: Math.min(
                  materialPage,
                  Math.max(1, Math.ceil((visibleLibrary.length - 1) / 10)),
                ),
              });
              const request = withdrawals.withdraw(view);
              setActionMaterial(null);
              return request;
            }}
            onProtectionChange={protectMaterials}
            onMaterialChange={({ materialVersionId, action }) => {
              if (action === "withdraw") {
                setLibrary((items) =>
                  items.filter(
                    (item) => item.materialVersionId !== materialVersionId,
                  ),
                );
                if (materialVersionId === previewVersion)
                  markWithdrawn(materialVersionId);
              }
              setLibraryRevision((value) => value + 1);
            }}
          />
        )}
      {/* Preserve pending work in memory while hiding another course's details. */}
      <div hidden={!previewInCourse || !active}>
        {selectedMaterial && (presentation === "inline" || nameEditing) && (
          <section aria-label="当前资料" hidden={presentation !== "inline"}>
            <h3>{selectedMaterial.displayName ?? selectedMaterial.filename}</h3>
            <MaterialNameEditor
              materialVersionId={selectedMaterial.materialVersionId}
              csrfToken={csrfToken}
              scopeKey={queryAccountId}
              disabled={nameLifecycleBusy}
              onProtectionChange={(active, contents) => {
                setNameEditing(active);
                protectMaterials(active, contents);
              }}
            />
            {unavailablePreview === selectedMaterial.materialVersionId ? (
              <p role="alert">
                {withdrawnPreview === selectedMaterial.materialVersionId
                  ? "此版本已移入回收站，本页作答仍保留。离开前请处理未保存的内容。"
                  : "此资料暂不在本人列表中，原件与题目暂不可用。本页作答仍保留，请先核对资料状态。"}
              </p>
            ) : (
              <MaterialPreview
                scopeKey={`${courseScope}:${libraryRevision}:${questionRevision}`}
                materialVersionId={selectedMaterial.materialVersionId}
                csrfToken={csrfToken}
                personalOriginal={currentOriginal}
                isOwned={true}
              />
            )}
          </section>
        )}
        {receipt && (
          <section
            className="stage2-receipt"
            aria-label="资料保存结果"
            hidden={presentation === "practice"}
          >
            <h3>已保存</h3>
            {withdrawnPreview === receipt.materialVersionId ? (
              <p role="alert">
                此版本已移入回收站，本页作答仍保留。离开前请处理未保存的内容。
              </p>
            ) : (
              <MaterialPreview
                scopeKey={`${courseScope}:${libraryRevision}:${questionRevision}`}
                materialVersionId={receipt.materialVersionId}
                csrfToken={csrfToken}
                personalOriginal={currentOriginal}
                isOwned={true}
              />
            )}
            <p>已保存 {receipt.taskIds.length} 项本人待办。</p>
            <ul>
              {tasks.map((task) => (
                <li key={task.id}>{task.title}</li>
              ))}
            </ul>
          </section>
        )}
        {learningEnabled &&
          previewVersion &&
          presentation !== "courses" &&
          !practiceSessionId &&
          (presentation !== "practice" || practiceMode === "recall") && (
            <header className="material-learning-heading">
              <h2>
                {learningPurpose === "practice" ? "练习准备" : "资料讲解"}
              </h2>
              {selectedMaterial &&
                presentation === "practice" &&
                !compactRecallSource && (
                  <p>
                    {selectedMaterial.displayName ?? selectedMaterial.filename}
                  </p>
                )}
              <Button
                variant="ghost"
                onClick={() =>
                  chooseLearningPurpose(
                    learningPurpose === "practice"
                      ? "understanding"
                      : "practice",
                  )
                }
              >
                <ControlIcon
                  icon={
                    learningPurpose === "practice"
                      ? MessageCircleQuestion
                      : ArrowLeft
                  }
                />
                {learningPurpose === "practice"
                  ? "帮我理解 · 问 AI"
                  : "返回练习准备"}
              </Button>
            </header>
          )}
        {learningEnabled &&
          presentation !== "courses" &&
          (presentation !== "practice" || practiceMode === "recall") &&
          previewVersion &&
          previewVersion !== unavailablePreview &&
          principal.kind === "account" &&
          principal.capabilities.includes("own:uploads:write") && (
            <div
              hidden={
                learningPurpose !== "practice" || Boolean(practiceSessionId)
              }
            >
              <QuestionRegeneration
                key={previewVersion}
                accountId={principal.accountId}
                csrfToken={csrfToken}
                materialVersionId={previewVersion}
                deferInitialRead={Boolean(practiceSessionId)}
                initialRevision={questionRevision}
                initialQuestionReader={initialQuestionReader}
                pageText={currentOriginal?.pageText}
                onControl={setQuestionPreparationControl}
                onQuestionsRead={(count) =>
                  rememberQuestions(previewVersion, count)
                }
                onReady={(count) => {
                  if (count) rememberQuestions(previewVersion, count);
                  setQuestionRevision((value) => value + 1);
                }}
                onMaterial={
                  onMaterial
                    ? () => onMaterial(previewVersion, currentCourseId)
                    : undefined
                }
              />
            </div>
          )}
        {learningEnabled &&
          (presentation !== "courses" ||
            selectedMaterial !== null ||
            Boolean(recallTarget)) && (
            <div
              hidden={
                learningPurpose !== "practice" ||
                (presentation !== "inline" &&
                  (presentation !== "practice" || practiceMode !== "recall"))
              }
            >
              <PrivateLearningPanel
                tasks={reviewTasks}
                preparationManaged={
                  principal.kind === "account" &&
                  principal.capabilities.includes("own:uploads:write")
                }
                principal={principal}
                csrfToken={csrfToken}
                materialVersionId={recallMaterial}
                ownerIdentity={recallTarget?.ownerIdentity}
                mode={learningMode}
                presentation={presentation === "inline" ? "inline" : "practice"}
                pentry={pentry}
                practiceSessionId={recallSession}
                reviewStartBasis={reviewStartBasis}
                onNextReview={onNextReview}
                practiceRequestId={
                  publicRecallTarget
                    ? practiceRequestId
                    : recallTarget?.requestId
                }
                onPrepareQuestions={prepareQuestions}
                onMaterial={
                  onMaterial
                    ? (mid) => onMaterial(mid, currentCourseId)
                    : undefined
                }
                onSessionOpen={onPracticeSessionOpen}
                onSessionReady={rememberRecallSession}
                atRecallRoot={
                  active &&
                  practiceRoot &&
                  practiceMode === "recall" &&
                  (practiceCourseId ?? "all") === "all" &&
                  !followupEntryLocked &&
                  learningPurpose === "practice"
                }
                onFollowup={onFollowup}
                onSessionClose={onPracticeSessionClose}
                onReviewTaskChanged={onReviewTaskChanged}
                onViewReport={openVisiblePracticeReport}
                suspended={
                  !active ||
                  practiceRoot ||
                  reportOpen ||
                  learningPurpose !== "practice" ||
                  (presentation === "practice" && practiceMode !== "recall")
                }
                initialRevision={questionRevision}
                initialQuestionReader={initialQuestionReader}
                withdrawnMaterialVersionId={unavailablePreview ?? undefined}
                onProtectionChange={protectLearning}
              />
            </div>
          )}
        {learningEnabled && presentation !== "courses" && previewVersion && (
          <div
            hidden={
              unavailablePreview === previewVersion ||
              learningPurpose !== "understanding"
            }
          >
            <MaterialUnderstanding
              embedded
              initialOpen={learningPurpose === "understanding"}
              principal={principal}
              csrfToken={csrfToken}
              materialVersionId={previewVersion}
              materialName={
                selectedMaterial?.displayName ?? selectedMaterial?.filename
              }
              originalId={currentOriginal?.originalId}
              mode={learningMode}
              onViewRecord={onUnderstandingRecord}
              onPrepareQuestions={prepareQuestions}
              onProtectionChange={protectUnderstanding}
            />
          </div>
        )}
        {((learningEnabled &&
          (presentation !== "courses" ||
            selectedMaterial !== null ||
            Boolean(drillTarget))) ||
          (followupEntryLocked &&
            presentation === "practice" &&
            practiceMode === "drill" &&
            !practiceRoot)) && (
          <div hidden={presentation !== "practice" || practiceMode !== "drill"}>
            <NativeFollowupPanel
              onBack={onFollowupBack}
              backLabel={followupBackLabel}
              principal={principal}
              csrfToken={csrfToken}
              mode={learningMode}
              active={
                followupEntryLocked
                  ? Boolean(active) &&
                    presentation === "practice" &&
                    practiceMode === "drill" &&
                    !reportOpen
                  : active &&
                    !practiceRoot &&
                    presentation === "practice" &&
                    practiceMode === "drill" &&
                    !reportOpen
              }
              materialVersionId={
                publicDrillTarget
                  ? practiceMaterialVersionId
                  : drillTarget?.materialId
              }
              practiceSessionId={drillSession}
              startFromReport={startFromReport}
              practiceRequestId={
                publicDrillTarget ? practiceRequestId : drillTarget?.requestId
              }
              invalidFollowupTarget={
                publicDrillTarget ? invalidFollowupTarget : drillTarget?.invalid
              }
              followupBasis={
                !drillSession
                  ? publicDrillTarget
                    ? followupBasis
                    : drillTarget?.basis
                  : undefined
              }
              onOriginal={
                onViewReport &&
                ((basis) =>
                  onViewReport(basis.sessionId, undefined, basis.answerId))
              }
              materialName={(id) => {
                const item = presentLibrary.find(
                  (m) => m.materialVersionId === id,
                );
                if (!item) return undefined;
                const course = courses.find(
                  (c) => c.courseId === item.courseId,
                )?.name;
                return [course, item.displayName ?? item.filename]
                  .filter(Boolean)
                  .join(" · ");
              }}
              onSessionOpen={(id, advance) => {
                setRetainedPractice((previous) =>
                  previous.drill?.sessionId === id
                    ? previous
                    : {
                        ...previous,
                        drill: {
                          ...(previous.drill ?? {
                            requestId: practiceRequestId,
                          }),
                          sessionId: id,
                        },
                      },
                );
                if (
                  !rootPresentation.current.practiceRoot &&
                  rootPresentation.current.active &&
                  rootPresentation.current.presentation === "practice" &&
                  rootPresentation.current.mode === "drill"
                ) {
                  if (advance && onPractice)
                    onPractice(id, "drill", practiceMaterialVersionId);
                  else onPracticeSessionOpen?.(id, "drill");
                }
              }}
              onSessionClose={onPracticeSessionClose}
              onProtectionChange={protectFollowup}
            />
          </div>
        )}
        {materialLifecycleEnabled && presentation !== "courses" && (
          <MaterialLifecyclePanel
            principal={principal}
            csrfToken={csrfToken}
            materialVersionId={previewVersion}
            materialName={
              selectedMaterial?.displayName ?? selectedMaterial?.filename
            }
            externallyLocked={nameEditing}
            onBusyChange={setNameLifecycleBusy}
            onWithdraw={(view) => withdrawals.withdraw(view)}
            onProtectionChange={protectMaterials}
            onReconciled={reconcileLifecycle}
            getWithdrawWarning={getWithdrawWarning}
            onBeforeWithdraw={async (versionId) => {
              if (versionId !== previewVersion) return true;
              withdrawalConsent.current = {
                materialVersionId: versionId,
                practiceVersion: practiceVersion.current,
              };
              return true;
            }}
            onChange={({ action, materialVersionId: savedVersion }) => {
              setLibraryRevision((value) => value + 1);
              if (action === "withdraw" && savedVersion === previewVersion) {
                markWithdrawn(savedVersion);
                const consent = withdrawalConsent.current;
                if (
                  (consent?.materialVersionId === savedVersion &&
                    consent.practiceVersion === practiceVersion.current) ||
                  confirmLearningDiscard()
                )
                  clearPreview();
                withdrawalConsent.current = null;
              }
              if (action === "restore" && savedVersion === withdrawnPreview)
                setWithdrawnPreview(null);
              onChanged();
            }}
          />
        )}
      </div>
      {presentation === "inline" &&
        principal.kind === "account" &&
        principal.capabilities.includes("business:body:read") && (
          <ConnectedAdminBodyView
            enabled={principal.capabilities.includes("business:body:read")}
            accessKey={`${principal.accountId}:${principal.grantRevision}`}
            csrfToken={csrfToken}
          />
        )}
    </section>
  );
}
