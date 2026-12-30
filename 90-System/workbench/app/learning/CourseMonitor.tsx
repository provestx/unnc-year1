"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  useIdleMemoryWarm,
  useMemoryRead,
} from "../../hooks/use-retained-state";
import { readSharedCourseCatalog } from "../../lib/materials/course-catalog-read";
import {
  READ_SCOPE_REQUEST,
  PrivateReadScopeError,
  scopedPrivateReadResponse,
} from "../../lib/private-read-scope";
import { z } from "zod";
import {
  BookOpen,
  Calendar,
  CircleHelp,
  ClipboardCheck,
  Clock,
  FileText,
  FolderOpen,
  History,
  LayoutGrid,
  ListChecks,
  MessageCircleQuestion,
  Pencil,
  RefreshCw,
  RotateCcw,
  Target,
  type LucideIcon,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../../components/ui/breadcrumb";
import { Badge } from "../../components/ui/badge";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { ActionPendingLabel } from "../../components/action-control";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { ContentLoading } from "../../components/content-loading";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  boundedLearningJson,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
} from "../../lib/learning/response-capacity";
import { canUsePrivateLearning } from "../../lib/learning/client";
import {
  masteryDashboardSchema,
  type MasteryDashboard,
  type MasteryTaskCell,
  type MasteryTaskKey,
} from "../../lib/learning/dashboard";
import {
  cellStatusLabel,
  cellSummary,
  emptyDashboardNextStep,
  formatAccuracy,
  masteryReadMessage,
  masteryTaskLabels,
} from "../../lib/learning/dashboard-view";
import "./course-monitor.css";

const coursesSchema = z.object({
  courses: z
    .array(z.object({ courseId: uuid, name: z.string(), code: z.string() }))
    .max(1000),
});
const courseLabel = (course: { code: string; name: string }) => {
  const code = course.code.trim();
  const name = course.name.trim();
  if (!code) return name;
  if (!name || code.toLowerCase() === name.toLowerCase()) return code;
  return `${code} · ${name}`;
};
const discardIdentityFailure = (error: unknown) =>
  error instanceof PrivateReadScopeError ||
  (error instanceof Error &&
    "status" in error &&
    (error.status === 401 ||
      (error.status === 403 && "code" in error && error.code === "FORBIDDEN")));

async function loadDashboard(
  accountId: string,
  grantRevision: string,
  signal: AbortSignal,
  courseId?: string,
): Promise<MasteryDashboard> {
  const scope = { ownerId: accountId, grantRevision };
  const response = scopedPrivateReadResponse(
    await fetch(
      "/api/local/v2/learning/dashboard" +
        (courseId ? `?${new URLSearchParams({ courseId })}` : ""),
      {
        credentials: "same-origin",
        cache: "no-store",
        headers: { [READ_SCOPE_REQUEST]: "1" },
        signal,
      },
    ),
    scope,
    () => (signal.aborted ? null : scope),
  );
  if (!response.ok) {
    let code = "";
    try {
      const body = (await response.clone().json()) as {
        error?: { code?: string };
      };
      code = body.error?.code ?? "";
    } catch {
      code = "";
    }
    throw Object.assign(new Error(masteryReadMessage(response.status, code)), {
      status: response.status,
      code,
    });
  }
  return z
    .object({
      contractVersion: z.literal("unnc-stage2-v1"),
      dashboard: masteryDashboardSchema,
    })
    .parse(
      await boundedLearningJson(response, LEARNING_SESSION_RESPONSE_MAX_BYTES),
    ).dashboard;
}

async function loadMonitorCourses(
  accountId: string,
  grantRevision: string,
  csrfToken: string,
  signal: AbortSignal,
  force = false,
) {
  return coursesSchema.parse(
    await readSharedCourseCatalog(
      { accountId, grantRevision, csrfToken },
      signal,
      { force },
    ),
  ).courses;
}

export function WarmCourseMonitor({
  principal,
  csrfToken,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
}) {
  const accountId = principal.kind === "account" ? principal.accountId : "";
  const grantRevision =
    principal.kind === "account" ? principal.grantRevision : "";
  const loadScopedDashboard = useCallback(
    (signal: AbortSignal) => loadDashboard(accountId, grantRevision, signal),
    [accountId, grantRevision],
  );
  const loadCourses = useCallback(
    (signal: AbortSignal) =>
      loadMonitorCourses(accountId, grantRevision, csrfToken, signal),
    [accountId, grantRevision, csrfToken],
  );
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  useIdleMemoryWarm(
    `learning:dashboard:${accountId}`,
    accountId,
    loadScopedDashboard,
    eligible,
    30_000,
    discardIdentityFailure,
  );
  useIdleMemoryWarm(
    `courses:monitor:${accountId}`,
    accountId,
    loadCourses,
    eligible,
    30_000,
    discardIdentityFailure,
  );
  return null;
}

function cellBadgeVariant(status: MasteryTaskCell["status"]) {
  switch (status) {
    case "overdue":
      return "destructive" as const;
    case "today":
      return "default" as const;
    case "future":
      return "secondary" as const;
    default:
      return "outline" as const;
  }
}

const masteryCellIcons: Record<MasteryTaskKey, LucideIcon> = {
  understand: CircleHelp,
  check: ClipboardCheck,
  followup: MessageCircleQuestion,
  review: RotateCcw,
  recall: Pencil,
  questions: ListChecks,
};

function cellProgress(cell: MasteryTaskCell) {
  if (cell.accuracy != null) return cell.accuracy;
  if (cell.questionCount && cell.questionCount > 0)
    return Math.min(
      100,
      Math.round(
        (100 * Math.min(cell.attemptCount, cell.questionCount)) /
          cell.questionCount,
      ),
    );
  return cell.attemptCount > 0 ? 100 : 0;
}

export function CourseMonitor({
  principal,
  csrfToken,
  courseId = "",
  materialVersionId = "",
  onMaterials,
  onMaterial,
  onPractice,
  onHistory,
  onCourseChange,
  onOpenReview,
  onDrill,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  courseId?: string;
  materialVersionId?: string;
  onMaterials: (course: string) => void;
  onMaterial: (material: string, course?: string) => void;
  onPractice: (
    material: string,
    entry?: "initial" | "review" | "recall",
  ) => void;
  onReport?: (sessionId: string, answerId: string) => void;
  onHistory: () => void;
  onCourseChange?: (course: string) => void;
  onSelectMaterial?: (material: string, course: string) => void;
  onOpenReview: (sessionId: string) => void;
  onDrill?: (material: string) => void;
}) {
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  const accountKey =
    principal.kind === "account" ? principal.accountId : "unavailable";
  const scopedCourse = uuid.safeParse(courseId).success ? courseId : "";
  const forceCourseRead = useRef(false);
  const dashboardRead = useMemoryRead<MasteryDashboard>(
    `learning:dashboard:${accountKey}:${scopedCourse}`,
    (signal) => {
      if (principal.kind !== "account")
        throw new Error("Monitor access unavailable");
      return loadDashboard(
        principal.accountId,
        principal.grantRevision,
        signal,
        scopedCourse || undefined,
      );
    },
    {
      enabled: eligible,
      timeoutMs: 30_000,
      discardOnError: discardIdentityFailure,
    },
  );
  const courseRead = useMemoryRead(
    `courses:monitor:${accountKey}`,
    async (signal) => {
      if (principal.kind !== "account")
        throw new Error("Course access unavailable");
      const force = forceCourseRead.current;
      forceCourseRead.current = false;
      return loadMonitorCourses(
        principal.accountId,
        principal.grantRevision,
        csrfToken,
        signal,
        force,
      );
    },
    {
      enabled: eligible,
      timeoutMs: 30_000,
      discardOnError: discardIdentityFailure,
    },
  );
  const [rowChoices, setRowChoices] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const result = dashboardRead.value ?? null;
  const targetTitle = useRef<HTMLButtonElement>(null);
  const landing = useRef<AbortController | null>(null);
  const hasTarget =
    !!materialVersionId &&
    !!result?.materials.some(
      (row) => row.materialVersionId === materialVersionId,
    );
  // A report or material opens a specific row. Do not interrupt someone who
  // has already moved on while the dashboard was loading, or a history return.
  useLayoutEffect(() => {
    if (!materialVersionId || window.history.state?.workbenchScrollY > 0)
      return;
    const intent = new AbortController();
    landing.current = intent;
    const cancel = () => intent.abort();
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"])
      window.addEventListener(name, cancel, {
        signal: intent.signal,
        capture: true,
        passive: true,
      });
    return cancel;
  }, [materialVersionId]);
  useEffect(() => {
    const intent = landing.current;
    if (!hasTarget || !intent || intent.signal.aborted) return;
    const frame = requestAnimationFrame(() => {
      const title = targetTitle.current;
      if (!title || intent.signal.aborted) return;
      intent.abort();
      title.focus({ preventScroll: true });
      title.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [hasTarget, materialVersionId]);
  const courses = courseRead.value ?? [];
  const loading = dashboardRead.loading || courseRead.loading;
  const updating = Boolean(result) && dashboardRead.loading;
  const error = dashboardRead.error
    ? dashboardRead.error instanceof Error && dashboardRead.error.message
      ? dashboardRead.error.message
      : masteryReadMessage(0)
    : courseRead.error
      ? masteryReadMessage(0)
      : "";
  const refresh = () => {
    beginPending(() => {
      forceCourseRead.current = true;
      dashboardRead.refresh();
      courseRead.refresh();
    });
  };
  const openCell = (
    materialVersionId: string,
    course: string | null,
    cell: MasteryTaskCell,
  ) => {
    const courseId = course ?? "";
    const go: Record<MasteryTaskKey, () => void> = {
      understand: () => onMaterial(materialVersionId, courseId || undefined),
      check: () => onPractice(materialVersionId, "initial"),
      followup: () =>
        onDrill
          ? onDrill(materialVersionId)
          : onPractice(materialVersionId, "recall"),
      review: () =>
        cell.sessionId
          ? onOpenReview(cell.sessionId)
          : onPractice(materialVersionId, "review"),
      recall: () => onPractice(materialVersionId, "recall"),
      questions: () => onMaterial(materialVersionId, courseId || undefined),
    };
    go[cell.key]();
  };
  if (!eligible)
    return <p role="status">正在确认学习记录读取权限，请刷新重试。</p>;
  return (
    <section
      className="course-monitor mastery-dashboard"
      aria-label="掌握情况"
      aria-busy={loading}
    >
      <header className="monitor-toolbar">
        <Breadcrumb className="monitor-breadcrumb" aria-label="掌握情况路径">
          <BreadcrumbList>
            <BreadcrumbItem>
              {scopedCourse ? (
                <BreadcrumbLink asChild>
                  <button type="button" onClick={() => onCourseChange?.("")}>
                    <ControlIcon icon={LayoutGrid} />
                    全部课程
                  </button>
                </BreadcrumbLink>
              ) : (
                <BreadcrumbPage>课程掌握情况</BreadcrumbPage>
              )}
            </BreadcrumbItem>
            {scopedCourse && (
              <>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>
                    {courses.find((course) => course.courseId === scopedCourse)
                      ? courseLabel(
                          courses.find(
                            (course) => course.courseId === scopedCourse,
                          )!,
                        )
                      : "本课程"}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </>
            )}
          </BreadcrumbList>
        </Breadcrumb>
        {courses.length > 1 && (
          <label className="monitor-scope">
            <span className="whitespace-nowrap shrink-0">切换课程</span>
            <select
              value={scopedCourse}
              onChange={(event) => onCourseChange?.(event.target.value)}
              aria-label="切换课程"
            >
              <option value="">全部课程</option>
              {courses.map((course) => (
                <option key={course.courseId} value={course.courseId}>
                  {courseLabel(course)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button
          variant="outline"
          disabled={loading}
          {...actionPendingProps(updating, { spinner: "icon" })}
          onClick={refresh}
        >
          <RefreshCw
            size={16}
            aria-hidden="true"
            className={updating ? "spin" : undefined}
          />
          <ActionPendingLabel pending={updating} pendingLabel="正在刷新…">
            刷新
          </ActionPendingLabel>
        </Button>
      </header>
      {loading && !result && (
        <ContentLoading
          label="正在读取练习情况…"
          rows={4}
          layout="table"
          onRetry={refresh}
        />
      )}
      {updating && <p role="status">正在更新练习情况…</p>}
      {error && (
        <p role="alert">
          {error}
          {result || courseRead.value
            ? " 当前显示上次读取的结果，可能不是最新状态。"
            : ""}{" "}
          <button type="button" className="mastery-retry" onClick={refresh}>
            <ControlIcon icon={RefreshCw} />
            重试
          </button>
        </p>
      )}
      {result && (
        <>
          {materialVersionId && !hasTarget && !updating && !error && (
            <p className="monitor-unavailable" role="status">
              当前列表中找不到指定的资料。可在练习记录中查找以往的作答。
            </p>
          )}
          {(result.factsLimited || result.materialsLimited) && (
            <p className="monitor-unavailable" role="status">
              已显示近期练习；更早的历史可在“练习记录”中查看。
            </p>
          )}
          {result.reviewDatesUnavailable && (
            <p className="monitor-unavailable" role="status">
              复习安排暂时无法核对，学习记录仍可查看。
            </p>
          )}
          <div className="mastery-overview" aria-label="课程总览">
            <div
              className={`mastery-stat-item${result.overview.overdueTaskCount > 0 ? " has-alert" : ""}`}
            >
              <div className="mastery-stat-header">
                <span>已逾期</span>
                <Clock className="mastery-stat-icon" aria-hidden="true" />
              </div>
              <strong>
                {result.reviewDatesUnavailable
                  ? "—"
                  : result.overview.overdueTaskCount}
              </strong>
            </div>
            <div className="mastery-stat-item is-primary">
              <div className="mastery-stat-header">
                <span>作答正确率</span>
                <Target className="mastery-stat-icon" aria-hidden="true" />
              </div>
              <strong>{formatAccuracy(result.overview.overallAccuracy)}</strong>
            </div>
            <div className="mastery-stat-item">
              <div className="mastery-stat-header">
                <span>未开始课件</span>
                <CircleHelp className="mastery-stat-icon" aria-hidden="true" />
              </div>
              <strong>{result.overview.notStartedMaterialCount}</strong>
            </div>
            <div
              className={`mastery-stat-item${result.overview.dueTodayCount > 0 ? " has-warning" : ""}`}
            >
              <div className="mastery-stat-header">
                <span>今天到期</span>
                <Calendar className="mastery-stat-icon" aria-hidden="true" />
              </div>
              <strong>
                {result.reviewDatesUnavailable
                  ? "—"
                  : result.overview.dueTodayCount}
              </strong>
            </div>
            <div className="mastery-stat-item">
              <div className="mastery-stat-header">
                <span>课件</span>
                <BookOpen className="mastery-stat-icon" aria-hidden="true" />
              </div>
              <strong>{result.overview.materialCount}</strong>
            </div>
          </div>
          {result.materials.length === 0 ? (
            <Empty className="monitor-empty">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpen
                    aria-hidden="true"
                    className="size-6 text-muted-foreground"
                  />
                </EmptyMedia>
                <EmptyTitle>
                  <h2 className="text-lg font-medium tracking-tight">
                    还没有可汇总的课件
                  </h2>
                </EmptyTitle>
                <EmptyDescription>
                  {emptyDashboardNextStep(result)}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => onMaterials(scopedCourse)}>
                  <ControlIcon icon={FolderOpen} />
                  查看课程资料
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="mastery-table-wrap">
              <table className="mastery-table">
                <thead>
                  <tr>
                    <th scope="col" className="mastery-col-material">
                      课件
                    </th>
                    {result.materials[0]?.cells.map((cell) => (
                      <th
                        key={cell.key}
                        scope="col"
                        className={`mastery-col-task mastery-col-${cell.key}`}
                      >
                        {masteryTaskLabels[cell.key]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.materials.map((row) => {
                    const course = courses.find(
                      (item) => item.courseId === row.courseId,
                    );
                    const current = row.materialVersionId === materialVersionId;
                    const expanded =
                      rowChoices.get(row.materialVersionId) ?? current;
                    // A compact row previews one real action. Keep all six cells
                    // mounted and preserve their original order and handlers.
                    const preview =
                      row.cells.find((cell) => cell.status === "overdue") ??
                      row.cells.find((cell) => cell.status === "today") ??
                      row.cells.find((cell) => cell.status === "future") ??
                      row.cells.find((cell) => cell.key === "check") ??
                      row.cells[0];
                    return (
                      <tr
                        key={row.materialVersionId}
                        data-expanded={expanded}
                        data-current={current || undefined}
                      >
                        <th scope="row" className="mastery-material-th">
                          <button
                            type="button"
                            className="mastery-title"
                            ref={current ? targetTitle : undefined}
                            aria-current={current ? "true" : undefined}
                            onClick={() =>
                              onMaterial(
                                row.materialVersionId,
                                row.courseId ?? undefined,
                              )
                            }
                          >
                            <span
                              className="mastery-file-icon-wrap"
                              aria-hidden="true"
                            >
                              <ControlIcon icon={FileText} />
                            </span>
                            <span
                              className="mastery-title-text"
                              title={row.title}
                            >
                              {row.title}
                            </span>
                          </button>
                          <small className="mastery-course-tag">
                            {course ? courseLabel(course) : "课程归属待确认"}
                          </small>
                          <button
                            type="button"
                            className="mastery-toggle"
                            aria-expanded={expanded}
                            aria-label={`${expanded ? "收起" : "展开全部"} · ${row.title}`}
                            onClick={() =>
                              setRowChoices((previous) =>
                                new Map(previous).set(
                                  row.materialVersionId,
                                  !expanded,
                                ),
                              )
                            }
                          >
                            {expanded ? "收起" : "展开全部"}
                          </button>
                        </th>
                        {row.cells.map((cell) => {
                          const statusLabel = cellStatusLabel(cell);
                          const startCheck =
                            cell.key === "check" &&
                            cell.status === "idle" &&
                            !cell.attemptCount &&
                            !!cell.questionCount;
                          const taskLabel = startCheck
                            ? "开始检测"
                            : masteryTaskLabels[cell.key];
                          const summary = startCheck
                            ? `${cell.questionCount} 题`
                            : cellSummary(cell);
                          const isDuplicateUnstarted =
                            statusLabel === "未开始" && summary === "未开始";
                          const progress = cellProgress(cell);
                          const showBar =
                            cell.status !== "idle" &&
                            (progress > 0 || cell.attemptCount > 0);
                          return (
                            <td
                              key={cell.key}
                              data-preview={cell === preview || undefined}
                              data-status={cell.status}
                              data-label={taskLabel}
                              className="mastery-cell-td"
                            >
                              <button
                                type="button"
                                className="mastery-cell"
                                onClick={() =>
                                  openCell(
                                    row.materialVersionId,
                                    row.courseId,
                                    cell,
                                  )
                                }
                                aria-label={`${row.title} · ${taskLabel} · ${statusLabel} · ${summary}`}
                              >
                                <div className="mastery-cell-top">
                                  <ControlIcon
                                    icon={masteryCellIcons[cell.key]}
                                    className="mastery-cell-icon"
                                  />
                                  {!startCheck && (
                                    <span className="mastery-mobile-label">
                                      {taskLabel}
                                    </span>
                                  )}
                                  <Badge
                                    variant={cellBadgeVariant(cell.status)}
                                    className={`mastery-cell-status mastery-status-${cell.status}`}
                                  >
                                    {startCheck ? "开始检测" : statusLabel}
                                  </Badge>
                                </div>
                                {!isDuplicateUnstarted && summary ? (
                                  <span className="mastery-cell-numbers">
                                    {summary}
                                  </span>
                                ) : (
                                  <span
                                    className="mastery-cell-numbers is-empty"
                                    aria-hidden="true"
                                  >
                                    &nbsp;
                                  </span>
                                )}
                                {showBar ? (
                                  <span
                                    className="mastery-bar"
                                    aria-hidden="true"
                                  >
                                    <span style={{ width: `${progress}%` }} />
                                  </span>
                                ) : (
                                  <span
                                    className="mastery-bar is-placeholder"
                                    aria-hidden="true"
                                  />
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <Button variant="outline" onClick={onHistory}>
        <ControlIcon icon={History} />
        查看全部练习记录与报告
      </Button>
    </section>
  );
}
