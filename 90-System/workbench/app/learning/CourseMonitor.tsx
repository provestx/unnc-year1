"use client";
import { useCallback, useRef } from "react";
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
  ClipboardList,
  FileText,
  FolderOpen,
  LayoutGrid,
  Play,
  RefreshCw,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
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
const courseLabel = (course: { code: string; name: string }) =>
  [course.code.trim(), course.name].filter(Boolean).join(" · ");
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
  onPractice: (material: string) => void;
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
  const result = dashboardRead.value ?? null;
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
      check: () => onPractice(materialVersionId),
      followup: () =>
        onDrill ? onDrill(materialVersionId) : onPractice(materialVersionId),
      review: () =>
        cell.sessionId
          ? onOpenReview(cell.sessionId)
          : onPractice(materialVersionId),
      recall: () => onPractice(materialVersionId),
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
        <nav className="monitor-breadcrumb" aria-label="掌握情况路径">
          {scopedCourse ? (
            <button type="button" onClick={() => onCourseChange?.("")}>
              <ControlIcon icon={LayoutGrid} />
              全部课程
            </button>
          ) : (
            <strong>课程掌握情况</strong>
          )}
          {scopedCourse && (
            <>
              <span aria-hidden="true">/</span>
              <strong>
                {courses.find((course) => course.courseId === scopedCourse)
                  ? courseLabel(
                      courses.find(
                        (course) => course.courseId === scopedCourse,
                      )!,
                    )
                  : "本课程"}
              </strong>
            </>
          )}
        </nav>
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
          {(result.factsLimited || result.materialsLimited) && (
            <p className="monitor-unavailable" role="status">
              这里只显示部分记录，其他记录的情况暂不清楚。
            </p>
          )}
          <div className="mastery-overview" aria-label="课程总览">
            <div>
              <strong>{result.overview.overdueTaskCount}</strong>
              <span>到期任务</span>
            </div>
            <div>
              <strong>{formatAccuracy(result.overview.overallAccuracy)}</strong>
              <span>作答正确率</span>
            </div>
            <div>
              <strong>{result.overview.notStartedMaterialCount}</strong>
              <span>未开始课件</span>
            </div>
            <div>
              <strong>{result.overview.dueTodayCount}</strong>
              <span>今天到期</span>
            </div>
            <div>
              <strong>{result.overview.materialCount}</strong>
              <span>课件</span>
            </div>
          </div>
          {result.materials.length === 0 ? (
            <div className="monitor-empty">
              <BookOpen aria-hidden="true" />
              <h2>还没有可汇总的课件</h2>
              <p>{emptyDashboardNextStep(result)}</p>
              <Button onClick={() => onMaterials(scopedCourse)}>
                <ControlIcon icon={FolderOpen} />
                查看课程资料
              </Button>
            </div>
          ) : (
            <div className="mastery-table-wrap">
              <table className="mastery-table">
                <thead>
                  <tr>
                    <th scope="col">课件</th>
                    {result.materials[0]?.cells.map((cell) => (
                      <th key={cell.key} scope="col">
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
                    return (
                      <tr
                        key={row.materialVersionId}
                        data-current={
                          row.materialVersionId === materialVersionId
                            ? "true"
                            : undefined
                        }
                      >
                        <th scope="row">
                          <button
                            type="button"
                            className="mastery-title"
                            onClick={() =>
                              onMaterial(
                                row.materialVersionId,
                                row.courseId ?? undefined,
                              )
                            }
                          >
                            <ControlIcon icon={FileText} />
                            {row.title}
                          </button>
                          <small>
                            {course ? courseLabel(course) : "课程归属待确认"}
                          </small>
                        </th>
                        {row.cells.map((cell) => (
                          <td
                            key={cell.key}
                            data-status={cell.status}
                            data-label={masteryTaskLabels[cell.key]}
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
                              aria-label={`${row.title} · ${masteryTaskLabels[cell.key]} · ${cellStatusLabel(cell)} · ${cellSummary(cell)}`}
                            >
                              <ControlIcon icon={Play} />
                              <span className="mastery-cell-status">
                                {cellStatusLabel(cell)}
                              </span>
                              <span className="mastery-cell-numbers">
                                {cellSummary(cell)}
                              </span>
                              <span className="mastery-bar" aria-hidden="true">
                                <span
                                  style={{ width: `${cellProgress(cell)}%` }}
                                />
                              </span>
                            </button>
                          </td>
                        ))}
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
        <ControlIcon icon={ClipboardList} />
        查看全部练习记录与报告
      </Button>
    </section>
  );
}
