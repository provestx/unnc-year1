"use client";
import { ReviewReasons } from "./ReviewReasons";
import { intakeReviewReasons } from "../../lib/intake/review";
import { createPortal } from "react-dom";
import { ArchivedIntakeDetails } from "./ArchivedIntakeDetails";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { TaskDeadlineEditor } from "./TaskDeadlineEditor";
import {
  pendingAcceptance,
  retainAcceptance,
  clearAcceptance,
} from "../../lib/intake/background-acceptance";
import { preparePdfUpload } from "../../lib/intake/pdf-upload";
import { uploadErrorMessage } from "../../lib/intake/upload-error";

export type IntakePanelProps = {
  uploadKind?: "schedule" | "material";
  principal: TrustedPrincipal | null;
  exactCourses: readonly CourseIdentity[];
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
  committed: "此上传已入库",
  failed: "处理失败",
  cancelled: "已取消",
  reclaim_pending: "暂存文件等待回收",
  reclaimed: "暂存文件已回收",
};
const typeLabels: Record<Classification["materialType"], string> = {
  "course-guide": "课程指南",
  lecture: "课件",
  seminar: "研讨课",
  tutorial: "辅导课",
  reading: "阅读资料",
  "my-notes": "我的笔记",
  transcript: "课堂转录",
  "coursework-brief": "作业要求",
  rubric: "评分标准",
  exam: "考试资料",
  "formula-sheet": "公式表",
  other: "其他",
};
const taskKinds: Record<TaskDraft["kind"], string> = {
  assignment: "作业",
  quiz: "测验",
  exam: "考试",
  preparation: "准备",
  administrative: "行政事务",
  event: "活动",
  other: "其他",
};
const terms: Record<NonNullable<Classification["term"]>, string> = {
  semester_1: "第一学期",
  semester_2: "第二学期",
  summer: "暑期",
  other: "其他学期",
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
  UNSAFE_OUTPUT: "草稿未通过内容验证。可以先人工确认资料分类。",
  MODEL_DISABLED: "自动整理暂未启用。可以人工确认资料分类，不添加待办。",
  USAGE_LIMIT:
    "今日或本月的平台 AI 额度已用完。原件和已有草稿仍保留，请次日或下月重新识别。",
  RECLAIMED: "暂存文件已回收，请重新上传。",
  UNAVAILABLE: "服务暂时不可用，请稍后重试。",
  NETWORK_ERROR: "连接中断，结果尚未确认。请保留本页并重试同一次操作。",
  INVALID_RESPONSE:
    "响应未通过验证，结果尚未确认。请保留本页并重试同一次操作。",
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
  principal,
  exactCourses: providedCourses,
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
  const [selectedCourseId, setSelectedCourseId] = useState<string | undefined>(
    undefined,
  );
  const activeCourseId =
    selectedCourseId ??
    (exactCourses.length === 1 ? exactCourses[0].courseId : undefined);
  const selectedCourse = exactCourses.find(
    (course) => course.courseId === activeCourseId,
  );
  const [courseChoiceTouched, setCourseChoiceTouched] = useState(false);
  const [newCourse, setNewCourse] = useState(false);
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
  const [session] = useState(
    () => new IntakeSession(client, { courses: exactCourses, accountId }),
  );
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
  const [pollFailure, setPollFailure] = useState<{
    code: string;
    stopped: boolean;
  } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [generateExercises, setGenerateExercises] = useState(false);
  const [fileSelectionVersion, setFileSelectionVersion] = useState(0);
  const [protectionId] = useState(() => crypto.randomUUID());
  const protectionVersion = useRef(0);
  const previousProtectedContent = useRef<string | null>(null);
  const [pendingUpload, setPendingUpload] = useState<{
    operationId: string;
    file: File;
    images?: File[];
    autoProcess?: { courseId: string; generateExercises: boolean };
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
  const fileInput = useRef<HTMLInputElement>(null);
  const status = session.current;
  const draft = session.editedDraft;
  const pending = session.pendingConfirmation;
  const recognitionNeedsReview = Boolean(
    status?.state === "awaiting_confirmation" &&
    status.modelJob?.state === "complete" &&
    status.draft,
  );
  const protectedContents = Boolean(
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
    void session.load(intakeId).then(
      () => {
        if (active) {
          setStoredReadBusy(false);
          render((value) => value + 1);
        }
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
  }, [intakeId, accountId, session, storedReadRetry]);
  const recordState = status?.state;
  useEffect(() => {
    if (recordState) onRecordState?.(recordState);
  }, [recordState, onRecordState]);
  useEffect(() => {
    if (
      !status ||
      actionBusy ||
      (!["staged", "validating", "parsing"].includes(status.state) &&
        !["queued", "running"].includes(status.modelJob?.state ?? ""))
    )
      return;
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
        setPollFailure({ code, stopped });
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
  }, [status, actionBusy, session]);

  useEffect(() => {
    if (!editable || !draft || activeCourseId === undefined) return;
    const course = exactCourses.find(
      (item) => item.courseId === activeCourseId,
    );
    const classification = draft.classification;
    if (
      classification.courseId === (course?.courseId ?? null) &&
      (!course ||
        (classification.academicYear === course.academicYear &&
          classification.term === course.term))
    )
      return;
    const next = structuredClone(draft);
    next.classification.courseId = course?.courseId ?? null;
    if (course) {
      next.classification.academicYear = course.academicYear;
      next.classification.term = course.term;
    }
    session.setEditedDraft(next);
    // The editor lives in the external IntakeSession; reflect its local update.
    render((value) => value + 1);
  }, [draft, editable, activeCourseId, exactCourses, session]);

  const run = async (action: () => Promise<void>) => {
    if (inProgress.current || foregroundRequest.current) return;
    inProgress.current = true;
    setBusy(true);
    setError(null);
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
  const confirm = () =>
    run(async () => {
      if (
        !canConfirm ||
        pendingOperation ||
        (status?.modelJob?.state === "unknown" && !pending)
      )
        return;
      const receipt = await session.confirm();
      if (alive.current) onCommitted?.(receipt);
    });
  const canContinueStored =
    !recoveryOnly &&
    backgroundPhase !== "accepted" &&
    accountId &&
    status &&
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
          generateExercises:
            uploadKind === "schedule" ? false : generateExercises,
        },
      };
      backgroundAttempt.current = input;
      retainAcceptance(accountId!, input);
      setBackgroundNotice("正在提交云端，尚未确认受理…");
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
            ? "云端受理结果尚未确认，请核对上次操作；不会重新上传原件。"
            : "云端未受理，请核对课程和最新状态后再试。",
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
        "云端已受理，将继续处理；可以关闭窗口，稍后在资料页查看进度。",
      );
      onStatusChanged?.();
      render((value) => value + 1);
    });

  const actionContent = status ? (
    <div className="intake-actions">
      {canContinueStored && (
        <>
          <label>
            归档课程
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
            按所选课程整理并归档；需要核对的内容会保留，等待你确认。
          </p>
          <button
            type="button"
            className="intake-primary"
            disabled={
              actionBusy ||
              !canUpload ||
              (!activeCourseId && !backgroundAttempt.current)
            }
            onClick={() => void continueStored()}
          >
            {actionBusy
              ? "正在提交云端…"
              : backgroundAttempt.current
                ? "核对上次后台受理"
                : "交给云端继续处理"}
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
      {!pendingOperation &&
        (status.state === "awaiting_confirmation" || pending) && (
          <button
            type="button"
            className="intake-primary"
            disabled={
              busy ||
              !canConfirm ||
              session.hasConflict ||
              (status.modelJob?.state === "unknown" && !pending) ||
              (!pending &&
                (!editable || !draft?.classification.courseId || newCourse))
            }
            onClick={() => void confirm()}
          >
            {busy
              ? "正在保存，结果待确认…"
              : pending
                ? "确认上次保存结果"
                : "确认保存资料与所选待办"}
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
              Boolean(pending) ||
              ["queued", "running", "unknown"].includes(
                status.modelJob?.state ?? "",
              )
            }
            onClick={() => void performOperation("draft")}
          >
            尝试自动整理
          </button>
        )}
      {!pendingOperation &&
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
                recoveryOnly &&
                !window.confirm(
                  "结束等待后，原件仍保留；上次识别的费用仍待确认，不会重新识别或退额。若结果稍后到达，将不再自动归档。确认结束等待？",
                )
              )
                return;
              void performOperation("cancel");
            }}
          >
            {recoveryOnly ? "结束等待，保留原件" : "取消处理"}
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
              Boolean(pending) ||
              status.modelJob?.state === "unknown"
            }
            onClick={() => void performOperation("resume")}
          >
            重新验证并恢复
          </button>
        )}
    </div>
  ) : null;
  if (intakeId && !status)
    return (
      <section
        className="intake-panel intake-stored-loading"
        aria-busy={storedReadBusy}
      >
        {storedReadBusy ? (
          <>
            <p role="status">正在读取资料记录…</p>
            <div className="intake-loading-skeleton" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          </>
        ) : (
          <div role="alert">
            <p>资料记录读取失败，尚不能判断归档状态。</p>
            <p>
              {error?.message} {error?.code}
            </p>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStoredReadBusy(true);
                setStoredReadRetry((value) => value + 1);
              }}
            >
              重新读取资料记录
            </button>
          </div>
        )}
      </section>
    );
  if (
    intakeId &&
    status?.state === "committed" &&
    !pending &&
    !pendingOperation
  )
    return (
      <>
        <ArchivedIntakeDetails
          key={status.intakeId}
          status={status}
          courses={exactCourses}
          csrfToken={csrfToken ?? ""}
          onPractice={onPractice}
          onMaterial={onMaterial}
        />
        {session.retainedEdits && (
          <details>
            <summary>保留的未确认编辑副本（只读）</summary>
            <pre>{JSON.stringify(session.retainedEdits, null, 2)}</pre>
          </details>
        )}
      </>
    );
  return (
    <section className="intake-panel" aria-labelledby="intake-title">
      {backgroundNotice && (
        <p role="status" className="intake-notice">
          {backgroundNotice}
        </p>
      )}
      <header className="intake-header">
        <div>
          <h2 id="intake-title">
            {recoveryOnly ? "核对已有资料" : "上传资料"}
          </h2>
          <p>
            {recoveryOnly
              ? "读取上次状态 → 核对已有草稿 → 确认归档。"
              : queueUploads
                ? "选择资料与课程 → 加入处理队列 → 自动整理归档。"
                : "选择资料 → 选择或新建课程 → 识别核对 → 保存。"}
          </p>
        </div>
        {status && (
          <span className="intake-state" role="status">
            {session.receipt
              ? stateLabels.committed
              : status.modelJob?.state === "queued"
                ? "草稿等待处理"
                : status.modelJob?.state === "running"
                  ? "正在整理草稿"
                  : status.modelJob?.state === "unknown"
                    ? "处理异常，结果待确认"
                    : stateLabels[status.state]}
          </span>
        )}
      </header>

      {!canUpload && (
        <p className="intake-notice">
          当前账号不能上传或确认新资料。请使用已获得上传权限的正式账号。
        </p>
      )}
      {canUpload && exactCourses.length === 0 && (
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
            void run(async () => {
              if (!file || !selectedCourse)
                throw new IntakeClientError("INVALID_INPUT");
              const upload = pendingUpload ?? {
                operationId: crypto.randomUUID(),
                file,
                images: await preparePdfUpload(file),
                ...(queueUploads
                  ? {
                      autoProcess: {
                        courseId: selectedCourse.courseId,
                        generateExercises:
                          uploadKind === "schedule" ? false : generateExercises,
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
                          failure.uploadResource?.stage === "preflight"))))
                )
                  setPendingUpload(null);
                throw failure;
              }
              if (!alive.current) return;
              if (upload.autoProcess) {
                setPendingUpload(null);
                setFile(null);
                setCourseChoiceTouched(false);
                if (fileInput.current) fileInput.current.value = "";
                onProtectionChange?.(false, []);
                onIntakeIdChange?.(next.intakeId);
                onQueued?.(next.intakeId);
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
          <label className="intake-file">
            <span>1 · 选择课件或截图</span>
            <input
              ref={fileInput}
              autoFocus={focusUpload}
              type="file"
              accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg"
              disabled={busy || Boolean(pendingUpload)}
              onChange={(event) => {
                setFileSelectionVersion((value) => value + 1);
                setFile(event.target.files?.[0] ?? null);
              }}
            />
          </label>
          <p className="intake-help">
            支持 PDF、PPTX、DOCX、PNG/JPEG；识别内容会发送给
            DeepSeek，管理员可按审计规则查看正文。
          </p>
          <p className="intake-help">
            PNG/JPEG 最多 8 MiB，且不超过 4,000 万像素。扫描 PDF
            原件与识别截图合计最多 20 MiB。
          </p>
          <details className="intake-help">
            <summary>了解文件限制与隐私</summary>
            <p>
              PDF、PPTX、DOCX 最多 20 MiB，PNG/JPEG 最多 8 MiB。扫描 PDF
              只识别前 8 页，截图合计最多 8 MiB，原件与截图合计最多 20 MiB。
              {queueUploads
                ? "AI 整理归档后仍请核对文字、分类和截止时间。"
                : "请核对识别文字、课程与截止时间后再保存。"}
              不要上传他人的个人信息、成绩或证件；原件保持私有，未经验证的内容不会共享。
            </p>
          </details>
        </form>
      )}

      {canUpload &&
        !session.receipt &&
        status?.state !== "committed" &&
        (!recoveryOnly ||
          (status?.draft &&
            !["queued", "running", "unknown"].includes(
              status.modelJob?.state ?? "",
            ))) && (
          <fieldset
            className="intake-course-step"
            disabled={
              busy ||
              Boolean(pendingUpload) ||
              Boolean(pending) ||
              Boolean(pendingOperation)
            }
          >
            <legend>2 · 选择或新建课程</legend>
            <label>
              课程
              <select
                aria-label="课程"
                value={
                  newCourse
                    ? "__new__"
                    : (activeCourseId ?? draft?.classification.courseId ?? "")
                }
                onChange={(event) => {
                  setCourseChoiceTouched(true);
                  setNewCourse(event.target.value === "__new__");
                  setSelectedCourseId(
                    event.target.value === "__new__" ? "" : event.target.value,
                  );
                }}
              >
                <option value="">请选择课程</option>
                <option value="__new__">＋ 新建课程</option>
                {exactCourses.map((course) => (
                  <option key={course.courseId} value={course.courseId}>
                    {course.code ? course.code + " · " : ""}
                    {course.name} · {course.academicYear} {terms[course.term]}
                  </option>
                ))}
              </select>
            </label>
            {(newCourse || !exactCourses.length) && (
              <CourseCreator
                key={status?.intakeId ?? "new"}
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
                  setCreatedCourses((next) => [...next, course]);
                  setSelectedCourseId(course.courseId);
                  setNewCourse(false);
                  onCourseCreated?.(course);
                }}
              />
            )}
            <p className="intake-help">
              {queueUploads && !status
                ? "资料会归档到这里选择的课程，只保存在你的账号中。"
                : "课程只保存在你的账号中。整理期间也可调整课程；不会重新触发识别。"}
            </p>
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
              checked={generateExercises}
              disabled={busy || Boolean(pendingUpload)}
              onChange={(event) => setGenerateExercises(event.target.checked)}
            />
            <span>
              <strong>同时生成练习题</strong>
              <small>不勾选时仍识别、整理并归档资料，不生成练习题。</small>
            </span>
          </label>
        )}
      {!status && !intakeId && canUpload && (
        <div className="intake-actions">
          <button
            type="submit"
            form={uploadFormId}
            className="intake-primary"
            disabled={busy || !file || !selectedCourse || newCourse}
          >
            {pendingUpload
              ? "重试同一次上传"
              : busy
                ? "正在上传…"
                : queueUploads
                  ? "上传并加入队列"
                  : "上传并读取"}
          </button>
          <p className="intake-help">
            {!file
              ? "先选择文件。"
              : !selectedCourse || newCourse
                ? "选择或创建课程后，即可开始识别。"
                : queueUploads
                  ? "上传成功后进入处理队列，离开页面也会继续整理。"
                  : "3 · 识别完成后核对草稿，再确认保存。"}
          </p>
        </div>
      )}

      {error && (
        <p className="intake-error" role="alert">
          {(!status && !intakeId
            ? uploadErrorMessage(error, Boolean(pendingUpload))
            : null) ??
            errors[error.code] ??
            "处理未完成，请稍后重试。"}{" "}
          <span className="intake-error-code">{error.code}</span>
          {error.status !== null && <span> · HTTP {error.status}</span>}
          {error.requestId && (
            <small className="intake-error-request">
              错误编号：{error.requestId}
            </small>
          )}
        </p>
      )}

      {status && (
        <>
          <div className="intake-status-detail">
            <p>
              {session.receipt || status.state === "committed" ? (
                "资料已转为正式保存。"
              ) : (
                <>
                  暂存保留至{" "}
                  <time dateTime={status.retentionUntil}>
                    {status.retentionUntil}
                  </time>
                  ，确认后正式保存。
                </>
              )}
            </p>
            {recognitionNeedsReview && (
              <div className="intake-notice" role="status">
                <p>
                  识别完成，请核对后归档。草稿和已生成题目已保留；确认使用已有结果，无需重新识别。
                </p>
                {(status.draft?.value.recallQuestions?.length ?? 0) > 0 && (
                  <p>
                    已保留 {status.draft!.value.recallQuestions!.length}{" "}
                    道练习题，确认归档时一并保存。
                  </p>
                )}
                <ReviewReasons
                  reasons={intakeReviewReasons(
                    status!.draft!.value,
                    exactCourses.find(
                      (course) => course.courseId === reviewCourseId,
                    ) ?? selectedCourse,
                  )}
                />
              </div>
            )}
            {status.modelJob?.state === "unknown" && (
              <p className="intake-notice" role="status">
                {recoveryOnly && status.state === "cancelled"
                  ? "此记录已结束等待，原件仍保留。上次识别和费用仍待确认，不会重新识别或自动退额。"
                  : "处理异常，结果待确认。资料仍保留，请读取最新状态核对；为避免重复识别，不会自动重发，也不会自动退额。"}
              </p>
            )}
            {status.modelJob?.state === "unknown" && onDismiss && (
              <div className="intake-notice">
                <p>
                  关闭面板只收起此窗口，不会取消识别或放弃晚到结果；不会重新识别或退额。结果仍可能无法找回，请稍后核对。
                </p>
                <button type="button" onClick={onDismiss}>
                  暂不处理，关闭面板
                </button>
              </div>
            )}
            {pollFailure && (
              <p className="intake-error" role="alert">
                暂时无法读取处理进度，以上是最后确认的状态。
                {pollFailure.stopped
                  ? recoveryOnly
                    ? "自动读取已暂停，请点击“核对上次识别结果”；不会重新识别。"
                    : "自动读取已暂停，请点击“读取最新状态”；不会重新识别。"
                  : "正在稍后重新读取；不会重新识别。"}{" "}
                <span className="intake-error-code">{pollFailure.code}</span>
              </p>
            )}
            {status.failure &&
              status.modelJob?.state !== "unknown" &&
              !recognitionNeedsReview && (
                <p>
                  {errors[status.failure.code] ??
                    "文件处理未完成，可以读取最新状态或重新处理。"}{" "}
                  <span className="intake-error-code">
                    {status.failure.code}
                  </span>
                </p>
              )}
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void refresh()}
            >
              {recoveryOnly ? "核对上次识别结果" : "读取最新状态"}
            </button>
            {intakeId && !foregroundChain.current && (
              <p className="intake-notice">
                {recoveryOnly
                  ? "已读取上次保存的状态。有草稿时可核对后确认归档；结果未确认时只核对，不重新发起识别。"
                  : "已恢复上次上传的只读状态；刷新页面不会自动重新识别，也不会自动退额。"}
              </p>
            )}
          </div>
          {session.retainedEdits && (
            <details className="intake-notice">
              <summary>上一轮编辑副本（只读）</summary>
              <p>
                已保留旧编辑。新解析或新草稿需要重新核对；旧任务编号和依据不会自动套入。
              </p>
              <pre>{JSON.stringify(session.retainedEdits, null, 2)}</pre>
            </details>
          )}

          {draft && status.state === "awaiting_confirmation" && (
            <div className="intake-draft">
              <h3>
                {status.draft ? "3 · 核对整理草稿" : "3 · 人工确认资料分类"}
              </h3>
              {status.draft &&
                status.document?.visualPageCount !== undefined &&
                (status.document.unitCount ?? 0) >
                  status.document.visualPageCount && (
                  <p className="intake-notice">
                    只识别了前8页。请核对识别内容；其余页面尚未识别。
                  </p>
                )}
              <p className="intake-help">
                {status.draft
                  ? "所选待办会随资料一起保存；可以编辑或取消选择全部待办。"
                  : "自动草稿暂不可用。可以先保存资料；没有可核验任务来源时不新增待办。"}
              </p>
              <fieldset disabled={!editable}>
                <legend>资料分类</legend>
                <div className="intake-fields">
                  <label>
                    学年
                    <input
                      value={draft.classification.academicYear ?? ""}
                      placeholder="2026-2027"
                      maxLength={9}
                      onChange={(event) =>
                        edit((next) => {
                          next.classification.academicYear =
                            event.target.value || null;
                          if (
                            exactCourses.find(
                              (course) =>
                                course.courseId ===
                                next.classification.courseId,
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
                              (course) =>
                                course.courseId ===
                                next.classification.courseId,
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
                  <label className="intake-wide">
                    资料标题
                    <input
                      value={draft.classification.title}
                      maxLength={200}
                      onChange={(event) =>
                        edit((next) => {
                          next.classification.title = event.target.value;
                        })
                      }
                    />
                  </label>
                </div>
              </fieldset>
              {!draft.classification.courseId && (
                <p className="intake-help">
                  选择已有课程或创建新课程后，才能确认保存。
                </p>
              )}
              {draft.classification.evidence.length > 0 && (
                <Evidence evidence={draft.classification.evidence} />
              )}
              {draft.warnings.length > 0 && (
                <ul className="intake-warnings">
                  {draft.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              )}

              <h3>
                待办（
                {
                  draft.tasks.filter((task) =>
                    session.isSelected(task.draftTaskId),
                  ).length
                }{" "}
                项已选择）
              </h3>
              {draft.tasks.length === 0 && (
                <p className="intake-help">本次只保存资料，不新增待办。</p>
              )}
              {draft.tasks.map((task, index) => (
                <fieldset
                  key={task.draftTaskId}
                  className="intake-task"
                  disabled={!editable}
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
            </div>
          )}

          {pending && (
            <p className="intake-notice">
              本次保存结果尚未确认。编辑已暂时锁定；确认上次结果会复用相同操作编号和内容，不创建新的保存。
              {status.state === "committed" &&
                "服务端显示已入库，仍需核对本次回执。"}
            </p>
          )}
          {pendingOperation && (
            <p className="intake-notice">
              {foregroundChain.current?.pending
                ? "本次处理结果尚未确认，正在读取进度；不会自动重发或退额。请保留本页。"
                : "本次处理尚无有效回执。核对上次结果会复用原操作编号，不创建新的操作；核对完成后再上传其他资料。"}
            </p>
          )}
          {session.hasConflict && (
            <div className="intake-notice">
              <p>请先读取最新状态，核对后再用保留的编辑重新确认。</p>
              <button
                type="button"
                disabled={
                  busy ||
                  !refreshedConflict ||
                  status.state !== "awaiting_confirmation"
                }
                onClick={() => {
                  session.discardPendingConfirmation();
                  setRefreshedConflict(false);
                  setError(null);
                  render((value) => value + 1);
                }}
              >
                保留编辑，重新核对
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
                  开始这份资料的练习
                </button>
              )}
              {onMaterial && (
                <button
                  type="button"
                  onClick={() => onMaterial(session.receipt!.materialVersionId)}
                >
                  查看这份归档资料
                </button>
              )}
              {session.receipt.contributor && (
                <span className="intake-contributor">
                  首位贡献者 ·{" "}
                  {"deleted" in session.receipt.contributor
                    ? "匿名"
                    : session.receipt.contributor.displayName}
                </span>
              )}
            </div>
          )}
          {status.state === "committed" && !session.receipt && !pending && (
            <p className="intake-help">
              当前上传已入库。此状态记录不替代其他操作的确认回执。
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
                上传另一份资料
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Evidence({ evidence }: { evidence: Classification["evidence"] }) {
  return (
    <details className="intake-evidence">
      <summary>查看材料依据</summary>
      {evidence.map((source, index) => (
        <blockquote key={index}>
          <span>
            {source.unit === "slide"
              ? `第 ${source.page} 张幻灯片`
              : source.unit === "document"
                ? `文档 ${source.page}`
                : source.unit === "image"
                  ? `图像 ${source.page}`
                  : `第 ${source.page} 页`}
          </span>
          <p>{source.excerpt}</p>
        </blockquote>
      ))}
    </details>
  );
}
