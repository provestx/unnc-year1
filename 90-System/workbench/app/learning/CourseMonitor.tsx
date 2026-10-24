"use client";
import { useEffect, useState } from "react";
import { z } from "zod";
import { BookOpen, ChevronDown, FileCheck2, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { StudyText } from "../../components/StudyText";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  boundedLearningJson,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
} from "../../lib/learning/response-capacity";
import { canUsePrivateLearning } from "../../lib/learning/client";
import {
  monitorSchema,
  type CourseMonitoring,
} from "../../lib/learning/monitor";
import "./course-monitor.css";
const coursesSchema = z.object({
  courses: z
    .array(z.object({ courseId: uuid, name: z.string(), code: z.string() }))
    .max(1000),
});
const states = {
  graded: "已批改",
  awaiting_grade: "待提交批改",
  grading: "批改中",
  failed: "批改失败",
  unknown: "批改结果未知",
  cancelled: "批改已取消",
};
const verdicts = {
  correct: "本次判读正确",
  partial: "本次有缺漏",
  incorrect: "本次需要修正",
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
}) {
  const [result, setResult] = useState<CourseMonitoring | null>(null);
  const [courses, setCourses] = useState<
    z.infer<typeof coursesSchema>["courses"]
  >([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState("all");
  const eligible = canUsePrivateLearning(principal) && Boolean(csrfToken);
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
          return boundedLearningJson(
            response,
            LEARNING_SESSION_RESPONSE_MAX_BYTES,
          );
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
        const parsedCourses = coursesSchema.parse(catalog).courses;
        setResult(parsed.monitor);
        setCourses(parsedCourses);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("掌握情况读取失败，请重试。读取失败不代表没有记录。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [eligible, revision]);
  const materials =
    result?.materials.filter(
      (m) =>
        (!courseId || m.courseId === courseId) &&
        (!materialVersionId || m.materialVersionId === materialVersionId),
    ) ?? [];
  if (!eligible)
    return <p role="status">正在确认学习记录读取权限，请刷新重试。</p>;
  return (
    <section
      className="course-monitor"
      aria-label="掌握情况"
      aria-busy={loading}
    >
      <details className="monitor-boundary" aria-label="作答证据的范围与限制">
        <summary>
          <strong>
            <FileCheck2 size={18} aria-hidden="true" /> 作答条件：未知
          </strong>
          <span>仅作答证据</span>
          <ChevronDown
            className="monitor-disclosure-icon"
            size={16}
            aria-hidden="true"
          />
        </summary>
        <div>
          <p>仅描述已保存作答及 AI 判读，不代表长期掌握或全课程覆盖率。</p>
          <p>
            未保存可核验的站内提示访问记录；是否借助提示、是否站外查阅均无法确认。精细追问与引导补练不计入此处作答证据。
          </p>
          <p>
            按来源版本和原题展示；暂无可靠知识点映射，不合并为知识点或课程掌握分数。
          </p>
          <p>
            仅含当前资料及最近最多 100
            轮有效回忆练习；旧版记录可从练习记录查看。
          </p>
        </div>
      </details>
      <header className="monitor-toolbar">
        <div className="monitor-filters" role="group" aria-label="证据筛选">
          {[
            { id: "all", label: "全部证据" },
            { id: "gaps", label: "查看缺漏" },
            { id: "pending", label: "待确认结果" },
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
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setResult(null);
            setError("");
            setRevision((v) => v + 1);
          }}
        >
          <RefreshCw size={16} aria-hidden="true" />
          刷新
        </Button>
      </header>
      {loading && <p role="status">正在读取资料和作答证据…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p className="monitor-note">
            读取于
            {new Date(result.updatedAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
              hour12: false,
            })}
            （北京时间） · 当前资料，最近最多 100 轮有效回忆练习
          </p>
          {(result.historyLimited || result.materialsLimited) && (
            <p className="monitor-unavailable" role="status">
              读取已达上限；未显示的记录不能视为不存在。
            </p>
          )}
          {!materials.length && (
            <div className="monitor-empty">
              <BookOpen aria-hidden="true" />
              <h2>
                {materialVersionId || courseId
                  ? "当前范围暂无可展示资料"
                  : "从一份课程资料开始"}
              </h2>
              <p>
                无记录不代表不会。可回到资料查看整理状态，或回看已有练习记录。
              </p>
              <Button onClick={() => onMaterials(courseId)}>
                查看课程资料
              </Button>
            </div>
          )}
          <div className="monitor-grid">
            {materials.map((material) => {
              const course = courses.find(
                (c) => c.courseId === material.courseId,
              );
              const evidence = material.evidence.filter(
                (e) =>
                  filter === "all" ||
                  (filter === "gaps"
                    ? e.verdict === "partial" ||
                      e.verdict === "incorrect" ||
                      !!e.missingPoints?.length
                    : e.state !== "graded"),
              );
              const answered = new Set(
                material.evidence.map((e) => e.questionId),
              );
              return (
                <article
                  className="monitor-course"
                  key={material.materialVersionId}
                >
                  <p className="monitor-eyebrow">
                    {course
                      ? `${course.code} · ${course.name}`
                      : "课程归属待确认"}
                  </p>
                  <h2>{material.title}</h2>
                  <p className="monitor-counts">
                    <span>当前资料题目 {material.points.length} 道</span>
                    <span>
                      本页作答记录 {material.evidence.length} 条（
                      {answered.size} 道原题）
                    </span>
                  </p>
                  {!material.available && (
                    <p className="monitor-unavailable" role="status">
                      来源不可用：当前无法核对题目来源，请到资料页确认整理或可用状态；不能据此判断掌握情况。
                    </p>
                  )}
                  {material.sourceExcluded && (
                    <p className="monitor-unavailable">
                      来源已变更，相关旧记录未继承到当前题目。原作答和报告继续保留在练习记录；来源不可用时报告可能暂不能读取。
                    </p>
                  )}
                  {material.evidenceLimited && (
                    <p className="monitor-note">
                      仅展示此资料最近 20
                      条记录。更多原答与报告请到练习记录查看；同题多次保存不等于多次独立验证。
                    </p>
                  )}
                  <div className="monitor-actions">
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
                    {material.available && (
                      <Button
                        onClick={() => onPractice(material.materialVersionId)}
                      >
                        继续回忆练习
                      </Button>
                    )}
                  </div>
                  {material.available && !material.evidence.length && (
                    <p role="status">
                      {result.historyLimited
                        ? "本次读取范围内未找到作答，完整历史情况未知。"
                        : "暂无当前来源的作答记录。无记录不代表未掌握。"}
                    </p>
                  )}
                  {!!material.evidence.length && !evidence.length && (
                    <p role="status">
                      当前筛选下没有记录，不代表其他题目没有缺漏。
                    </p>
                  )}
                  <ol className="monitor-evidence">
                    {evidence.map((item) => {
                      const question = material.points.find(
                        (p) => p.questionId === item.questionId,
                      );
                      return (
                        <li key={`${item.sessionId}:${item.answerId}`}>
                          <div className="monitor-evidence-meta">
                            <time dateTime={item.savedAt}>
                              {new Date(item.savedAt).toLocaleString("zh-CN", {
                                timeZone: "Asia/Shanghai",
                                hour12: false,
                              })}
                              （北京时间）
                            </time>
                            <span
                              className={`monitor-state ${item.verdict && item.verdict !== "correct" ? "monitor-state-review" : ""}`}
                            >
                              {item.verdict
                                ? verdicts[item.verdict]
                                : states[item.state]}
                            </span>
                          </div>
                          <h3>
                            <StudyText>
                              {question?.prompt ?? item.questionId}
                            </StudyText>
                          </h3>
                          <p>
                            来源：
                            {question?.sources
                              .map(
                                (s) =>
                                  `${s.unit === "image" ? "图片" : "第"} ${s.page}${s.unit === "image" ? "" : " 页"}`,
                              )
                              .join("、") || "位置未知"}
                          </p>
                          {item.missingPoints === null ? (
                            <p>
                              {item.verdict
                                ? "报告未列遗漏，缺漏未知。"
                                : "尚无确认的批改反馈，缺漏未知。"}
                            </p>
                          ) : item.missingPoints.length ? (
                            <div className="monitor-weak">
                              <strong>这次遗漏了</strong>
                              <ul>
                                {item.missingPoints.map((point, i) => (
                                  <li key={i}>
                                    <StudyText>{point}</StudyText>
                                  </li>
                                ))}
                              </ul>
                              {item.omissionsLimited && (
                                <p>更多遗漏请查看原报告。</p>
                              )}
                            </div>
                          ) : (
                            <p>本次批改明确记录：未发现遗漏要点。</p>
                          )}
                          {item.feedback && (
                            <p>
                              <StudyText>{item.feedback}</StudyText>
                            </p>
                          )}
                          <Button
                            variant="outline"
                            onClick={() =>
                              onReport(item.sessionId, item.answerId)
                            }
                          >
                            回看原题、原答与报告
                          </Button>
                        </li>
                      );
                    })}
                  </ol>
                  {material.available && (
                    <details className="monitor-questions">
                      <summary>
                        查看此资料的全部题目（{material.points.length}）
                      </summary>
                      <ul>
                        {material.points.map((point) => (
                          <li key={point.questionId}>
                            <StudyText>{point.prompt}</StudyText>
                            <small>
                              {answered.has(point.questionId)
                                ? "本页有作答记录"
                                : "本页未展示作答，请核对完整记录"}
                            </small>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </article>
              );
            })}
          </div>
        </>
      )}
      <Button variant="ghost" onClick={onHistory}>
        查看全部练习记录与报告
      </Button>
    </section>
  );
}
