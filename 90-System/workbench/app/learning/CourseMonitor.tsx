"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { BookOpen, Target, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import type { Task } from "../../lib/workbench-types";
import { taskRouteId } from "../../lib/workbench-state.mjs";
import { taskDuePresentation } from "../../lib/task-due-time.mjs";
import { boundedLearningJson } from "../../lib/learning/response-capacity";
import {
  canUsePrivateLearning,
  createLearningClient,
} from "../../lib/learning/client";
import {
  monitorSchema,
  type CourseMonitoring,
} from "../../lib/learning/monitor";
import "./course-monitor.css";
const labels = {
  untested: "未检测",
  pending: "待批改",
  review: "需要复习",
  initial: "初步掌握",
  unknown: "历史待核对",
};
const coursesSchema = z.object({
  courses: z
    .array(z.object({ courseId: uuid, name: z.string(), code: z.string() }))
    .max(1000),
});
export function CourseMonitor({
  principal,
  csrfToken,
  tasks,
  onMaterials,
  onPractice,
  onReport,
  onHistory,
  onTasks,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  tasks: Task[];
  onMaterials: (course: string) => void;
  onPractice: (material: string, sessionId?: string) => void;
  onReport: (sessionId: string) => void;
  onHistory: () => void;
  onTasks: () => void;
}) {
  const [result, setResult] = useState<CourseMonitoring | null>(null);
  const [courses, setCourses] = useState<
    z.infer<typeof coursesSchema>["courses"]
  >([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; operationId: string } | null>(null);
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    void Promise.all(
      ["/api/local/v2/learning/monitor", "/api/local/v2/courses"].map(
        async (url) => {
          const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(30000),
            ]),
          });
          if (!response.ok) throw Error();
          return boundedLearningJson(response, 16 * 1024 * 1024);
        },
      ),
    )
      .then(([data, catalog]) => {
        if (controller.signal.aborted) return;
        const parsed = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            monitor: monitorSchema,
          })
          .parse(data);
        setResult(parsed.monitor);
        setCourses(coursesSchema.parse(catalog).courses);
        setError("");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResult(null);
          setError("课程监测读取失败，请重试；无法据此判断学习情况。");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [eligible, revision]);
  const reviewTasks = useMemo(() => {
    const ids = new Set(
      result?.materials.flatMap((m) =>
        m.points.flatMap((p) => p.reviewAnswerIds),
      ),
    );
    return tasks.filter(
      (task) =>
        !task.completed &&
        !task.archived &&
        ids.has(taskRouteId(task).replace(/^site_/, "")),
    );
  }, [tasks, result]);
  const groups = useMemo(
    () => [
      ...courses.map((course) => ({
        id: course.courseId,
        name: course.code ? `${course.code} · ${course.name}` : course.name,
      })),
      ...(result?.materials.some(
        (m) => !m.courseId || !courses.some((c) => c.courseId === m.courseId),
      )
        ? [{ id: "unassigned", name: "课程归属待确认" }]
        : []),
    ],
    [courses, result],
  );
  async function begin(
    material: CourseMonitoring["materials"][number],
    ids?: string[],
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOpening(true);
    setError("");
    try {
      const client = createLearningClient({
        accountId: principal.accountId!,
        csrfToken,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      });
      const initial = await client.initial(material.materialVersionId);
      if (!initial) throw Error();
      const selectedIds = initial.questions
        .filter((q) => !ids || ids.includes(q.questionId))
        .slice(0, 20)
        .map((q) => q.questionId);
      if (!selectedIds.length) throw Error();
      const source = {
        materialVersionId: material.materialVersionId,
        setId: initial.setId,
        setRevision: initial.revision,
        questionIds: selectedIds,
      };
      const key = JSON.stringify(source);
      if (attempt.current?.key !== key)
        attempt.current = { key, operationId: crypto.randomUUID() };
      const opened = await client.mutateWithSession("open", {
        operationId: attempt.current.operationId,
        source,
        mode: "recall",
      });
      if (!controller.signal.aborted)
        onPractice(material.materialVersionId, opened.receipt.sessionId);
    } catch {
      if (!controller.signal.aborted)
        setError("练习开启尚未确认，请重试原选择；已有作答不会被覆盖。");
    } finally {
      if (!controller.signal.aborted) setOpening(false);
      request.current = null;
    }
  }
  if (!eligible) return <p role="status">正在确认课程监测权限，请刷新重试。</p>;
  return (
    <section className="course-monitor" aria-label="课程监测">
      <header className="monitor-toolbar">
        <p>
          根据当前资料中的检测题目及实际作答汇总。初步掌握表示本次作答正确，尚不能证明长期保持；补练不计作独立检测。
        </p>
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setRevision((v) => v + 1);
          }}
        >
          <RefreshCw aria-hidden="true" size={16} />
          刷新
        </Button>
      </header>
      <div className="monitor-filters" role="group" aria-label="监测筛选">
        {[
          { id: "all", label: "全部课程" },
          { id: "review", label: "需要补强" },
          { id: "retest", label: "待复测" },
          { id: "untested", label: "尚未检测" },
        ].map((item) => (
          <Button
            key={item.id}
            variant={filter === item.id ? "default" : "outline"}
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {loading && <p role="status">正在读取资料和检测记录…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (result.historyLimited || result.materialsLimited) && (
        <p role="status">
          当前概览最多覆盖 100 份资料和最近 100
          轮有效练习，范围之外的历史不据此判定为未检测。
        </p>
      )}
      {result && !result.materials.length && (
        <div className="monitor-empty">
          <BookOpen aria-hidden="true" />
          <h2>从一份课程资料开始</h2>
          <p>上传并整理资料后，在这里查看检测覆盖和需要补强的内容。</p>
          <Button onClick={() => onMaterials("")}>前往课程资料</Button>
        </div>
      )}
      {result && (
        <div className="monitor-grid">
          {groups.map((course) => {
            const materials = result.materials.filter((m) =>
              course.id === "unassigned"
                ? !m.courseId || !courses.some((c) => c.courseId === m.courseId)
                : m.courseId === course.id,
            );
            const points = materials.flatMap((m) => m.points);
            const courseTasks = reviewTasks.filter((t) =>
              points.some((p) =>
                p.reviewAnswerIds.some((id) => taskRouteId(t) === "site_" + id),
              ),
            );
            const weak = points.filter((p) => p.state === "review");
            const nextTask = courseTasks
              .slice()
              .sort((a, b) =>
                (a.start || a.due || "").localeCompare(b.start || b.due || ""),
              )[0];
            if (
              (filter === "review" && !weak.length) ||
              (filter === "retest" && !courseTasks.length) ||
              (filter === "untested" &&
                !points.some((p) => p.state === "untested"))
            )
              return null;
            return (
              <article className="monitor-course" key={course.id}>
                <h2>
                  <Target size={20} aria-hidden="true" />
                  {course.name}
                </h2>
                <p className="monitor-coverage">
                  检测覆盖：
                  {
                    points.filter((p) =>
                      ["review", "initial"].includes(p.state),
                    ).length
                  }{" "}
                  / {points.length} 个检测点
                </p>
                <p>
                  初步掌握 {points.filter((p) => p.state === "initial").length}{" "}
                  · 需要复习 {weak.length} · 待批改{" "}
                  {points.filter((p) => p.pending).length} · 未检测{" "}
                  {points.filter((p) => p.state === "untested").length}
                </p>
                {materials.some((m) => !m.available) && (
                  <p>部分资料尚无可用题目，未纳入检测点总数。</p>
                )}
                <p>
                  待复测 {courseTasks.length} 项
                  {courseTasks.length
                    ? ` · 最近安排 ${taskDuePresentation(nextTask.start || nextTask.due)?.display || "待确认"}`
                    : ""}
                </p>
                {!!weak.length && (
                  <p className="monitor-weak">
                    优先补强：
                    {weak
                      .slice(0, 2)
                      .map((p) => p.feedback || p.prompt)
                      .join("；")}
                  </p>
                )}
                <div className="monitor-actions">
                  <Button
                    onClick={() =>
                      setSelected(selected === course.id ? null : course.id)
                    }
                    aria-expanded={selected === course.id}
                  >
                    查看课程详情
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      onMaterials(course.id === "unassigned" ? "" : course.id)
                    }
                  >
                    课程资料
                  </Button>
                  {!!courseTasks.length && (
                    <Button variant="outline" onClick={onTasks}>
                      复测任务
                    </Button>
                  )}
                </div>
                {selected === course.id && (
                  <div className="monitor-details">
                    {materials.map((material) => (
                      <details
                        key={material.materialVersionId}
                        open={materials.length === 1}
                      >
                        <summary>
                          {material.title} · {material.points.length} 个检测点
                        </summary>
                        {!material.available && (
                          <p>
                            尚无可用的检测题目，请前往课程资料核对整理进度。
                          </p>
                        )}
                        {material.available && (
                          <Button
                            disabled={opening}
                            onClick={() => void begin(material)}
                          >
                            开始掌握检测
                          </Button>
                        )}
                        <ul>
                          {material.points
                            .filter(
                              (p) =>
                                !["review", "untested"].includes(filter) ||
                                p.state === filter,
                            )
                            .map((point) => (
                              <li key={point.questionId}>
                                <strong>{point.prompt}</strong>
                                <span
                                  className={`monitor-state monitor-state-${point.state}`}
                                >
                                  {labels[point.state]}
                                  {point.pending && point.state !== "pending"
                                    ? " · 新作答待批改"
                                    : ""}
                                </span>
                                <p>
                                  资料位置：
                                  {point.sources
                                    .map(
                                      (s) =>
                                        `${s.unit === "image" ? "图片" : "第"} ${s.page}${s.unit === "image" ? "" : " 页"}`,
                                    )
                                    .join("、")}
                                  {point.lastAt
                                    ? ` · 最近作答 ${new Date(point.lastAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}`
                                    : ""}
                                </p>
                                {point.feedback && <p>{point.feedback}</p>}
                                <div className="monitor-actions">
                                  {point.sessionId && (
                                    <Button
                                      variant="outline"
                                      onClick={() => onReport(point.sessionId!)}
                                    >
                                      查看报告与补强
                                    </Button>
                                  )}
                                  <Button
                                    variant="outline"
                                    disabled={opening}
                                    onClick={() =>
                                      void begin(material, [point.questionId])
                                    }
                                  >
                                    独立检测此项
                                  </Button>
                                </div>
                              </li>
                            ))}
                        </ul>
                      </details>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {result && filter !== "all" && (
        <p className="monitor-note">
          这里只展示符合当前筛选的课程。复测任务完成状态以任务中心记录为准。
        </p>
      )}
      <Button variant="ghost" onClick={onHistory}>
        查看检测与练习记录
      </Button>
    </section>
  );
}
