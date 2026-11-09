"use client";
import { useCallback, useRef, useState } from "react";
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
import { BookOpen, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ContentLoading } from "../../components/content-loading";
import { StudyText } from "../../components/StudyText";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  boundedLearningJson,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
} from "../../lib/learning/response-capacity";
import { canUsePrivateLearning } from "../../lib/learning/client";
import {
  monitorSchema,
  learningEvidenceSchema,
  type CourseMonitoring,
} from "../../lib/learning/monitor";
import "./course-monitor.css";
import { DueReviewSummary } from "./DueReviewSummary";
const coursesSchema = z.object({
  courses: z
    .array(z.object({ courseId: uuid, name: z.string(), code: z.string() }))
    .max(1000),
});
const courseLabel = (course: { code: string; name: string }) =>
  [course.code.trim(), course.name].filter(Boolean).join(" · ");
import {
  monitorReadMessage,
  pendingLabels,
  projectMonitorMaterial,
} from "../../lib/learning/monitor-view";
// Consume the core answer-kind addition without changing the shared monitor contract.
const responseMonitorSchema = monitorSchema.extend({
  materials: z
    .array(
      monitorSchema.shape.materials.element.extend({
        evidence: z
          .array(
            learningEvidenceSchema.extend({
              kind: z.enum(["text", "dont_know"]).optional(),
            }),
          )
          .max(20),
      }),
    )
    .max(100),
});
const discardIdentityFailure = (error: unknown) =>
  error instanceof PrivateReadScopeError ||
  (error instanceof Error &&
    "status" in error &&
    (error.status === 401 ||
      (error.status === 403 && "code" in error && error.code === "FORBIDDEN")));

async function loadMonitor(
  accountId: string,
  grantRevision: string,
  signal: AbortSignal,
  courseId?: string,
): Promise<CourseMonitoring> {
  const scope = { ownerId: accountId, grantRevision };
  const response = scopedPrivateReadResponse(
    await fetch(
      "/api/local/v2/learning/monitor" +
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
    throw Object.assign(new Error(monitorReadMessage(response.status, code)), {
      status: response.status,
      code,
    });
  }
  return z
    .object({
      contractVersion: z.literal("unnc-stage2-v1"),
      monitor: responseMonitorSchema,
    })
    .parse(
      await boundedLearningJson(response, LEARNING_SESSION_RESPONSE_MAX_BYTES),
    ).monitor;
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
  const loadScopedMonitor = useCallback(
    (signal: AbortSignal) => loadMonitor(accountId, grantRevision, signal),
    [accountId, grantRevision],
  );
  const loadCourses = useCallback(
    (signal: AbortSignal) =>
      loadMonitorCourses(accountId, grantRevision, csrfToken, signal),
    [accountId, grantRevision, csrfToken],
  );
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  useIdleMemoryWarm(
    `learning:monitor:${accountId}`,
    accountId,
    loadScopedMonitor,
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

const statusLabels = {
  dont_know: "标记不会",
  review: "需复习",
  feedback: "本次答对",
  pending: "待反馈",
  unpracticed: "尚未练习",
  unknown: "记录待核对",
};
export function CourseMonitor({
  principal,
  csrfToken,
  courseId = "",
  materialVersionId = "",
  onMaterials,
  onMaterial,
  onPractice,
  onReport,
  onHistory,
  onCourseChange,
  onSelectMaterial,
  onOpenReview,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  courseId?: string;
  materialVersionId?: string;
  onMaterials: (course: string) => void;
  onMaterial: (material: string, course?: string) => void;
  onPractice: (material: string) => void;
  onReport: (sessionId: string, answerId: string) => void;
  onHistory: () => void;
  onCourseChange?: (course: string) => void;
  onSelectMaterial?: (material: string, course: string) => void;
  onOpenReview: (sessionId: string) => void;
}) {
  const [filter, setFilter] = useState("review");
  const [localMaterial, setLocalMaterial] = useState("");
  const selectedMaterial = onSelectMaterial
    ? materialVersionId
    : materialVersionId || localMaterial;
  const [courseFilter, setCourseFilter] = useState({
    scope: courseId,
    value: courseId,
  });
  const selectedCourse = onCourseChange
    ? courseId
    : courseFilter.scope === courseId
      ? courseFilter.value
      : courseId;
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  const accountKey =
    principal.kind === "account" ? principal.accountId : "unavailable";
  const scopedCourse = uuid.safeParse(selectedCourse).success
    ? selectedCourse
    : "";
  const forceCourseRead = useRef(false);
  const monitorRead = useMemoryRead<CourseMonitoring>(
    `learning:monitor:${accountKey}:${scopedCourse}`,
    (signal) => {
      if (principal.kind !== "account")
        throw new Error("Monitor access unavailable");
      return loadMonitor(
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
  const result = monitorRead.value ?? null;
  const courses = courseRead.value ?? [];
  const loading = monitorRead.loading || courseRead.loading;
  const updating = Boolean(result) && monitorRead.loading;
  const error = monitorRead.error
    ? monitorRead.error instanceof Error && monitorRead.error.message
      ? monitorRead.error.message
      : monitorReadMessage(0)
    : courseRead.error
      ? monitorReadMessage(0)
      : "";
  const projected = result?.materials.map(projectMonitorMaterial) ?? [];
  const unassigned = "UNASSIGNED";
  const courseFor = (id: string | null) =>
    id && courses.some((course) => course.courseId === id) ? id : unassigned;
  const activeCourse =
    selectedCourse ||
    (selectedMaterial
      ? courseFor(
          result?.materials.find(
            (m) => m.materialVersionId === selectedMaterial,
          )?.courseId ?? null,
        )
      : "");
  const courseName =
    activeCourse === unassigned
      ? "课程归属待确认"
      : (courses.find((course) => course.courseId === activeCourse)?.name ??
        "课程暂不可用");
  const materials = projected.filter(
    ({ material }) =>
      (!activeCourse || courseFor(material.courseId) === activeCourse) &&
      (!selectedMaterial || material.materialVersionId === selectedMaterial),
  );
  const openCourse = (course: string) => {
    setLocalMaterial("");
    if (onCourseChange) onCourseChange(course);
    else setCourseFilter({ scope: courseId, value: course });
    setFilter("review");
  };
  const openMaterial = (id: string, course: string) => {
    setFilter("review");
    if (onSelectMaterial) onSelectMaterial(id, course);
    else setLocalMaterial(id);
  };
  const groups = [
    ...courses.map((course) => ({
      id: course.courseId,
      title: courseLabel(course),
    })),
    ...(projected.some(
      ({ material }) => courseFor(material.courseId) === unassigned,
    )
      ? [{ id: unassigned, title: "课程归属待确认" }]
      : []),
  ];
  const counts = materials.reduce(
    (total, row) => ({
      practiced: total.practiced + row.counts.practiced,
      review: total.review + row.counts.review,
      pending: total.pending + row.counts.pending,
      questions: total.questions + row.questions.length,
    }),
    { practiced: 0, review: 0, pending: 0, questions: 0 },
  );
  const visible = materials.filter(
    (row) =>
      filter === "all" ||
      row.questions.some(
        (q) =>
          q.status === filter ||
          (filter === "review" && q.status === "dont_know"),
      ),
  );
  const next =
    materials.find((row) => row.counts.review > 0) ??
    materials.find((row) => row.counts.pending > 0) ??
    materials.find(
      (row) => row.material.available && row.counts.unpracticed > 0,
    );
  if (!eligible)
    return <p role="status">正在确认学习记录读取权限，请刷新重试。</p>;
  return (
    <section
      className="course-monitor"
      aria-label="掌握情况"
      aria-busy={loading}
    >
      <header className="monitor-toolbar">
        <nav className="monitor-breadcrumb" aria-label="掌握情况路径">
          {activeCourse || selectedMaterial ? (
            <button type="button" onClick={() => openCourse("")}>
              全部课程
            </button>
          ) : (
            <strong>全部课程</strong>
          )}
          {activeCourse && (
            <>
              <span aria-hidden="true">/</span>
              {selectedMaterial ? (
                <button type="button" onClick={() => openCourse(activeCourse)}>
                  {courseName}
                </button>
              ) : (
                <strong>{courseName}</strong>
              )}
            </>
          )}
          {selectedMaterial && (
            <>
              <span aria-hidden="true">/</span>
              <strong>{materials[0]?.material.title ?? "课件详情"}</strong>
            </>
          )}
        </nav>
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => {
            forceCourseRead.current = true;
            monitorRead.refresh();
            courseRead.refresh();
          }}
        >
          <RefreshCw size={16} aria-hidden="true" />
          刷新
        </Button>
      </header>
      {loading && !result && (
        <ContentLoading
          label="正在读取练习情况…"
          rows={3}
          onRetry={() => {
            forceCourseRead.current = true;
            monitorRead.refresh();
            courseRead.refresh();
          }}
        />
      )}
      {updating && <p role="status">正在更新练习情况…</p>}
      {error && (
        <p role="alert">
          {error}
          {result || courseRead.value
            ? " 当前显示上次读取的结果，可能不是最新状态。"
            : ""}
        </p>
      )}
      {result && !selectedMaterial && courseRead.value && (
        <>
          {(result.historyLimited || result.materialsLimited) && (
            <p className="monitor-unavailable" role="status">
              这里只显示部分记录，其他记录的情况暂不清楚。
            </p>
          )}
          {!activeCourse ? (
            <>
              <h2 className="monitor-level-title">按课程查看</h2>
              {groups.length ? (
                <div className="monitor-grid">
                  {groups.map((group) => {
                    const rows = projected.filter(
                      ({ material }) =>
                        courseFor(material.courseId) === group.id,
                    );
                    const summary = rows.reduce(
                      (total, row) => ({
                        practiced: total.practiced + row.counts.practiced,
                        review: total.review + row.counts.review,
                        pending: total.pending + row.counts.pending,
                      }),
                      { practiced: 0, review: 0, pending: 0 },
                    );
                    return (
                      <article className="monitor-course" key={group.id}>
                        <h2>{group.title}</h2>
                        <p>
                          {rows.length} 份课件 · 练过 {summary.practiced} 题 ·
                          需复习 {summary.review} 题 · 待反馈 {summary.pending}{" "}
                          题
                        </p>
                        {rows.some((row) => !row.material.available) && (
                          <p>部分课件暂不可用，其题目情况无法判断。</p>
                        )}
                        <Button onClick={() => openCourse(group.id)}>
                          查看课程情况
                        </Button>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="monitor-empty">
                  <BookOpen aria-hidden="true" />
                  <h2>暂无课程</h2>
                  <p>添加课程和资料后，可在这里查看练习情况。</p>
                  <Button onClick={() => onMaterials("")}>查看课程资料</Button>
                </div>
              )}
            </>
          ) : (
            <>
              <h2 className="monitor-level-title">{courseName} · 课件情况</h2>
              {materials.length ? (
                <div className="monitor-grid">
                  {materials.map(
                    ({ material, questions, counts: itemCounts }) => (
                      <article
                        className="monitor-course"
                        key={material.materialVersionId}
                      >
                        <h2>{material.title}</h2>
                        <p>
                          {material.available
                            ? `共 ${questions.length} 题 · 练过 ${itemCounts.practiced} 题 · 需复习 ${itemCounts.review} 题 · 待反馈 ${itemCounts.pending} 题`
                            : "题目暂不可用"}
                        </p>
                        {material.sourceExcluded && (
                          <p>来源已变更，旧记录保留在练习记录中。</p>
                        )}
                        <Button
                          onClick={() =>
                            openMaterial(
                              material.materialVersionId,
                              activeCourse,
                            )
                          }
                        >
                          查看课件情况
                        </Button>
                      </article>
                    ),
                  )}
                </div>
              ) : (
                <div className="monitor-empty">
                  <h2>这门课程暂无可展示的课件</h2>
                  <p>可先查看课程资料。</p>
                  <Button
                    onClick={() =>
                      onMaterials(
                        activeCourse === unassigned ? "" : activeCourse,
                      )
                    }
                  >
                    查看课程资料
                  </Button>
                </div>
              )}
            </>
          )}
          <p className="monitor-note">
            “需复习”按当前课件题目和已保存的反馈统计，尚未练习不代表不会。
          </p>
        </>
      )}
      {result && selectedMaterial && (
        <>
          {principal.kind === "account" && (
            <DueReviewSummary
              accountId={principal.accountId}
              csrfToken={csrfToken}
              allowedMaterials={materials.map(
                (m) => m.material.materialVersionId,
              )}
              materialNames={Object.fromEntries(
                materials.map((row) => [
                  row.material.materialVersionId,
                  row.material.title,
                ]),
              )}
              onOpen={onOpenReview}
            />
          )}
          {materials.length > 0 && (
            <>
              <div className="monitor-summary" aria-label="当前范围练习统计">
                <div>
                  <strong>{counts.practiced}</strong>
                  <span>练过的题</span>
                </div>
                <div>
                  <strong>{counts.review}</strong>
                  <span>需复习</span>
                </div>
                <div>
                  <strong>{counts.pending}</strong>
                  <span>待反馈</span>
                </div>
              </div>
              <p>
                “需复习”是当前范围的累计题目；日历按日期显示复习建议，两者统计范围不同。
              </p>
              {next && (
                <aside className="monitor-next" aria-label="下一步">
                  <div>
                    <p className="monitor-eyebrow">下一步</p>
                    <h2>
                      {next.counts.review
                        ? next.counts.dontKnow === next.counts.review
                          ? "先回看资料，再试着作答"
                          : "把这次的缺漏补上"
                        : next.counts.pending
                          ? "先查看作答和批改状态"
                          : "开始一轮练习"}
                    </h2>
                    <p>{next.material.title}</p>
                  </div>
                  <Button
                    onClick={() => {
                      const target = next.questions.find(
                        (q) => q.status === "pending" && q.target,
                      )?.target;
                      if (!next.counts.review && next.counts.pending && target)
                        onReport(target.sessionId, target.answerId);
                      else if (next.counts.pending && !next.counts.review)
                        onHistory();
                      else onPractice(next.material.materialVersionId);
                    }}
                  >
                    {next.counts.review
                      ? "复习这份资料"
                      : next.counts.pending
                        ? "查看待反馈作答"
                        : "开始练习"}
                    <ArrowRight size={16} aria-hidden="true" />
                  </Button>
                </aside>
              )}
              <div
                className="monitor-filters"
                role="group"
                aria-label="题目筛选"
              >
                {[
                  { id: "all", label: `全部题目 (${counts.questions})` },
                  { id: "review", label: `需复习 (${counts.review})` },
                  { id: "pending", label: `待反馈 (${counts.pending})` },
                ].map((item) => (
                  <Button
                    key={item.id}
                    variant={filter === item.id ? "default" : "ghost"}
                    aria-pressed={filter === item.id}
                    onClick={() => setFilter(item.id)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </>
          )}
          {(result.historyLimited || result.materialsLimited) && (
            <p className="monitor-unavailable" role="status">
              这里只显示部分记录，其他记录的情况暂不清楚。
            </p>
          )}
          {!materials.length && (
            <div className="monitor-empty">
              <BookOpen aria-hidden="true" />
              <h2>
                {selectedMaterial || activeCourse
                  ? "当前范围暂无可展示资料"
                  : "从一份课程资料开始"}
              </h2>
              <p>先选择资料练习，保存作答后再查看反馈。</p>
              <Button
                onClick={() =>
                  onMaterials(activeCourse === unassigned ? "" : activeCourse)
                }
              >
                查看课程资料
              </Button>
            </div>
          )}
          {materials.length > 0 && !visible.length && (
            <div className="monitor-empty" role="status">
              <h2>
                {filter === "review"
                  ? "当前没有需复习的题目"
                  : "当前没有待反馈的题目"}
              </h2>
              <p>这只反映当前可核对的记录。</p>
              <Button variant="outline" onClick={() => setFilter("all")}>
                查看全部题目
              </Button>
            </div>
          )}
          <div className="monitor-grid">
            {visible.map(({ material, questions, counts: materialCounts }) => {
              const course = courses.find(
                (c) => c.courseId === material.courseId,
              );
              const shown = questions.filter(
                (q) =>
                  filter === "all" ||
                  q.status === filter ||
                  (filter === "review" && q.status === "dont_know"),
              );
              return (
                <article
                  className="monitor-course"
                  key={material.materialVersionId}
                >
                  <p className="monitor-eyebrow">
                    {course ? courseLabel(course) : "课程归属待确认"}
                  </p>
                  <h2>{material.title}</h2>
                  <p className="monitor-counts">
                    {material.available ? (
                      <>
                        已作答 {materialCounts.practiced} / {questions.length}{" "}
                        题
                        {materialCounts.dontKnow > 0 &&
                          ` · 不会 ${materialCounts.dontKnow} 题`}
                        {materialCounts.unpracticed > 0 &&
                          ` · 尚未练习 ${materialCounts.unpracticed} 题`}
                      </>
                    ) : (
                      "题目暂不可用"
                    )}
                  </p>
                  {!material.available && (
                    <p className="monitor-unavailable" role="status">
                      来源不可用：请到资料页确认整理或可用状态。当前无法判断这些题目的练习情况。
                    </p>
                  )}
                  {material.sourceExcluded && (
                    <p className="monitor-note">
                      来源已变更，相关旧记录未继承到当前题目。原作答与报告保留在练习记录中。
                    </p>
                  )}
                  <div className="monitor-actions">
                    {material.available && questions.length > 0 && (
                      <Button
                        onClick={() => onPractice(material.materialVersionId)}
                      >
                        {materialCounts.practiced ? "继续回忆练习" : "开始练习"}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      onClick={() =>
                        onMaterial(
                          material.materialVersionId,
                          material.courseId ?? undefined,
                        )
                      }
                    >
                      查看此资料
                    </Button>
                  </div>
                  {material.available && !questions.length && (
                    <p role="status">
                      这份资料尚无可用练习题，请到资料页查看准备状态。
                    </p>
                  )}
                  {material.available &&
                    questions.length > 0 &&
                    materialCounts.unpracticed === questions.length && (
                      <p role="status">
                        {result.historyLimited
                          ? "本次读取范围内未找到作答，完整历史情况未知。"
                          : "暂无当前来源的作答记录。"}
                      </p>
                    )}
                  <ol className="monitor-evidence">
                    {shown.map((q) => (
                      <li key={q.point.questionId}>
                        <div className="monitor-evidence-meta">
                          <span
                            className={`monitor-state ${q.status === "review" || q.status === "dont_know" ? "monitor-state-review" : ""}`}
                          >
                            {q.status === "pending" && q.report
                              ? pendingLabels[q.report.state]
                              : statusLabels[q.status]}
                          </span>
                          {q.report && (
                            <time dateTime={q.report.savedAt}>
                              {new Date(q.report.savedAt).toLocaleDateString(
                                "zh-CN",
                                { timeZone: "Asia/Shanghai" },
                              )}
                            </time>
                          )}
                        </div>
                        <h3>
                          <StudyText>{q.point.prompt}</StudyText>
                        </h3>
                        {q.missingPoints?.length ? (
                          <div className="monitor-weak">
                            <strong>这次遗漏了</strong>
                            <ul>
                              {q.missingPoints.map((point, i) => (
                                <li key={i}>
                                  <StudyText>{point}</StudyText>
                                </li>
                              ))}
                            </ul>
                            {q.report?.omissionsLimited && (
                              <p>更多遗漏请查看原报告。</p>
                            )}
                          </div>
                        ) : q.status === "review" ? (
                          <p>这次回答需要修正，查看报告后再练一次。</p>
                        ) : null}
                        {q.status === "dont_know" && (
                          <p>你标记了不会，先回看资料，再试着作答。</p>
                        )}
                        {q.status === "pending" && (
                          <p>已保存作答，尚无完整反馈；先查看批改状态。</p>
                        )}
                        {q.status === "unpracticed" && (
                          <p>尚无当前来源的作答，练习后再判断。</p>
                        )}
                        {q.status === "unknown" && (
                          <p>当前记录不足，请核对完整练习记录。</p>
                        )}
                        {q.feedback && (
                          <p>
                            <StudyText>{q.feedback}</StudyText>
                          </p>
                        )}
                        <p className="monitor-source">
                          {q.point.sources
                            .map((source) =>
                              source.unit === "image"
                                ? `图片 ${source.page}`
                                : source.unit === "slide"
                                  ? `第 ${source.page} 张幻灯片`
                                  : source.unit === "document"
                                    ? `文档单位 ${source.page}（非页码）`
                                    : source.unit === "page"
                                      ? `第 ${source.page} 页`
                                      : `来源位置 ${source.page}`,
                            )
                            .join("、") || "来源位置待核对"}
                        </p>
                        {q.target && (
                          <Button
                            variant="outline"
                            onClick={() =>
                              onReport(q.target!.sessionId, q.target!.answerId)
                            }
                          >
                            回看原题、原答与报告
                          </Button>
                        )}
                        {q.history.length > 0 && (
                          <details className="monitor-history">
                            <summary>此前作答（{q.history.length} 条）</summary>
                            <ul>
                              {q.history.map((row) => (
                                <li key={`${row.sessionId}:${row.answerId}`}>
                                  <span>
                                    {new Date(row.savedAt).toLocaleDateString(
                                      "zh-CN",
                                      { timeZone: "Asia/Shanghai" },
                                    )}{" "}
                                    ·{" "}
                                    {row.state === "graded" && row.verdict
                                      ? {
                                          correct: "本次答对",
                                          partial: "本次有缺漏",
                                          incorrect: "本次需修正",
                                        }[row.verdict]
                                      : pendingLabels[row.state]}
                                  </span>
                                  <Button
                                    variant="ghost"
                                    onClick={() =>
                                      onReport(row.sessionId, row.answerId)
                                    }
                                  >
                                    查看这次作答
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </li>
                    ))}
                  </ol>
                  {material.evidenceLimited && (
                    <p className="monitor-note">
                      作答详情仅含最近 20 条；完整原答与报告请查看练习记录。
                    </p>
                  )}
                </article>
              );
            })}
          </div>
          <details className="monitor-note monitor-explanation">
            <summary>这些结果说明什么？</summary>
            <p>
              只反映当前资料题目和已保存的回忆练习。尚未练习不代表不会；本次答对不代表整门课程已掌握。作答条件（是否查阅提示等）未知。缺少反馈时不判断对错。
            </p>
          </details>
        </>
      )}
      <Button variant="outline" onClick={onHistory}>
        查看全部练习记录与报告
      </Button>
    </section>
  );
}
