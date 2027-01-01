"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { ModelProviderName } from "../../components/model-provider-name";
import { UploadFilePicker } from "./UploadFilePicker";
import { ReviewReasons } from "./ReviewReasons";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";
import { useFirstPracticePublisher } from "../account/first-practice-state";
import { intakeReviewReasons } from "../../lib/intake/review";
import { intakeScreenshotNotice } from "../../lib/intake/coverage";
import { intakeCollectionHeadline } from "../../lib/intake/queue-presentation";
import { describeIntakeFailure } from "../../lib/intake/failure-diagnostic";
import { createPortal } from "react-dom";
import { ArchivedIntakeDetails } from "./ArchivedIntakeDetails";
import { PdfAnnotations } from "../materials/PdfAnnotations";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { ActionPendingLabel } from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import {
  Archive,
  BookOpen,
  Check,
  ClipboardCheck,
  FileText,
  List,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  CONTRACT_VERSION,
  uuid,
  type AiDraft,
  type Classification,
  type ConfirmationReceipt,
  type CourseIdentity,
  type IntakeStatus,
  type TaskDraft,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  canUseIntake,
  createIntakeClient,
  IntakeClientError,
  IntakeSession,
  ForegroundIntakeChain,
  type IntakeClient,
} from "../../lib/intake/client";
import "./intake.css";
import { CourseCreator } from "./CourseCreator";
import {
  RetainedEdits,
  IntakeTechnicalDetails,
  terms,
  typeLabels,
  taskKinds,
} from "./IntakeDetails";
import { TaskDeadlineEditor } from "./TaskDeadlineEditor";
import { deadlineFields, deadlineValue } from "../../lib/intake/deadline-input";
import {
  pendingAcceptance,
  retainAcceptance,
  clearAcceptance,
} from "../../lib/intake/background-acceptance";
import { preparePdfUploadOrOriginal } from "../../lib/intake/pdf-upload";
import { requiresLargeUpload } from "../../lib/intake/upload-limits";
import { uploadErrorMessage } from "../../lib/intake/upload-error";

export type IntakePanelProps = {
  uploadKind?: "schedule" | "material";
  /** Set only for an active tutorial's new material-upload step. */
  tutorialMode?: boolean;
  compactReview?: boolean;
  initialCourseId?: string;
  storedSummary?: {
    accountId: string;
    intakeId: string;
    filename: string;
    courseId: string;
    courseName: string;
    state: string;
    generateExercises?: boolean;
    parseProgress?: { parsedPages: number; totalPages: number };
  };
  initialStatus?: { accountId: string; value: IntakeStatus };
  readStoredStatus?: () =>
    { accountId: string; value: IntakeStatus } | undefined;
  retainedSession?: { accountId: string; value: IntakeSession };
  onStoredStatus?: (status: IntakeStatus) => void;
  onRemove?: () => void;
  principal: TrustedPrincipal | null;
  exactCourses: readonly CourseIdentity[];
  courseCatalogState?: "loading" | "failed" | "ready";
  intakeId?: string | null;
  csrfToken?: string;
  client?: IntakeClient;
  onIntakeIdChange?: (intakeId: string) => void;
  onCommitted?: (receipt: ConfirmationReceipt) => void;
  recoveryOnly?: boolean;
  preserveExistingDraft?: boolean;
  reviewCourseId?: string;
  onStatusChanged?: () => void;
  onDismiss?: () => void;
  onRecordState?: (state: IntakeStatus["state"]) => void;
  actionsContainer?: HTMLElement | null;
  onCourseCreated?: (course: CourseIdentity) => void;
  queueUploads?: boolean;
  onUploadStarted?: (reference: string) => void;
  onQueued?: (intakeId: string) => void;
  onPractice?: (materialVersionId: string) => void;
  onMaterial?: (materialVersionId: string, courseId?: string) => void;
  onProtectionChange?: (
    protectedContents: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
};

const stateLabels: Record<IntakeStatus["state"], string> = {
  staged: "文件已暂存",
  validating: "正在验证文件",
  parsing: "正在读取文件",
  awaiting_confirmation: "等待你确认",
  committed: "已保存到课程",
  failed: "处理失败",
  cancelled: "已取消",
  reclaim_pending: "暂存已过期",
  reclaimed: "暂存已过期",
};
const errors: Record<string, string> = {
  AUTH_REQUIRED: "请重新登录后再操作。",
  FORBIDDEN: "当前账号没有这项操作权限。",
  NOT_FOUND: "无法读取此上传。",
  INVALID_INPUT: "请核对文件格式、分类和所选任务的截止时间。",
  PDF_PASSWORD_REQUIRED:
    "PDF 需要密码才能读取。请先在本机解锁，再选择解锁后的文件上传。",
  REVISION_CONFLICT: "上传状态已变化。你的编辑仍在，请读取最新状态后重新核对。",
  IDEMPOTENCY_CONFLICT:
    "本次操作与已有记录不一致。你的编辑仍在，请读取最新状态后重新核对。",
  UNSAFE_OUTPUT:
    "AI 没能生成可用的整理结果。无需重新上传文件。",
  MODEL_DISABLED: "自动整理暂未启用。可以人工确认资料分类，不添加待办。",
  USAGE_LIMIT: "AI 暂时无法处理。原件和草稿已保留，请稍后查看进度。",
  RECLAIMED: "文件已过保留期，请重新选择文件上传。",
  UNAVAILABLE: "服务暂时不可用，请稍后重试。",
  NETWORK_ERROR: "连接中断，暂时无法确认操作是否成功。请留在本页重试。",
  INVALID_RESPONSE: "暂时无法确认操作是否成功。请留在本页，重试刚才的操作。",
  UPLOAD_REQUIRED: "请先完成该版本的文件上传。",
};
const safeError = (error: unknown) =>
  error instanceof IntakeClientError
    ? error
    : new IntakeClientError("UNAVAILABLE");

// The host owns identity resolution and route assembly. A changed identity or
// intake remounts the private memory state rather than reusing another account's
// draft. This component never grants server permissions.
export function IntakePanel(props: IntakePanelProps) {
  const principal = props.principal;
  const identity =
    principal?.kind === "account"
      ? principal.accountId + ":" + principal.grantRevision
      : (principal?.kind ?? "unauthenticated");
  const [freshUpload, setFreshUpload] = useState({ identity: "", sequence: 0 });
  const sequence = freshUpload.identity === identity ? freshUpload.sequence : 0;
  return (
    <OwnedIntakePanel
      key={identity + ":" + (props.intakeId ?? "new") + ":" + sequence}
      {...props}
      focusUpload={sequence > 0}
      onStartNew={
        props.intakeId
          ? undefined
          : () => setFreshUpload({ identity, sequence: sequence + 1 })
      }
    />
  );
}

function OwnedIntakePanel({
  uploadKind = "material",
  tutorialMode = false,
  compactReview = false,
  initialCourseId,
  storedSummary,
  initialStatus,
  readStoredStatus,
  retainedSession,
  onStoredStatus,
  onRemove,
  principal,
  exactCourses: providedCourses,
  courseCatalogState = "ready",
  intakeId,
  csrfToken,
  client: providedClient,
  onIntakeIdChange,
  onCommitted,
  recoveryOnly = false,
  preserveExistingDraft = false,
  reviewCourseId,
  onStatusChanged,
  onDismiss,
  onRecordState,
  actionsContainer,
  onCourseCreated,
  queueUploads = false,
  onUploadStarted,
  onQueued,
  onPractice,
  onMaterial,
  onProtectionChange,
  onStartNew,
  focusUpload,
}: IntakePanelProps & { onStartNew?: () => void; focusUpload?: boolean }) {
  const accountId =
    principal?.kind === "account" &&
    uuid.safeParse(principal.accountId).success &&
    principal.dataOwner === principal.accountId
      ? principal.accountId
      : undefined;
  const publishFirstPractice = useFirstPracticePublisher();
  const background = useBackgroundIntakeUploads();
  const canUpload = canUseIntake(principal, "own:uploads:write");
  const canConfirm = canUseIntake(principal, "own:intake:confirm");
  const client = useMemo(
    () => providedClient ?? createIntakeClient({ csrfToken, accountId }),
    [providedClient, csrfToken, accountId],
  );
  const [createdCourses, setCreatedCourses] = useState<
    readonly CourseIdentity[]
  >([]);
  const exactCourses = useMemo(
    () => [
      ...providedCourses,
      ...createdCourses.filter(
        (course) =>
          !providedCourses.some(
            (existing) => existing.courseId === course.courseId,
          ),
      ),
    ],
    [providedCourses, createdCourses],
  );
  const uploadFormId = useId();
  const submitUpload = useRef<HTMLButtonElement>(null);
  const [selectedCourseId, setSelectedCourseId] = useState<string | undefined>(
    undefined,
  );
  const [courseChoiceTouched, setCourseChoiceTouched] = useState(false);
  const [newCourse, setNewCourse] = useState(false);
  const [courseChooserOpen, setCourseChooserOpen] = useState(false);
  // OwnedIntakePanel remounts on account / grant changes. Never persist this list.
  const [recentCourses, setRecentCourses] = useState<string[]>([]);
  const [courseQuery, setCourseQuery] = useState("");
  const courseSearch = useRef<HTMLInputElement>(null);
  function rememberCourse(id: string) {
    setRecentCourses((previous) =>
      [id, ...previous.filter((item) => item !== id)].slice(0, 3),
    );
    setCourseQuery("");
  }
  const [backgroundUploadId, setBackgroundUploadId] = useState<string | null>(
    null,
  );
  const [courseDraft, setCourseDraft] = useState("");
  const trackCourseDraft = useCallback((content: string) => {
    setCourseDraft(content);
    if (content) {
      setNewCourse(true);
      setSelectedCourseId("");
      setCourseChoiceTouched(true);
    }
  }, []);
  // Drop local creation acknowledgments as soon as the trusted catalog owns
  // them, so a later catalog removal cannot revive a deleted course.
  const unacknowledgedCourses = createdCourses.filter(
    (course) =>
      !providedCourses.some((item) => item.courseId === course.courseId),
  );
  if (unacknowledgedCourses.length !== createdCourses.length)
    setCreatedCourses(unacknowledgedCourses);
  const knownSummary =
    storedSummary &&
    accountId &&
    storedSummary.accountId === accountId &&
    storedSummary.intakeId === intakeId
      ? storedSummary
      : null;

  const [session] = useState(() => {
    if (
      retainedSession &&
      accountId &&
      retainedSession.accountId === accountId &&
      retainedSession.value.current?.intakeId === intakeId
    )
      return retainedSession.value;
    const next = new IntakeSession(client, {
      courses: exactCourses,
      accountId,
      fallbackFilename: knownSummary?.filename,
    });
    const stored = initialStatus ?? readStoredStatus?.();
    if (
      stored &&
      accountId &&
      stored.accountId === accountId &&
      stored.value.intakeId === intakeId
    ) {
      try {
        next.applyStatus(stored.value);
      } catch {
        /* Ignore a stale or invalid read snapshot. */
      }
    }
    return next;
  });
  const [, render] = useState(0);
  const [actionBusy, setBusy] = useState(false);
  const [backgroundNotice, setBackgroundNotice] = useState("");
  const [backgroundPhase, setBackgroundPhase] = useState<
    "idle" | "submitting" | "accepted" | "failed" | "uncertain"
  >("idle");
  const backgroundAttempt = useRef<
    Parameters<IntakeClient["enqueue"]>[0] | null
  >(pendingAcceptance(accountId ?? "", intakeId));
  const [foregroundBusy, setForegroundBusy] = useState(false);
  const busy = actionBusy || foregroundBusy;
  const [error, setError] = useState<IntakeClientError | null>(null);
  const [showDeadlineValidation, setShowDeadlineValidation] = useState(false);
  const [failedPoll, setPollFailure] = useState<{
    intakeId: string;
    revision: string;
    code: string;
    stopped: boolean;
  } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [selectionIssue, setSelectionIssue] = useState("");
  // Only untouched forms use the suggestion captured when the picker opened.
  // A selected file and its explicit setting survive closing and reopening it.
  const [recognitionChoice, setRecognitionChoice] = useState<boolean | null>(
    null,
  );
  const uploadExercises =
    uploadKind !== "schedule" && (recognitionChoice ?? tutorialMode);
  const [fileSelectionVersion, setFileSelectionVersion] = useState(0);
  const [protectionId] = useState(() => crypto.randomUUID());
  const protectionVersion = useRef(0);
  const previousProtectedContent = useRef<string | null>(null);
  const [pendingUpload, setPendingUpload] = useState<{
    operationId: string;
    file: File;
    images?: File[];
    autoProcess?: {
      courseId: string;
      generateExercises: boolean;
      reviewBeforeArchive?: true;
    };
  } | null>(null);
  const [pendingOperation, setPendingOperation] = useState<{
    action: "draft" | "cancel" | "resume";
    input: Parameters<IntakeClient["cancel"]>[0];
  } | null>(null);
  const inProgress = useRef(false);
  const foregroundChain = useRef<ForegroundIntakeChain | null>(null);
  const foregroundRequest = useRef<{
    chain: ForegroundIntakeChain;
    input: Parameters<IntakeClient["draft"]>[0];
  } | null>(null);
  const refreshing = useRef(false);
  const alive = useRef(true);
  const [refreshedConflict, setRefreshedConflict] = useState(false);
  const [storedReadBusy, setStoredReadBusy] = useState(Boolean(intakeId));
  const [storedReadRetry, setStoredReadRetry] = useState(0);
  const [storedReadVerified, setStoredReadVerified] = useState(!intakeId);
  const [pdfOriginalOnlyNotice, setPdfOriginalOnlyNotice] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const status = session.current;
  // A later status can arrive through the queue or foreground chain, outside
  // the polling callback. A read failure only applies to the pending revision.
  const polling = Boolean(
    status &&
    (["staged", "validating", "parsing"].includes(status.state) ||
      ["queued", "running"].includes(status.modelJob?.state ?? "")),
  );
  const pollFailure =
    polling &&
    failedPoll &&
    failedPoll.intakeId === status?.intakeId &&
    failedPoll.revision === status.revision
      ? failedPoll
      : null;
  const statusDocument = status?.document;
  const mergedParse =
    status?.parseProgress || storedSummary?.parseProgress
      ? {
          parsedPages: Math.max(
            status?.parseProgress?.parsedPages ?? 0,
            storedSummary?.parseProgress?.parsedPages ?? 0,
          ),
          totalPages:
            status?.parseProgress?.totalPages ??
            storedSummary?.parseProgress?.totalPages ??
            1,
        }
      : null;
  const visual = status?.visualProgress;
  const collectionHeadline =
    visual &&
    visual.preparedPages < visual.totalPages &&
    (!mergedParse || mergedParse.parsedPages >= mergedParse.totalPages)
      ? `原件已保存 · 正在处理扫描页 ${visual.preparedPages}/${visual.totalPages} 页`
      : intakeCollectionHeadline({
          parseProgress: mergedParse,
        });
  const coverageMessage = intakeScreenshotNotice(
    {
      coverage: status?.coverage,
      visualProgress: status?.visualProgress,
    },
    storedSummary?.generateExercises,
  );
  const draft = session.editedDraft;
  const selectedCount =
    draft?.tasks.filter((task) => session.isSelected(task.draftTaskId))
      .length ?? 0;
  const deadlineIssues = (draft?.tasks ?? []).flatMap((task, index) => {
    if (
      !session.isSelected(task.draftTaskId) ||
      task.deadline.basis === "none" ||
      task.deadline.basis === "needs_confirmation"
    )
      return [];
    const fields = deadlineFields(task.deadline.value);
    if (deadlineValue(fields)) return [];
    const missing = [!fields.date && "截止日期", !fields.time && "截止时间"]
      .filter(Boolean)
      .join("和");
    return [
      `待办 ${index + 1}：${missing ? `请选择${missing}` : "请填写有效的截止日期和时间"}`,
    ];
  });
  const pending = session.pendingConfirmation;
  const backgroundConfirmation = intakeId
    ? background.getConfirmation(intakeId)
    : undefined;
  const backgroundUpload = backgroundUploadId
    ? background.get(backgroundUploadId)
    : undefined;
  const backgroundInFlight = Boolean(
    backgroundUpload &&
    ["preparing", "uploading"].includes(backgroundUpload.phase),
  );
  const knownExpired = Boolean(
    status &&
    (status.retentionExpired === true ||
      (status.retentionExpired === undefined &&
        backgroundConfirmation?.phase === "failed" &&
        backgroundConfirmation.failureCode === "RECLAIMED" &&
        backgroundConfirmation.expiredRetentionUntil ===
          status.retentionUntil)),
  );
  const confirmedExpired =
    status?.state === "awaiting_confirmation" && knownExpired;
  const confirmationTransferred = Boolean(
    backgroundConfirmation && backgroundConfirmation.phase !== "failed",
  );
  const validCourseId = (id?: string | null) =>
    exactCourses.some((course) => course.courseId === id)
      ? (id ?? undefined)
      : undefined;
  const activeCourseId =
    selectedCourseId ??
    (session.hasUnsavedEdits || pending
      ? validCourseId(draft?.classification.courseId)
      : undefined) ??
    validCourseId(reviewCourseId) ??
    validCourseId(initialCourseId) ??
    (reviewCourseId || initialCourseId
      ? undefined
      : (validCourseId(draft?.classification.courseId) ??
        (exactCourses.length === 1 ? exactCourses[0].courseId : undefined)));
  const selectedCourse = exactCourses.find(
    (course) => course.courseId === activeCourseId,
  );
  const searchable = exactCourses.length > 6;
  const query = searchable ? courseQuery.trim().toLowerCase() : "";
  const matchingCourses = query
    ? exactCourses.filter((course) =>
        [course.name, course.code].some((value) =>
          value?.toLowerCase().includes(query),
        ),
      )
    : exactCourses;
  // Keep the native select's current value even when the query excludes it.
  const pinnedCourse =
    selectedCourse && !newCourse && !matchingCourses.includes(selectedCourse)
      ? selectedCourse
      : null;
  const recent =
    searchable && !query
      ? recentCourses.flatMap((id) =>
          exactCourses.filter((course) => course.courseId === id),
        )
      : [];
  const recognitionNeedsReview = Boolean(
    status?.state === "awaiting_confirmation" &&
    !confirmedExpired &&
    !status.failure &&
    status.modelJob?.state === "complete" &&
    status.draft,
  );
  const protectedContents =
    !confirmationTransferred &&
    Boolean(
      file ||
      (courseChoiceTouched && selectedCourseId) ||
      courseDraft ||
      session.hasUnsavedEdits ||
      pending ||
      pendingUpload ||
      pendingOperation ||
      backgroundAttempt.current,
    );
  // Exact editor/selection/operation changes are tracked inside this private
  // component. The host receives only a page-memory instance/version token.
  // A File has no useful JSON representation and metadata is not its identity.
  const protectedContent = JSON.stringify({
    courseDraft,
    selectedCourseId: courseChoiceTouched ? selectedCourseId : null,
    draft,
    selectedTasks: draft?.tasks
      .filter((task) => session.isSelected(task.draftTaskId))
      .map((task) => task.draftTaskId),
    retainedEdits: session.retainedEdits,
    fileSelectionVersion: file ? fileSelectionVersion : null,
    pendingUpload: pendingUpload?.operationId ?? null,
    pendingOperation,
    pendingConfirmation: pending,
  });
  const editable =
    canConfirm &&
    (!intakeId || storedReadVerified) &&
    !confirmationTransferred &&
    !busy &&
    !pending &&
    !pendingOperation &&
    !session.receipt &&
    !["queued", "running", "unknown"].includes(status?.modelJob?.state ?? "") &&
    status?.state === "awaiting_confirmation";
  const canStartNew = Boolean(
    onStartNew &&
    canUpload &&
    status &&
    !busy &&
    !pending &&
    !pendingUpload &&
    !pendingOperation &&
    (session.receipt ||
      (["cancelled", "failed"].includes(status.state) &&
        !["queued", "running", "unknown"].includes(
          status.modelJob?.state ?? "",
        ))),
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    session.updateInputs(client, exactCourses);
  }, [session, client, exactCourses]);
  useLayoutEffect(() => {
    if (previousProtectedContent.current !== protectedContent) {
      previousProtectedContent.current = protectedContent;
      protectionVersion.current += 1;
    }
    const active = protectedContents && !session.receipt;
    onProtectionChange?.(
      active,
      active
        ? [{ id: protectionId, content: String(protectionVersion.current) }]
        : [],
    );
  }, [
    onProtectionChange,
    protectedContents,
    protectedContent,
    protectionId,
    session.receipt,
  ]);
  useLayoutEffect(
    () => () => onProtectionChange?.(false, []),
    [onProtectionChange],
  );
  useEffect(() => {
    if (!intakeId || !accountId) return;
    let active = true;
    const before = session.current;
    setStoredReadBusy(true);
    void client.status(intakeId).then(
      (next) => {
        if (!active) return;
        if (session.current === before) session.applyStatus(next);
        setStoredReadVerified(true);
        setStoredReadBusy(false);
        setError(null);
        render((value) => value + 1);
      },
      (failure: unknown) => {
        if (active) {
          setStoredReadBusy(false);
          setError(safeError(failure));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [intakeId, accountId, session, client, storedReadRetry]);
  useEffect(() => {
    if (status) onStoredStatus?.(status);
  }, [status, onStoredStatus]);
  const deliveredConfirmation = useRef<ConfirmationReceipt | null>(
    backgroundConfirmation?.phase === "confirmed"
      ? (backgroundConfirmation.receipt ?? null)
      : null,
  );
  useEffect(() => {
    if (
      backgroundConfirmation?.phase !== "confirmed" ||
      !backgroundConfirmation.receipt ||
      deliveredConfirmation.current === backgroundConfirmation.receipt
    )
      return;
    deliveredConfirmation.current = backgroundConfirmation.receipt;
    onCommitted?.(backgroundConfirmation.receipt);
  }, [backgroundConfirmation, onCommitted]);
  const bindConfirmationRead = background.bindConfirmationRead;
  const hasBackgroundConfirmation = Boolean(backgroundConfirmation);
  useEffect(() => {
    if (intakeId && hasBackgroundConfirmation)
      bindConfirmationRead(intakeId, () => client.status(intakeId));
  }, [intakeId, hasBackgroundConfirmation, bindConfirmationRead, client]);
  const checkedConfirmationStatus = backgroundConfirmation?.status;
  useEffect(() => {
    if (
      !checkedConfirmationStatus ||
      checkedConfirmationStatus.intakeId !== intakeId
    )
      return;
    session.applyStatus(checkedConfirmationStatus);
    setRefreshedConflict(session.hasConflict);
    render((value) => value + 1);
  }, [checkedConfirmationStatus, intakeId, session]);
  const recordState = status?.state;
  useEffect(() => {
    if (recordState) onRecordState?.(recordState);
  }, [recordState, onRecordState]);
  useEffect(() => {
    if (!status || actionBusy || !polling) return;
    let active = true;
    let failures = 0;
    let timer: number;
    const poll = async () => {
      try {
        await session.load(status.intakeId);
        if (!active) return;
        setPollFailure(null);
        render((value) => value + 1);
      } catch (failure) {
        if (!active) return;
        failures += 1;
        const code = safeError(failure).code;
        const stopped =
          failures >= 4 ||
          ["AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND"].includes(code);
        if (["AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND"].includes(code)) {
          foregroundChain.current?.stop();
          setError(safeError(failure));
        }
        setPollFailure({
          code,
          stopped,
          intakeId: status.intakeId,
          revision: status.revision,
        });
        // Retry only the read. Never repeat upload, model dispatch or settlement.
        if (!stopped)
          timer = window.setTimeout(
            poll,
            Math.min(2000 * 2 ** failures, 16000),
          );
      }
    };
    timer = window.setTimeout(poll, 2000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [status, actionBusy, session, polling]);

  const alignSelectedCourse = useCallback(() => {
    if (
      session.pendingConfirmation ||
      activeCourseId === undefined ||
      !session.editedDraft
    )
      return false;
    const course = exactCourses.find(
      (item) => item.courseId === activeCourseId,
    );
    const currentDraft = session.editedDraft;
    if (
      currentDraft.classification.courseId === (course?.courseId ?? null) &&
      (!course ||
        (currentDraft.classification.academicYear === course.academicYear &&
          currentDraft.classification.term === course.term))
    )
      return false;
    const next = structuredClone(currentDraft);
    next.classification.courseId = course?.courseId ?? null;
    if (course) {
      next.classification.academicYear = course.academicYear;
      next.classification.term = course.term;
    }
    session.setEditedDraft(next);
    return true;
  }, [session, activeCourseId, exactCourses]);
  useEffect(() => {
    if (editable && alignSelectedCourse()) render((value) => value + 1);
  }, [editable, draft, alignSelectedCourse]);
  useEffect(() => {
    if (!backgroundUploadId) return;
    const upload = background.get(backgroundUploadId);
    if (!upload || ["preparing", "uploading"].includes(upload.phase)) {
      if (!upload) {
        inProgress.current = false;
        setBusy(false);
      }
      return;
    }
    inProgress.current = false;
    setBusy(false);
  }, [background.entries, background.get, backgroundUploadId]);

  const run = async (action: () => Promise<void>) => {
    if (inProgress.current || foregroundRequest.current) return;
    inProgress.current = true;
    beginPending(() => {
      setBusy(true);
      setError(null);
    });
    try {
      await action();
    } catch (failure) {
      if (alive.current) setError(safeError(failure));
    } finally {
      inProgress.current = false;
      if (alive.current) {
        setBusy(false);
        render((value) => value + 1);
      }
    }
  };
  const edit = (change: (next: AiDraft) => void) => {
    if (!draft || !editable) return;
    const next = structuredClone(draft);
    change(next);
    try {
      session.setEditedDraft(next);
      setError(null);
      render((value) => value + 1);
    } catch (failure) {
      setError(safeError(failure));
    }
  };
  const performOperation = (action: "draft" | "cancel" | "resume") =>
    run(async () => {
      if (
        !status ||
        !canUpload ||
        (knownExpired && !pendingOperation && action !== "cancel") ||
        (recoveryOnly && action !== "cancel") ||
        (status.modelJob?.state === "unknown" &&
          !(action === "cancel" && pendingOperation?.action === "cancel")) ||
        pending ||
        (pendingOperation && pendingOperation.action !== action)
      )
        return;
      if (
        action === "resume" &&
        !pendingOperation &&
        Date.parse(status.retentionUntil) <= Date.now()
      )
        throw new IntakeClientError("RECLAIMED");
      const operation = pendingOperation ?? {
        action,
        input: {
          contractVersion: CONTRACT_VERSION,
          operationId: crypto.randomUUID(),
          expectedRevision: status.revision,
          intakeId: status.intakeId,
        },
      };
      // An uncertain foreground dispatch is recovered by reads, never replayed.
      if (action === "draft" && foregroundChain.current?.pending) {
        await session.load(status.intakeId);
        return;
      }
      const previousReceipt = status.receipt;
      foregroundChain.current?.stop();
      foregroundChain.current = null;
      setPendingOperation(operation);
      try {
        const next = await client[action](operation.input);
        if (!alive.current) return;
        session.applyStatus(next);
        setPendingOperation(null);
        onStatusChanged?.();
        if (action === "resume" && accountId)
          foregroundChain.current = new ForegroundIntakeChain(
            next,
            accountId,
            previousReceipt,
          );
      } catch (failure) {
        if (
          alive.current &&
          failure instanceof IntakeClientError &&
          !failure.retryable &&
          !["NETWORK_ERROR", "INVALID_RESPONSE", "UNAVAILABLE"].includes(
            failure.code,
          )
        )
          setPendingOperation(null);
        throw failure;
      }
    });
  const refresh = async () => {
    if (!status || refreshing.current) return;
    refreshing.current = true;
    try {
      await session.load(status.intakeId);
      setPollFailure(null);
      setRefreshedConflict(session.hasConflict);
    } catch (failure) {
      if (alive.current) setError(safeError(failure));
    } finally {
      refreshing.current = false;
      if (alive.current) render((value) => value + 1);
    }
  };

  useEffect(() => {
    const chain = foregroundChain.current;
    if (
      !chain ||
      !status ||
      actionBusy ||
      inProgress.current ||
      !canUpload ||
      pending
    )
      return;
    let input: Parameters<IntakeClient["draft"]>[0] | null;
    try {
      input = chain.take(status);
    } catch (failure) {
      void Promise.resolve().then(() => {
        if (alive.current && foregroundChain.current === chain)
          setError(safeError(failure));
      });
      return;
    }
    if (!input) {
      if (chain.complete) {
        foregroundRequest.current = null;
        void Promise.resolve().then(() => {
          if (!alive.current || foregroundChain.current !== chain) return;
          setForegroundBusy(false);
          setPendingOperation(null);
          setError(null);
        });
      }
      return;
    }
    // take() marks this exact phase sent synchronously, including StrictMode.
    const request = { chain, input };
    foregroundRequest.current = request;
    void Promise.resolve().then(async () => {
      if (!alive.current || foregroundRequest.current !== request) return;
      setForegroundBusy(true);
      setPendingOperation({ action: "draft", input });
      setError(null);
      try {
        const next = await client.draft(input);
        if (!alive.current || foregroundRequest.current !== request) return;
        chain.observe(next);
        session.applyStatus(next);
        if (!chain.pending) setPendingOperation(null);
      } catch (failure) {
        if (!alive.current || foregroundRequest.current !== request) return;
        const error = safeError(failure);
        // Definite auth/input/revision rejections stop the chain. A 503 may
        // follow committed work, so uncertain replies permit only GET recovery.
        chain.reject(error);
        setError(error);
      } finally {
        if (alive.current && foregroundRequest.current === request) {
          foregroundRequest.current = null;
          setForegroundBusy(false);
          render((value) => value + 1);
        }
      }
    });
  }, [status, actionBusy, canUpload, pending, client, session]);
  const confirm = () => {
    if (
      !canConfirm ||
      pendingOperation ||
      (confirmedExpired && !pending) ||
      (status?.modelJob?.state === "unknown" && !pending)
    )
      return;
    if (!pending) {
      if (deadlineIssues.length) {
        setShowDeadlineValidation(true);
        return;
      }
      if (!selectedCourse) {
        setError(new IntakeClientError("INVALID_INPUT"));
        return;
      }
      alignSelectedCourse();
    }
    if (background.available && intakeId) {
      if (
        backgroundConfirmation &&
        !backgroundConfirmation.canRetry &&
        !(
          backgroundConfirmation.phase === "failed" &&
          backgroundConfirmation.failureCode === "RECLAIMED" &&
          !knownExpired
        )
      ) {
        background.checkConfirmation(intakeId);
        return;
      }
      background.startConfirmation({
        intakeId,
        filename: knownSummary?.filename,
        session,
        run: () => session.confirm(),
        read: () => client.status(intakeId),
      });
      render((value) => value + 1);
      return;
    }
    return run(async () => {
      const receipt = await session.confirm();
      if (alive.current) onCommitted?.(receipt);
    });
  };
  const canContinueStored =
    !recoveryOnly &&
    backgroundPhase !== "accepted" &&
    accountId &&
    status &&
    (!knownExpired || Boolean(backgroundAttempt.current)) &&
    !status.draft &&
    !pendingOperation &&
    !pending &&
    ((["staged", "validating", "failed", "cancelled"].includes(status.state) &&
      !["running", "unknown", "complete"].includes(
        status.modelJob?.state ?? "",
      )) ||
      (status.state === "awaiting_confirmation" &&
        status.modelJob?.state === "queued"));
  const continueStored = () =>
    run(async () => {
      if (!canContinueStored || !canUpload || actionBusy) return;
      if (!activeCourseId && !backgroundAttempt.current) return;
      const input = backgroundAttempt.current ?? {
        contractVersion: CONTRACT_VERSION,
        operationId: crypto.randomUUID(),
        intakeId: status.intakeId,
        expectedRevision: status.revision,
        autoProcess: {
          courseId: activeCourseId!,
          generateExercises: uploadExercises,
        },
      };
      backgroundAttempt.current = input;
      retainAcceptance(accountId!, input);
      setBackgroundNotice("正在提交处理请求…");
      setBackgroundPhase("submitting");
      foregroundChain.current?.stop();
      foregroundChain.current = null;
      let accepted: IntakeStatus;
      try {
        accepted = await client.enqueue(input);
      } catch (failure) {
        const uncertain =
          failure instanceof IntakeClientError &&
          ["NETWORK_ERROR", "INVALID_RESPONSE", "UNAVAILABLE"].includes(
            failure.code,
          );
        setBackgroundPhase(uncertain ? "uncertain" : "failed");
        setBackgroundNotice(
          uncertain
            ? "还不确定是否已开始处理。请查看提交结果，无需重新上传。"
            : "未能开始处理，请检查课程并刷新进度后再试。",
        );
        if (!uncertain) {
          backgroundAttempt.current = null;
          clearAcceptance(accountId!, input.intakeId);
        }
        throw failure;
      }
      session.applyStatus(accepted);
      backgroundAttempt.current = null;
      clearAcceptance(accountId!, input.intakeId);
      setBackgroundPhase("accepted");
      setBackgroundNotice(
        "已开始后台处理。可以关闭窗口，稍后在资料页查看进度。",
      );
      onStatusChanged?.();
      render((value) => value + 1);
    });

  const confirmDisabled = Boolean(
    busy ||
    !canConfirm ||
    (confirmedExpired && !pending) ||
    session.hasConflict ||
    (status?.modelJob?.state === "unknown" && !pending) ||
    (!pending &&
      (!editable ||
        !selectedCourse ||
        !draft?.classification.courseId ||
        !draft.classification.title.trim() ||
        newCourse)),
  );
  const confirmDisabledReason = !confirmDisabled
    ? ""
    : backgroundConfirmation?.phase === "saving"
      ? "正在保存，可以继续其他任务。"
      : intakeId && !storedReadVerified
        ? "正在更新这份资料的状态。"
        : busy
          ? "正在处理，请等待本次结果。"
          : !canConfirm
            ? "当前账号暂不能保存到课程。"
            : status?.modelJob?.state === "unknown" && !pending
              ? "处理结果尚未确认，请更新状态。"
              : confirmedExpired && !pending
                ? "文件已过保留期，请重新选择文件上传。"
                : session.hasConflict
                  ? "资料状态已变化，请先读取最新状态。"
                  : pendingOperation
                    ? "上次操作结果尚未确认，请先核对。"
                    : !selectedCourse ||
                        !draft?.classification.courseId ||
                        newCourse
                      ? "先选择或创建目标课程。"
                      : !draft.classification.title.trim()
                        ? "先填写资料标题。"
                        : "资料尚不可确认，请先读取最新状态。";
  const confirmHelpId = `${uploadFormId}-confirm-help`;
  const academicFields = draft ? (
    <>
      <label>
        学年
        <input
          value={draft.classification.academicYear ?? ""}
          placeholder="2026-2027"
          maxLength={9}
          onChange={(event) =>
            edit((next) => {
              next.classification.academicYear = event.target.value || null;
              if (
                exactCourses.find(
                  (course) => course.courseId === next.classification.courseId,
                )?.academicYear !== next.classification.academicYear
              ) {
                next.classification.courseId = null;
                setSelectedCourseId("");
              }
            })
          }
        />
      </label>
      <label>
        学期
        <select
          value={draft.classification.term ?? ""}
          onChange={(event) =>
            edit((next) => {
              next.classification.term = (event.target.value ||
                null) as Classification["term"];
              if (
                exactCourses.find(
                  (course) => course.courseId === next.classification.courseId,
                )?.term !== next.classification.term
              ) {
                next.classification.courseId = null;
                setSelectedCourseId("");
              }
            })
          }
        >
          <option value="">请选择学期</option>
          {Object.entries(terms).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        官方教学周（跨周可留空）
        <input
          type="number"
          min={1}
          max={60}
          value={draft.classification.officialWeek ?? ""}
          onChange={(event) =>
            edit((next) => {
              next.classification.officialWeek = event.target.value
                ? Number(event.target.value)
                : null;
            })
          }
        />
      </label>
    </>
  ) : null;
  const readingFile =
    compactReview &&
    status &&
    !knownExpired &&
    !status.failure &&
    !status.modelJob &&
    ["staged", "validating", "parsing"].includes(status.state);
  const readyReview = Boolean(
    compactReview &&
    draft &&
    status?.draft &&
    status.state === "awaiting_confirmation" &&
    !polling &&
    !status.failure &&
    status.modelJob?.state !== "unknown" &&
    !knownExpired &&
    !session.hasConflict &&
    !pending &&
    !backgroundConfirmation,
  );
  const reviewReasons =
    recognitionNeedsReview && status?.draft
      ? intakeReviewReasons(
          status.draft.value,
          exactCourses.find((course) => course.courseId === reviewCourseId) ??
            selectedCourse,
        )
      : [];
  const academicConflict = reviewReasons.some(
    (reason) => reason === "YEAR_CONFLICT" || reason === "TERM_CONFLICT",
  );
  const questions = status?.draft?.value.recallQuestions ?? [];
  const savedStatusDetails = status ? (
    <>
      <p>
        {backgroundConfirmation?.phase === "unknown" ? (
          "还不能确定是否保存成功，请先查看上次保存的结果。"
        ) : session.receipt || status.state === "committed" ? (
          "资料已保存到课程。"
        ) : knownExpired ||
          status.state === "reclaimed" ||
          status.state === "reclaim_pending" ? (
          "原文件的保留期已过。"
        ) : (
          <>
            原文件保留到{" "}
            <time
              dateTime={status.retentionUntil}
              title={status.retentionUntil}
            >
              {new Date(status.retentionUntil).toLocaleString("zh-CN", {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })}
            </time>
            （本地时间）。
            {status.state === "awaiting_confirmation" &&
              "请在此之前保存到课程。"}
          </>
        )}
      </p>
      {recognitionNeedsReview && !readyReview && (
        <div className="intake-notice" role="status">
          <p>解析完成！请核对课件信息后保存到课程。</p>
          {(status.draft?.value.recallQuestions?.length ?? 0) > 0 && (
            <p>
              已保留 {status.draft!.value.recallQuestions!.length}{" "}
              道练习题，保存到课程时一并添加。
            </p>
          )}
          <ReviewReasons reasons={reviewReasons} />
        </div>
      )}
      {compactReview &&
        draft &&
        status.state === "awaiting_confirmation" &&
        !knownExpired && (
          <p>关闭窗口后，修改会留在本页。保存到课程时才会添加勾选的待办。</p>
        )}
    </>
  ) : null;
  const actionContent = status ? (
    <div className="intake-actions">
      {backgroundConfirmation?.phase === "failed" && (
        <p className="intake-confirm-help" role="alert">
          {backgroundConfirmation.message}
        </p>
      )}
      {confirmationTransferred ? (
        <>
          <p className="intake-confirm-help" role="status">
            {backgroundConfirmation?.message}
          </p>
          <button
            type="button"
            className="intake-primary"
            data-first-practice="intake-review-action"
            disabled={
              backgroundConfirmation?.phase === "saving" ||
              backgroundConfirmation?.checking
            }
            {...actionPendingProps(backgroundConfirmation?.checking)}
            onClick={() => background.checkConfirmation(intakeId!)}
          >
            <ControlIcon icon={RefreshCw} />
            <ActionPendingLabel
              pending={Boolean(backgroundConfirmation?.checking)}
              pendingLabel="正在读取保存状态…"
            >
              {backgroundConfirmation?.phase === "saving"
                ? "正在保存…"
                : "更新保存状态"}
            </ActionPendingLabel>
          </button>
          {backgroundConfirmation?.phase === "unknown" &&
            backgroundConfirmation.canRecover && (
              <>
                <p className="intake-confirm-help">正在重试保存…</p>
                <button
                  type="button"
                  onClick={() => background.retryConfirmation(intakeId!)}
                >
                  <ControlIcon icon={RefreshCw} />
                  核对并重试原保存
                </button>
              </>
            )}
          {backgroundConfirmation?.phase === "unknown" &&
            !backgroundConfirmation.canRecover &&
            !pending && (
              <p className="intake-confirm-help">
                此页无法重试上次保存。请刷新进度，查看资料是否已保存。
              </p>
            )}
          {onDismiss && (
            <button type="button" onClick={onDismiss}>
              <ControlIcon icon={X} />
              继续其他任务
            </button>
          )}
        </>
      ) : (
        <>
          {(compactReview || (confirmedExpired && !pending)) &&
            confirmDisabledReason &&
            (status.state === "awaiting_confirmation" || pending) && (
              <p
                id={confirmHelpId}
                className="intake-confirm-help"
                role="status"
              >
                {confirmDisabledReason}
              </p>
            )}
          {canContinueStored && (
            <>
              <label>
                目标课程
                <select
                  aria-label="后台处理课程"
                  disabled={actionBusy || Boolean(backgroundAttempt.current)}
                  value={
                    backgroundAttempt.current?.autoProcess.courseId ??
                    activeCourseId ??
                    ""
                  }
                  onChange={(event) => setSelectedCourseId(event.target.value)}
                >
                  <option value="">请选择课程</option>
                  {exactCourses.map((course) => (
                    <option key={course.courseId} value={course.courseId}>
                      {course.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="intake-hint">
                资料会保存到所选课程。如需核对，系统会等你确认后再保存。
              </p>
              <button
                type="button"
                className="intake-primary"
                disabled={
                  actionBusy ||
                  !canUpload ||
                  (!activeCourseId && !backgroundAttempt.current)
                }
                {...actionPendingProps(actionBusy)}
                onClick={() => void continueStored()}
              >
                <ControlIcon icon={RefreshCw} />
                <ActionPendingLabel
                  pending={actionBusy}
                  pendingLabel="正在提交…"
                >
                  {backgroundAttempt.current
                    ? "查看提交结果"
                    : "在后台继续处理"}
                </ActionPendingLabel>
              </button>
            </>
          )}
          {pendingOperation && (
            <button
              type="button"
              disabled={
                (foregroundChain.current?.pending ? actionBusy : busy) ||
                !canUpload ||
                (status.modelJob?.state === "unknown" &&
                  pendingOperation.action !== "cancel" &&
                  !foregroundChain.current?.pending)
              }
              onClick={() =>
                foregroundChain.current?.pending
                  ? void refresh()
                  : void performOperation(pendingOperation.action)
              }
            >
              <ControlIcon icon={RefreshCw} />
              {foregroundChain.current?.pending
                ? "读取本次处理结果"
                : busy
                  ? "正在处理…"
                  : pendingOperation.action === "cancel"
                    ? "核对上次取消结果"
                    : pendingOperation.action === "resume"
                      ? "核对上次恢复结果"
                      : "核对上次整理结果"}
            </button>
          )}
          {showDeadlineValidation && deadlineIssues.length > 0 && (
            <p className="danger" role="alert">
              {deadlineIssues.join("；")}
            </p>
          )}
          {!pendingOperation &&
            (status.state === "awaiting_confirmation" || pending) && (
              <button
                type="button"
                className="intake-primary"
                disabled={confirmDisabled}
                aria-describedby={
                  (compactReview || (confirmedExpired && !pending)) &&
                  confirmDisabledReason
                    ? confirmHelpId
                    : undefined
                }
                data-first-practice={
                  compactReview ? "intake-review-action" : undefined
                }
                onClick={() => void confirm()}
              >
                <ControlIcon
                  icon={
                    compactReview && !pending && !busy
                      ? Archive
                      : pending
                        ? Check
                        : Save
                  }
                />
                {busy
                  ? "正在保存…"
                  : pending
                    ? "确认上次保存结果"
                    : selectedCount
                      ? `保存到课程并添加 ${selectedCount} 项待办`
                      : compactReview
                        ? "保存到课程"
                        : "只保存资料"}
              </button>
            )}
          {!recoveryOnly &&
            !canContinueStored &&
            !pendingOperation &&
            status.state === "awaiting_confirmation" &&
            !status.draft && (
              <button
                type="button"
                disabled={
                  busy ||
                  !canUpload ||
                  knownExpired ||
                  Boolean(pending) ||
                  ["queued", "running", "unknown"].includes(
                    status.modelJob?.state ?? "",
                  )
                }
                onClick={() => void performOperation("draft")}
              >
                <ControlIcon icon={Sparkles} />
                尝试自动整理
              </button>
            )}
          {!pendingOperation &&
            !(compactReview && onRemove) &&
            status.modelJob?.state !== "unknown" &&
            (!recoveryOnly ||
              (!preserveExistingDraft &&
                !status.draft &&
                !draft &&
                !session.retainedEdits &&
                !status.receipt?.materialVersionId)) &&
            [
              "staged",
              "validating",
              "parsing",
              "awaiting_confirmation",
              "failed",
            ].includes(status.state) && (
              <button
                type="button"
                disabled={busy || !canUpload || Boolean(pending)}
                onClick={() => {
                  if (
                    (status.draft || recoveryOnly) &&
                    !window.confirm(
                      status.draft
                        ? "删除这份草稿和未保存的练习题吗？原文件会保留到原定日期。"
                        : "取消这次处理吗？原文件会保留到原定日期。系统不会自动重试，稍后收到的结果也不会自动保存。",
                    )
                  )
                    return;
                  void performOperation("cancel");
                }}
              >
                <ControlIcon icon={status.draft ? Trash2 : X} />
                {status.draft ? "删除草稿" : recoveryOnly ? "取消处理，保留原件" : "取消处理"}
              </button>
            )}
          {compactReview && onRemove && !pending && (
            <button type="button" onClick={onRemove}>
              <ControlIcon icon={Trash2} />
              移除上传记录
            </button>
          )}
          {!recoveryOnly &&
            !canContinueStored &&
            !pendingOperation &&
            ["failed", "cancelled"].includes(status.state) && (
              <button
                type="button"
                disabled={
                  busy ||
                  !canUpload ||
                  knownExpired ||
                  Boolean(pending) ||
                  status.modelJob?.state === "unknown"
                }
                onClick={() => void performOperation("resume")}
              >
                <ControlIcon icon={RotateCcw} />
                重新检查并继续处理
              </button>
            )}
        </>
      )}
    </div>
  ) : null;
  if (intakeId && !status)
    return (
      <section
        className="intake-panel intake-stored-loading"
        aria-busy={storedReadBusy}
      >
        {knownSummary && (
          <div className="intake-stored-summary">
            {!compactReview && <p>{knownSummary.filename}</p>}
            <p>
              当前课程：
              {exactCourses.find(
                (course) => course.courseId === knownSummary.courseId,
              )?.name ?? "名称暂不可用"}
              {exactCourses.find(
                (course) => course.courseId === knownSummary.courseId,
              )?.name !== knownSummary.courseName &&
                `（提交时：${knownSummary.courseName}）`}
            </p>
            <span>
              {knownSummary.state === "needs_review"
                ? "需要核对"
                : knownSummary.state === "unknown"
                  ? "处理结果未确认"
                  : "已有上传记录"}
            </span>
          </div>
        )}
        {storedReadBusy ? (
          <p className="intake-local-read" role="status">
            正在读取资料，请稍候…
          </p>
        ) : (
          <div className="intake-local-error">
            <p role="alert">资料暂时无法读取，已有记录仍保留。</p>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStoredReadRetry((value) => value + 1);
              }}
            >
              <ControlIcon icon={RefreshCw} />
              重新读取
            </button>
          </div>
        )}
      </section>
    );
  if (
    intakeId &&
    status?.state === "committed" &&
    !pending &&
    !pendingOperation &&
    backgroundConfirmation?.phase !== "saving"
  )
    return (
      <>
        {backgroundConfirmation?.phase === "unknown" && (
          <div className="intake-notice" role="status">
            <p>
              资料已保存到课程，但上次保存及关联任务的结果仍待核对。以下可先查看当前资料。
            </p>
            <button
              type="button"
              disabled={backgroundConfirmation.checking}
              onClick={() => background.checkConfirmation(intakeId!)}
            >
              <ControlIcon icon={RefreshCw} />
              {backgroundConfirmation.checking
                ? "正在读取保存状态…"
                : "更新保存状态"}
            </button>
          </div>
        )}
        <ArchivedIntakeDetails
          key={status.intakeId}
          status={status}
          accountId={accountId ?? ""}
          courses={exactCourses}
          csrfToken={csrfToken ?? ""}
          onPractice={onPractice}
          onMaterial={onMaterial}
          archivedCourseId={
            reviewCourseId ??
            status.draft?.value.classification.courseId ??
            undefined
          }
        />
        {session.retainedEdits && (
          <RetainedEdits draft={session.retainedEdits} courses={exactCourses} />
        )}
      </>
    );
  // Only detach this picker. The provider owns the file and any recovery
  // metadata for the previous upload after background.start succeeds.
  function selectNextUpload() {
    setBackgroundUploadId(null);
    setRecognitionChoice(null);
    inProgress.current = false;
    setBusy(false);
    setFile(null);
    setPdfOriginalOnlyNotice(false);
    if (fileInput.current) fileInput.current.value = "";
    requestAnimationFrame(() => fileInput.current?.focus());
  }

  if (backgroundUploadId && !backgroundInFlight && !actionBusy) {
    const upload = background.get(backgroundUploadId);
    return (
      <section
        className="intake-panel intake-upload-started"
        aria-label="本次上传"
      >
        <h3>
          {!upload
            ? "本地上传记录已移除"
            : upload.phase === "interrupted"
              ? "上传已中断"
              : upload.phase === "accepted"
                ? "上传已接收"
                : upload?.phase === "failed" || upload?.phase === "unknown"
                  ? "上传需要处理"
                  : "正在上传"}
        </h3>
        <p className="intake-upload-filename">{upload?.filename}</p>
        <p className="intake-upload-status" role="status">
          {upload?.message ??
            "本地记录已移除；已被服务器接收的资料不受影响。可以继续上传资料。"}
        </p>
        <div className="intake-actions">
          <button type="button" onClick={selectNextUpload}>
            <ControlIcon icon={Upload} />
            继续上传资料
          </button>
          {upload?.reviewBeforeArchive &&
            upload.intakeId &&
            !upload.continuationPending && (
              <button
                type="button"
                className="intake-primary"
                onClick={() =>
                  void run(async () => {
                    const next = await client.status(upload.intakeId!);
                    session.applyStatus(next);
                    setBackgroundUploadId(null);
                    onIntakeIdChange?.(upload.intakeId!);
                  })
                }
              >
                <ControlIcon icon={FileText} />
                查看处理结果
              </button>
            )}
          {upload && onQueued && (
            <button
              type="button"
              className="intake-primary"
              onClick={() => onQueued(upload.intakeId ?? backgroundUploadId)}
            >
              <ControlIcon icon={List} />
              进入处理队列页面
            </button>
          )}
        </div>
      </section>
    );
  }
  return (
    <section
      className={`intake-panel${compactReview ? " intake-compact-review" : ""}${queueUploads && !status && !intakeId && !recoveryOnly && canUpload ? " intake-upload-ready" : ""}`}
      data-review-ready={readyReview || undefined}
      aria-labelledby={compactReview ? undefined : "intake-title"}
    >
      {backgroundNotice && (
        <p role="status" className="intake-notice">
          {backgroundNotice}
        </p>
      )}
      {intakeId && !storedReadVerified && (
        <div className="intake-local-read">
          <p role="status">
            {storedReadBusy
              ? "正在更新这份资料，已显示上次记录。"
              : "这份资料暂未读完整，已显示上次记录。"}
          </p>
          {!storedReadBusy && (
            <button
              type="button"
              onClick={() => setStoredReadRetry((value) => value + 1)}
            >
              <ControlIcon icon={RefreshCw} />
              重新读取
            </button>
          )}
        </div>
      )}
      <header className="intake-header" hidden={readyReview}>
        {!compactReview && (
          <div>
            <h2 id="intake-title">
              {recoveryOnly
                ? "核对资料"
                : backgroundInFlight || (actionBusy && backgroundUploadId)
                  ? "正在上传"
                  : "上传资料"}
            </h2>
            <p>
              {recoveryOnly
                ? "请核对资料信息，再保存到课程。"
                : queueUploads
                  ? "选择文件和课程，上传后会自动整理并保存。"
                  : "选择文件和课程，识别完成后再核对并保存。"}
            </p>
          </div>
        )}
        {status && (
          <span className="intake-state" role="status">
            {session.receipt
              ? stateLabels.committed
              : status.state === "failed" &&
                  status.failure?.code === "UNSAFE_OUTPUT"
                ? status.document?.sourceUnit === "image"
                  ? "图片已上传，AI 整理失败"
                  : "文件已上传，AI 整理失败"
                : collectionHeadline
                  ? collectionHeadline
                  : status.modelJob?.state === "queued"
                    ? "正在排队整理资料"
                    : status.modelJob?.state === "running"
                      ? "正在整理资料"
                      : status.modelJob?.state === "unknown"
                        ? "暂时查不到识别结果"
                        : status.modelJob?.state === "failed" &&
                            status.state === "awaiting_confirmation" &&
                            !status.draft
                          ? "识别失败，可手动保存原件"
                          : stateLabels[status.state]}
          </span>
        )}
      </header>

      {!canUpload && (
        <p className="intake-notice">
          当前账号不能上传或确认新资料。请使用已获得上传权限的正式账号。
        </p>
      )}
      {canUpload &&
        !(queueUploads && !status) &&
        courseCatalogState === "loading" && (
          <p className="intake-notice" role="status">
            正在读取课程目录…
          </p>
        )}
      {canUpload &&
        !(queueUploads && !status) &&
        courseCatalogState === "ready" &&
        exactCourses.length === 0 && (
          <p className="intake-notice">
            还没有课程。先在下方创建课程，再上传资料。
          </p>
        )}
      {!status && !intakeId && canUpload && (
        <form
          id={uploadFormId}
          className="intake-upload-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (selectionIssue) return;
            if (courseCatalogState !== "ready" && !pendingUpload) {
              setError(new IntakeClientError("UNAVAILABLE"));
              return;
            }
            if (
              background.available &&
              (queueUploads ||
                (!pendingUpload && file && requiresLargeUpload(file)))
            ) {
              if (inProgress.current) return;
              beginPending(() => {
                setBusy(true);
                setError(null);
              });
              inProgress.current = true;
              try {
                if (!file || !selectedCourse || newCourse)
                  throw new IntakeClientError("INVALID_INPUT");
                const localId = background.start({
                  file,
                  courseId: selectedCourse.courseId,
                  generateExercises: queueUploads ? uploadExercises : true,
                  ...(!queueUploads || uploadKind === "schedule"
                    ? { reviewBeforeArchive: true as const }
                    : {}),
                });
                setCourseChoiceTouched(false);
                onProtectionChange?.(false, []);
                if (queueUploads && onUploadStarted) {
                  selectNextUpload();
                  onUploadStarted(localId);
                } else setBackgroundUploadId(localId);
              } catch (failure) {
                inProgress.current = false;
                setBusy(false);
                setError(safeError(failure));
              }
              return;
            }
            void run(async () => {
              if (!file || !selectedCourse)
                throw new IntakeClientError("INVALID_INPUT");
              const prepared = pendingUpload
                ? null
                : await preparePdfUploadOrOriginal(file);
              if (!alive.current) return;
              if (prepared?.originalOnly) setPdfOriginalOnlyNotice(true);
              if (
                !queueUploads &&
                prepared?.continuationPages &&
                background.available
              ) {
                const localId = background.start({
                  file,
                  courseId: selectedCourse.courseId,
                  generateExercises: true,
                  reviewBeforeArchive: true,
                  prepared,
                });
                setBackgroundUploadId(localId);
                setFile(null);
                setCourseChoiceTouched(false);
                if (fileInput.current) fileInput.current.value = "";
                onProtectionChange?.(false, []);
                return;
              }
              const upload = pendingUpload ?? {
                operationId: crypto.randomUUID(),
                file,
                images: prepared!.images,
                ...(queueUploads
                  ? {
                      autoProcess: {
                        courseId: selectedCourse.courseId,
                        generateExercises: uploadExercises,
                        ...(uploadKind === "schedule"
                          ? { reviewBeforeArchive: true as const }
                          : {}),
                      },
                    }
                  : {}),
              };
              if (!alive.current) return;
              setPendingUpload(upload);
              let next: IntakeStatus;
              try {
                next = await client.upload(upload);
              } catch (failure) {
                if (
                  failure instanceof IntakeClientError &&
                  (failure.code === "INVALID_INPUT" ||
                    (!pendingUpload &&
                      ((failure.code === "FORBIDDEN" &&
                        failure.status === 403) ||
                        (failure.code === "USAGE_LIMIT" &&
                          failure.status === 429 &&
                          (failure.uploadResource?.stage === "preflight" ||
                            failure.uploadResource?.reason ===
                              "ACTIVE_INTAKES")))))
                )
                  setPendingUpload(null);
                throw failure;
              }
              if (!alive.current) return;
              if (upload.autoProcess) {
                setPendingUpload(null);
                setRecognitionChoice(null);
                setFile(null);
                setCourseChoiceTouched(false);
                if (fileInput.current) fileInput.current.value = "";
                onProtectionChange?.(false, []);
                onIntakeIdChange?.(next.intakeId);
                publishFirstPractice(accountId ?? "", "upload", {
                  intakeId: next.intakeId,
                  courseId: upload.autoProcess.courseId,
                });
                if (onUploadStarted) onUploadStarted(next.intakeId);
                else onQueued?.(next.intakeId);
                return;
              }
              session.applyStatus(next);
              if (accountId)
                foregroundChain.current = new ForegroundIntakeChain(
                  next,
                  accountId,
                );
              setPendingUpload(null);
              setFile(null);
              if (fileInput.current) fileInput.current.value = "";
              onIntakeIdChange?.(next.intakeId);
            });
          }}
        >
          <UploadFilePicker
            file={file}
            inputRef={fileInput}
            selectionIssue={selectionIssue}
            onSelectionIssue={setSelectionIssue}
            largeUploads={background.available}
            autoFocus={focusUpload}
            disabled={busy || Boolean(pendingUpload)}
            onChange={(event) => {
              setPdfOriginalOnlyNotice(false);
              setError(null);
              setFileSelectionVersion((value) => value + 1);
              if (event.target.files?.length)
                setRecognitionChoice(uploadExercises);
              setFile(event.target.files?.[0] ?? null);
            }}
          />
        </form>
      )}

      {canUpload &&
        !session.receipt &&
        status?.state !== "committed" &&
        (!recoveryOnly ||
          (status?.state === "awaiting_confirmation" &&
            !["queued", "running", "unknown"].includes(
              status.modelJob?.state ?? "",
            ))) && (
          <fieldset
            className="intake-course-step"
            disabled={
              busy ||
              Boolean(pendingUpload) ||
              Boolean(pending) ||
              Boolean(pendingOperation) ||
              courseCatalogState !== "ready"
            }
          >
            <legend>
              {compactReview ? (
                "目标课程"
              ) : queueUploads && !status ? (
                <span role="status">
                  {courseCatalogState === "loading"
                    ? "所属课程 · 正在读取课程目录…"
                    : courseCatalogState === "ready" && !exactCourses.length
                      ? "还没有课程，请先新建课程"
                      : "所属课程"}
                </span>
              ) : (
                "2 · 选择或新建课程"
              )}
            </legend>
            {selectedCourse && !courseChooserOpen && !newCourse ? (
              <div className="intake-course-current">
                <strong>
                  {selectedCourse.code ? selectedCourse.code + " · " : ""}
                  {selectedCourse.name}
                </strong>
                <button
                  type="button"
                  onClick={() => setCourseChooserOpen(true)}
                >
                  <ControlIcon icon={BookOpen} />
                  更换课程
                </button>
              </div>
            ) : (
              <>
                {searchable && (
                  <div className="intake-course-filter">
                    <input
                      type="search"
                      ref={courseSearch}
                      aria-label="搜索课程名称或代码"
                      placeholder="搜索课程名称或代码"
                      value={courseQuery}
                      onChange={(event) => setCourseQuery(event.target.value)}
                    />
                    {courseQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setCourseQuery("");
                          courseSearch.current?.focus();
                        }}
                      >
                        清空
                      </button>
                    )}
                    {query && (
                      <p className="intake-help" role="status">
                        {matchingCourses.length
                          ? "找到 " + matchingCourses.length + " 门课程"
                          : "未找到课程，请换个名称或代码。"}
                        {pinnedCourse && "当前课程仍保留。"}
                      </p>
                    )}
                  </div>
                )}
                <label>
                  课程
                  <select
                    aria-label="课程"
                    value={newCourse ? "__new__" : (activeCourseId ?? "")}
                    onChange={(event) => {
                      const id = validCourseId(event.target.value);
                      if (id) rememberCourse(id);
                      else setCourseQuery("");
                      setCourseChoiceTouched(true);
                      setCourseChooserOpen(
                        !event.target.value || event.target.value === "__new__",
                      );
                      setNewCourse(event.target.value === "__new__");
                      setSelectedCourseId(
                        event.target.value === "__new__"
                          ? ""
                          : event.target.value,
                      );
                    }}
                  >
                    <option value="">请选择课程</option>
                    <option value="__new__">＋ 新建课程</option>
                    {pinnedCourse && (
                      <option value={pinnedCourse.courseId}>
                        当前课程 · {pinnedCourse.code} {pinnedCourse.name}
                      </option>
                    )}
                    {recent.length > 0 && (
                      <optgroup label="最近选择">
                        {recent.map((course) => (
                          <option key={course.courseId} value={course.courseId}>
                            {course.code ? course.code + " · " : ""}
                            {course.name} · {course.academicYear}{" "}
                            {terms[course.term]}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {matchingCourses
                      .filter((course) => !recent.includes(course))
                      .map((course) => (
                        <option key={course.courseId} value={course.courseId}>
                          {course.code ? course.code + " · " : ""}
                          {course.name} · {course.academicYear}{" "}
                          {terms[course.term]}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            )}
            {(newCourse ||
              (!exactCourses.length && courseCatalogState === "ready")) && (
              <CourseCreator
                key={`${accountId ?? "no-account"}:${status?.intakeId ?? "new"}`}
                accountId={accountId ?? ""}
                csrfToken={csrfToken}
                disabled={busy || Boolean(pending) || Boolean(pendingOperation)}
                suggestion={
                  draft
                    ? {
                        ...draft.classification.courseSuggestion,
                        academicYear: draft.classification.academicYear,
                        term: draft.classification.term,
                      }
                    : undefined
                }
                onDraftChange={trackCourseDraft}
                onCreated={(course) => {
                  setCourseChoiceTouched(true);
                  rememberCourse(course.courseId);
                  setCreatedCourses((next) => [...next, course]);
                  setSelectedCourseId(course.courseId);
                  setNewCourse(false);
                  setCourseChooserOpen(false);
                  onCourseCreated?.(course);
                }}
              />
            )}
            {!compactReview && !(queueUploads && !status) && (
              <p className="intake-help">
                {queueUploads && !status
                  ? "资料会保存到这里选择的课程，只保存在你的账号中。"
                  : "课程只保存在你的账号中。整理期间也可调整课程；不会重新触发识别。"}
              </p>
            )}
          </fieldset>
        )}
      {!status &&
        !intakeId &&
        canUpload &&
        queueUploads &&
        uploadKind !== "schedule" && (
          <label className="intake-generation-option">
            <input
              type="checkbox"
              aria-label="识别扫描页文字与整理资料"
              checked={
                pendingUpload?.autoProcess?.generateExercises ?? uploadExercises
              }
              disabled={busy || Boolean(pendingUpload)}
              onChange={(event) => setRecognitionChoice(event.target.checked)}
            />
            <span className="intake-generation-text">
              <strong>识别扫描页文字与整理资料</strong>
              <small>
                {(pendingUpload?.autoProcess?.generateExercises ??
                uploadExercises) ? (
                  <>
                    {tutorialMode && !pendingUpload && "取消勾选即可仅保存。"}
                    交由 <ModelProviderName />{" "}
                    处理，部分文件会同时出题。整本扫描 PDF
                    可能只提取文字，保存后可按需出题。内容仅本人可见，管理员查看会留记录。
                  </>
                ) : (
                  "按文件名自动保存到所选课程，不调用识别模型。扫描页可在保存后补识别。内容仅本人可见，管理员查看会留记录。"
                )}
              </small>
            </span>
          </label>
        )}
      {!status &&
        !intakeId &&
        canUpload &&
        (!queueUploads || uploadKind === "schedule") && (
          <p className="intake-help upload-privacy-note">
            交由 <ModelProviderName />{" "}
            识别并生成题目。内容仅本人可见，管理员查看会留记录。
          </p>
        )}
      {!status && !intakeId && canUpload && (
        <details className="intake-help upload-entry-details">
          <DisclosureSummary
            onKeyDown={(event) => {
              if (
                event.key !== "Tab" ||
                event.shiftKey ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.defaultPrevented
              )
                return;
              // WebKit may leave focus on the summary inside a modal dialog.
              // Respect native focus movement, including any future links.
              const summary = event.currentTarget;
              requestAnimationFrame(() => {
                const submit = submitUpload.current;
                if (
                  document.activeElement === summary &&
                  submit &&
                  !submit.disabled
                )
                  submit.focus();
              });
            }}
          >
            文件限制与隐私
          </DisclosureSummary>
          {file && (
            <p className="intake-full-filename">已选文件 · {file.name}</p>
          )}
          <ul>
            <li>
              {queueUploads || background.available
                ? "支持 PDF、PPTX、DOCX、PNG 和 JPEG。开启大文件处理后，每份最多 90 MB，否则文档最多 20 MB，图片最多 8 MB。"
                : "PDF、PPTX、DOCX 最多 20 MB，PNG、JPEG 最多 8 MB。"}
            </li>
            <li>请勿上传他人的个人信息、成绩或证件。</li>
            <li>
              {queueUploads || background.available
                ? "扫描件识别较慢，请保留原文件，以便中断后继续。"
                : "扫描件识别较慢，扫描 PDF 最多识别前 8 页。"}
            </li>
          </ul>
        </details>
      )}
      {!status && !intakeId && canUpload && (
        <div
          className="intake-actions"
          data-upload-footer={
            queueUploads && !backgroundInFlight ? "" : undefined
          }
        >
          {queueUploads &&
            selectedCourse &&
            !newCourse &&
            !selectionIssue &&
            file && (
              <p className="intake-help intake-destination" role="status">
                保存到{" "}
                <strong>
                  {selectedCourse.code && selectedCourse.code + " · "}
                  {selectedCourse.name}
                </strong>
              </p>
            )}
          <button
            type="submit"
            ref={submitUpload}
            form={uploadFormId}
            className="intake-primary"
            data-guide-upload-submit="true"
            disabled={
              Boolean(selectionIssue) ||
              busy ||
              !file ||
              !selectedCourse ||
              newCourse ||
              (courseCatalogState !== "ready" && !pendingUpload)
            }
            {...actionPendingProps(busy)}
          >
            <ControlIcon icon={pendingUpload ? RefreshCw : Upload} />
            <ActionPendingLabel pending={busy} pendingLabel="正在上传…">
              {pendingUpload
                ? "重试同一次上传"
                : queueUploads
                  ? uploadKind === "schedule"
                    ? "上传并加入队列"
                    : uploadExercises
                      ? "上传并识别"
                      : "直接保存到课程"
                  : "上传并读取"}
            </ActionPendingLabel>
          </button>
          <p
            className="intake-help"
            hidden={
              queueUploads &&
              !selectionIssue &&
              Boolean(file && selectedCourse && !newCourse)
            }
          >
            {selectionIssue
              ? "请先处理文件选择提示。"
              : !file
                ? "先选择文件。"
                : !selectedCourse || newCourse
                  ? "选择或创建课程后，即可上传。"
                  : queueUploads
                    ? "上传完成后可以离开，系统会继续整理资料。"
                    : "3 · 识别完成后核对草稿，再确认保存。"}
          </p>
          {backgroundInFlight && (
            <>
              <p className="intake-upload-status" role="status">
                {backgroundUpload?.message ?? "正在准备文件…"}
              </p>
              <p className="intake-help">
                可以关闭这个窗口。上传完成前，请勿刷新或关闭浏览器标签页，否则需要重新选择文件。
              </p>
              <button type="button" onClick={selectNextUpload}>
                <ControlIcon icon={Upload} />
                继续上传资料
              </button>
              {onQueued && (
                <button
                  type="button"
                  className="intake-primary"
                  onClick={() => {
                    const id = backgroundUpload?.intakeId ?? backgroundUploadId;
                    if (id) onQueued(id);
                  }}
                >
                  <ControlIcon icon={List} />
                  进入处理队列页面
                </button>
              )}
            </>
          )}
        </div>
      )}

      {error && (
        <div className="intake-error" role="alert">
          {(error.code === "RECLAIMED" && pending
            ? "上次保存结果仍待确认，请保留记录并再次确认。"
            : !status && !intakeId
              ? uploadErrorMessage(error, Boolean(pendingUpload))
              : null) ??
            errors[error.code] ??
            "处理未完成，请稍后重试。"}{" "}
          <IntakeTechnicalDetails
            code={error.code}
            status={error.status}
            requestId={error.requestId}
          />
        </div>
      )}

      {status && (
        <>
          <div
            className="intake-status-detail"
            data-reading={readingFile || undefined}
          >
            {readingFile && (
              <p>
                文件已上传，还没保存到课程。可以先关闭窗口，稍后在处理队列查看进度。
              </p>
            )}
            {!compactReview && savedStatusDetails}
            {knownExpired &&
              status.state !== "awaiting_confirmation" &&
              status.state !== "committed" &&
              status.modelJob?.state !== "unknown" &&
              !pending &&
              !pendingOperation &&
              !backgroundAttempt.current && (
                <p role="status">文件已过保留期，请重新选择文件上传。</p>
              )}
            {coverageMessage && (
              <p className="intake-notice">{coverageMessage}</p>
            )}
            {pdfOriginalOnlyNotice && !coverageMessage && (
              <p className="intake-notice">
                这次只上传了 PDF 原件，扫描页上的文字可能没有识别完整。
              </p>
            )}
            {statusDocument?.mediaType === "application/pdf" && (
              <PdfAnnotations
                intakeId={status!.intakeId}
                refreshKey={status!.revision}
              />
            )}
            {status.modelJob?.state === "unknown" && (
              <p className="intake-notice" role="status">
                {recoveryOnly && status.state === "cancelled"
                  ? "已取消处理，原文件仍会保留到原定日期。"
                  : "还没收到明确的识别结果。请稍后刷新进度，无需重复上传。"}
              </p>
            )}
            {status.modelJob?.state === "unknown" &&
              onDismiss &&
              !compactReview && (
                <div className="intake-notice">
                  <p>
                    文件已转入后台处理，关闭窗口不影响进度。稍后可在“处理队列”中查看。
                  </p>
                  <button type="button" onClick={onDismiss}>
                    <ControlIcon icon={X} />
                    暂不处理，关闭面板
                  </button>
                </div>
              )}
            {pollFailure && (
              <div className="intake-error" role="alert">
                暂时无法更新进度，当前显示的是上次的结果。
                {pollFailure.stopped
                  ? recoveryOnly
                    ? "请手动刷新进度。"
                    : "请手动刷新进度，不会重复识别。"
                  : "稍后会自动刷新，不会重复识别。"}{" "}
                <IntakeTechnicalDetails code={pollFailure.code} />
              </div>
            )}
            {status.failure &&
              !confirmedExpired &&
              status.modelJob?.state !== "unknown" && (
                <div>
                  {status.failureDiagnostic &&
                  ["awaiting_confirmation", "failed"].includes(status.state)
                    ? describeIntakeFailure(
                        status.failureDiagnostic,
                        status.parseProgress,
                      )
                    : status.state === "awaiting_confirmation" &&
                        !status.draft &&
                        status.failure.code === "INVALID_INPUT"
                      ? "自动整理没完成。请填写标题，在原文件过期前保存到课程。"
                      : status.modelJob?.state === "complete" && !status.draft
                        ? "处理未完成，未生成可用的整理结果。"
                        : (errors[status.failure.code] ??
                          "处理未完成，可以更新状态。")}{" "}
                  <IntakeTechnicalDetails
                    code={
                      status.failureDiagnostic === "parser_timeout" &&
                      status.failure.code === "UNAVAILABLE"
                        ? "PARSER_TIMEOUT"
                        : status.failure.code
                    }
                  />
                </div>
              )}
            {status.failureDiagnostic &&
              !confirmedExpired &&
              ["source_characters", "request_bytes"].includes(
                status.failureDiagnostic,
              ) &&
              status.state === "awaiting_confirmation" &&
              status.modelJob?.state !== "unknown" && (
                <p>请在原文件过期前选好分类，保存到课程。</p>
              )}
            {(!compactReview ||
              readingFile ||
              recoveryOnly ||
              confirmedExpired ||
              pollFailure ||
              session.hasConflict ||
              status.failure ||
              status.modelJob?.state === "unknown") && (
              <button
                type="button"
                disabled={actionBusy}
                {...actionPendingProps(actionBusy)}
                data-first-practice={
                  compactReview ? "intake-review-action" : undefined
                }
                onClick={() => void refresh()}
              >
                <ControlIcon icon={RefreshCw} />
                {compactReview ? "刷新进度" : "读取最新状态"}
              </button>
            )}
            {readingFile && (
              <div className="intake-review-info">{savedStatusDetails}</div>
            )}
            {compactReview && !readingFile && !readyReview && (
              <details className="intake-review-info" open>
                <DisclosureSummary>文件保留时间和保存说明</DisclosureSummary>
                {savedStatusDetails}
                {!recoveryOnly &&
                  !confirmedExpired &&
                  !pollFailure &&
                  !session.hasConflict &&
                  !status.failure &&
                  status.modelJob?.state !== "unknown" && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void refresh()}
                    >
                      <ControlIcon icon={RefreshCw} />
                      {compactReview ? "刷新进度" : "读取最新状态"}
                    </button>
                  )}
              </details>
            )}
          </div>
          {session.retainedEdits && (
            <RetainedEdits
              draft={session.retainedEdits}
              courses={exactCourses}
            />
          )}

          {draft && status.state === "awaiting_confirmation" && (
            <div className="intake-draft">
              {!readyReview && (
                <h3>
                  {compactReview
                    ? "核对内容"
                    : status.draft
                      ? "3 · 核对整理草稿"
                      : "3 · 人工确认资料分类"}
                </h3>
              )}
              {!readyReview && (
                <p className="intake-help">
                  {status.draft
                    ? compactReview
                      ? "只保存勾选的待办。"
                      : "所选待办会随资料一起保存；可以编辑或取消选择全部待办。"
                    : storedSummary?.generateExercises === false
                      ? "请填写标题并保存到课程。这一步不会使用 AI。"
                      : status.document?.sourceUnit === "slide" &&
                          !status.modelJob &&
                          !status.failure &&
                          knownSummary?.generateExercises
                        ? "没有可用于生成练习的内容，请核对标题和课程后保存原件。"
                        : "请填写标题，在原文件过期前保存到课程。这次不会生成练习题或待办。"}
                  {!status.draft &&
                    status.document?.sourceUnit === "slide" &&
                    " 课件中的图片可能尚未识别，请对照原件。"}
                </p>
              )}
              {readyReview && (
                <ReviewReasons
                  reasons={reviewReasons.filter(
                    (reason) =>
                      ![
                        "MODEL_NOTES",
                        "TASK_SELECTION",
                        "CONFIDENCE_MEDIUM",
                      ].includes(reason),
                  )}
                />
              )}
              <fieldset className="intake-classification" disabled={!editable}>
                <legend>资料分类</legend>
                <div className="intake-fields">
                  <label className="intake-wide">
                    资料标题
                    <input
                      value={draft.classification.title}
                      maxLength={200}
                      required
                      aria-describedby={
                        editable && !draft.classification.title.trim()
                          ? `${uploadFormId}-title-help`
                          : undefined
                      }
                      onChange={(event) =>
                        edit((next) => {
                          next.classification.title = event.target.value;
                        })
                      }
                    />
                  </label>
                  {editable && !draft.classification.title.trim() && (
                    <p
                      id={`${uploadFormId}-title-help`}
                      className="intake-help intake-wide"
                    >
                      请填写资料标题。
                    </p>
                  )}
                  <label>
                    资料类型
                    <select
                      value={draft.classification.materialType}
                      onChange={(event) =>
                        edit((next) => {
                          next.classification.materialType = event.target
                            .value as Classification["materialType"];
                        })
                      }
                    >
                      {Object.entries(typeLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {compactReview ? (
                    <details
                      className="intake-review-info intake-wide intake-academic-details"
                      open={!readyReview || academicConflict}
                    >
                      <DisclosureSummary>学年、学期与教学周</DisclosureSummary>
                      <div className="intake-fields">{academicFields}</div>
                    </details>
                  ) : (
                    academicFields
                  )}
                </div>
              </fieldset>
              {!draft.classification.courseId && (
                <p className="intake-help">
                  选择已有课程或创建新课程后，才能确认保存。
                </p>
              )}
              {readyReview && questions.length > 0 && (
                <QuestionPreview questions={questions} />
              )}
              {draft.classification.evidence.length > 0 && (
                <Evidence evidence={draft.classification.evidence} />
              )}
              {draft.warnings.length > 0 &&
                (compactReview ? (
                  <details className="intake-review-info">
                    <DisclosureSummary>
                      识别提示 · {draft.warnings.length} 条
                    </DisclosureSummary>
                    <ul className="intake-warnings">
                      {draft.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <ul className="intake-warnings">
                    {draft.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                ))}

              {(!readyReview || draft.tasks.length > 0) && (
                <>
                  <h3>
                    资料中的待办建议 · 已选 {selectedCount} /{" "}
                    {draft.tasks.length}
                  </h3>
                  <p className="intake-help" role="status">
                    {selectedCount
                      ? `保存时将向任务中心添加 ${selectedCount} 项待办，请核对日期。`
                      : "本次只保存资料，不新增待办。"}
                    {draft.tasks.length > 0 && "勾选后可修改标题和日期。"}
                  </p>
                </>
              )}
              {selectedCount > 0 && (
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => {
                    for (const task of draft.tasks)
                      session.selectTask(task.draftTaskId, false);
                    render((v) => v + 1);
                  }}
                >
                  取消全部选择
                </button>
              )}
              {draft.tasks.map((task, index) => (
                <fieldset
                  key={task.draftTaskId}
                  className="intake-task"
                  disabled={!editable || !session.isSelected(task.draftTaskId)}
                >
                  <legend>
                    <label className="intake-selection">
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={session.isSelected(task.draftTaskId)}
                        onChange={(event) => {
                          if (!editable) return;
                          session.selectTask(
                            task.draftTaskId,
                            event.target.checked,
                          );
                          render((value) => value + 1);
                        }}
                      />
                      保存待办 {index + 1}
                    </label>
                  </legend>
                  <div className="intake-fields">
                    <label className="intake-wide">
                      待办标题
                      <input
                        value={task.title}
                        maxLength={200}
                        onChange={(event) =>
                          edit((next) => {
                            next.tasks[index].title = event.target.value;
                          })
                        }
                      />
                    </label>
                    <label>
                      类型
                      <select
                        value={task.kind}
                        onChange={(event) =>
                          edit((next) => {
                            next.tasks[index].kind = event.target
                              .value as TaskDraft["kind"];
                          })
                        }
                      >
                        {Object.entries(taskKinds).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <TaskDeadlineEditor
                      key={`${status.attempt}:${status.draft?.revision ?? status.revision}:${task.draftTaskId}`}
                      deadline={task.deadline}
                      compact={compactReview}
                      showValidation={
                        showDeadlineValidation &&
                        session.isSelected(task.draftTaskId)
                      }
                      original={
                        status.draft?.value.tasks.find(
                          (item) => item.draftTaskId === task.draftTaskId,
                        )?.deadline
                      }
                      onChange={(deadline) =>
                        edit((next) => {
                          next.tasks[index].deadline = deadline;
                        })
                      }
                    />
                    <label className="intake-wide">
                      说明
                      <textarea
                        value={task.body}
                        maxLength={4000}
                        rows={3}
                        onChange={(event) =>
                          edit((next) => {
                            next.tasks[index].body = event.target.value;
                          })
                        }
                      />
                    </label>
                  </div>
                  <Evidence evidence={task.evidence} />
                </fieldset>
              ))}
              {readyReview && (
                <details className="intake-review-info intake-file-details">
                  <DisclosureSummary>原文件与保存期限</DisclosureSummary>
                  {knownSummary && <p>{knownSummary.filename}</p>}
                  {savedStatusDetails}
                  {!recoveryOnly && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void refresh()}
                    >
                      <ControlIcon icon={RefreshCw} />
                      刷新进度
                    </button>
                  )}
                </details>
              )}
            </div>
          )}

          {pending && (
            <p className="intake-notice">
              本次保存尚未确认。编辑已保留，请先核对上次结果。
              {status.state === "committed" &&
                "资料已保存到课程，本次保存仍需核对。"}
            </p>
          )}
          {pendingOperation && (
            <p className="intake-notice">
              {foregroundChain.current?.pending
                ? "正在核对处理进度，请保留本页。"
                : "本次处理尚未确认。请先核对结果，再上传其他资料。"}
            </p>
          )}
          {session.hasConflict && (
            <div className="intake-notice">
              <p>请读取最新状态，再确认保留的编辑。</p>
              <button
                type="button"
                disabled={
                  busy ||
                  !refreshedConflict ||
                  status.state !== "awaiting_confirmation"
                }
                onClick={() => {
                  session.discardPendingConfirmation();
                  if (intakeId)
                    background.releaseRejectedConfirmation(intakeId, session);
                  setRefreshedConflict(false);
                  setError(null);
                  render((value) => value + 1);
                }}
              >
                <ControlIcon icon={Pencil} />
                保留修改，继续编辑
              </button>
            </div>
          )}

          {!session.receipt &&
            (actionsContainer
              ? createPortal(actionContent, actionsContainer)
              : actionContent)}

          {session.receipt && (
            <div className="intake-success" role="status">
              <strong>已确认保存到网站</strong>
              <p>资料与 {session.receipt.taskIds.length} 项待办已保存。</p>
              {onPractice && (
                <button
                  type="button"
                  onClick={() => onPractice(session.receipt!.materialVersionId)}
                >
                  <ControlIcon icon={ClipboardCheck} />
                  开始这份资料的练习
                </button>
              )}
              {onMaterial && (
                <button
                  type="button"
                  onClick={() =>
                    onMaterial(
                      session.receipt!.materialVersionId,
                      activeCourseId ??
                        draft?.classification.courseId ??
                        reviewCourseId,
                    )
                  }
                >
                  <ControlIcon icon={FileText} />
                  查看这份课程资料
                </button>
              )}
            </div>
          )}
          {status.state === "committed" && !session.receipt && !pending && (
            <p className="intake-help">
              当前上传已保存到课程；其他待处理操作仍需分别确认。
            </p>
          )}
          {canStartNew && (
            <div className="intake-actions">
              <button
                type="button"
                onClick={() => {
                  if (!inProgress.current) onStartNew?.();
                }}
              >
                <ControlIcon icon={Upload} />
                上传另一份资料
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function sourceLabel(source: Classification["evidence"][number]) {
  return source.unit === "slide"
    ? `第 ${source.page} 张幻灯片`
    : source.unit === "document"
      ? `文档 ${source.page}`
      : source.unit === "image"
        ? `图像 ${source.page}`
        : `第 ${source.page} 页`;
}

function QuestionPreview({
  questions,
}: {
  questions: NonNullable<AiDraft["recallQuestions"]>;
}) {
  const rows = questions.map((question, index) => (
    <li key={index}>
      <details>
        <DisclosureSummary>
          <span>{question.prompt}</span>
        </DisclosureSummary>
        {question.sources.map((source, position) => (
          <blockquote key={position}>
            <strong>{sourceLabel(source)}</strong> {source.excerpt}
          </blockquote>
        ))}
      </details>
    </li>
  ));
  return (
    <section className="intake-question-preview" aria-label="练习题预览">
      <h3>
        练习题 <span>{questions.length} 道</span>
      </h3>
      <ol>{rows.slice(0, 3)}</ol>
      {rows.length > 3 && (
        <details className="intake-review-info">
          <DisclosureSummary>查看其余 {rows.length - 3} 道题</DisclosureSummary>
          <ol start={4}>{rows.slice(3)}</ol>
        </details>
      )}
    </section>
  );
}

function Evidence({ evidence }: { evidence: Classification["evidence"] }) {
  return (
    <details className="intake-evidence">
      <DisclosureSummary>查看材料依据</DisclosureSummary>
      {evidence.map((source, index) => (
        <blockquote key={index}>
          <span>{sourceLabel(source)}</span>
          <p>{source.excerpt}</p>
        </blockquote>
      ))}
    </details>
  );
}
