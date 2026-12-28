"use client";
import { TaskOrigin } from "./task-origin";
import { z } from "zod";
import { ownedMaterialSchema } from "@/lib/materials/display";
import {
  PERSONAL_MATERIAL_FORMAT,
  PERSONAL_MATERIAL_FORMAT_HEADER,
} from "@/lib/materials/wire-format";
import { boundedLearningJson } from "@/lib/learning/response-capacity";
import { TaskMaterialLink } from "./task-material-link";
import { ReviewTaskAction } from "./account/ReviewTaskDialog";
import { TaskMaterialUnlink } from "./task-material-unlink";
import { TaskPracticeSource } from "./task-practice-source";
import { TaskCompletion } from "./account/TaskCompletion";
import { ReviewTaskContext } from "./learning/ReviewTaskContext";
import { ReviewLinkedTaskStart } from "./learning/ReviewLinkedTaskStart";
import { ReviewTaskRecords } from "./learning/ReviewTaskRecords";
import type { TrustedPrincipal } from "@/lib/stage2-contracts";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ControlIcon } from "../components/control-icon";
import {
  ArrowLeft,
  CalendarDays,
  ExternalLink,
  FileText,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Data } from "@/lib/workbench-types";
import { useMemoryRead } from "@/hooks/use-retained-state";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import type {
  TaskContentBlock,
  TaskDetail,
  TaskRichText,
} from "@/lib/task-detail-types";

const supported = new Set([
  "paragraph",
  "heading_1",
  "heading_2",
  "heading_3",
  "bulleted_list_item",
  "numbered_list_item",
  "to_do",
  "quote",
  "callout",
  "code",
  "divider",
]);
function safeLink(value: string | undefined | null) {
  try {
    const url = new URL(value || "");
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
const readTime = (value: string | null | undefined) =>
  value && !isNaN(Date.parse(value))
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "未记录";
function RichText({ segments }: { segments: TaskRichText[] }) {
  return (
    <>
      {segments.map((part, index) => {
        let text: ReactNode = part.text;
        if (part.code) text = <code>{text}</code>;
        if (part.bold) text = <strong>{text}</strong>;
        if (part.italic) text = <em>{text}</em>;
        if (part.underline) text = <u>{text}</u>;
        if (part.strike) text = <del>{text}</del>;
        const href = safeLink(part.href);
        return (
          <span key={index}>
            {href ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {text}
              </a>
            ) : (
              text
            )}
          </span>
        );
      })}
    </>
  );
}
function Blocks({
  blocks,
  depth = 0,
}: {
  blocks: TaskContentBlock[];
  depth?: number;
}) {
  if (depth > 8)
    return (
      <p className="task-content-unsupported">
        嵌套内容过深，请查看原任务来源。
      </p>
    );
  const output: ReactNode[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index],
      richText = Array.isArray(block.richText) ? block.richText : [],
      children = Array.isArray(block.children) ? block.children : [];
    if (
      block.type === "bulleted_list_item" ||
      block.type === "numbered_list_item"
    ) {
      const type = block.type,
        items: ReactNode[] = [];
      do {
        const item = blocks[index];
        items.push(
          <li key={index}>
            <RichText
              segments={Array.isArray(item.richText) ? item.richText : []}
            />
            {item.children?.length > 0 && (
              <Blocks blocks={item.children} depth={depth + 1} />
            )}
          </li>,
        );
        index++;
      } while (index < blocks.length && blocks[index].type === type);
      index--;
      output.push(
        type === "numbered_list_item" ? (
          <ol key={index}>{items}</ol>
        ) : (
          <ul key={index}>{items}</ul>
        ),
      );
      continue;
    }
    const text = <RichText segments={richText} />;
    let content: ReactNode;
    switch (block.type) {
      case "paragraph":
        content = <p>{richText.length ? text : "\u00a0"}</p>;
        break;
      case "heading_1":
        content = <h2>{text}</h2>;
        break;
      case "heading_2":
        content = <h3>{text}</h3>;
        break;
      case "heading_3":
        content = <h4>{text}</h4>;
        break;
      case "to_do":
        content = (
          <div className="task-content-todo">
            <input
              type="checkbox"
              disabled
              checked={!!block.checked}
              aria-label={
                "只读待办：" + richText.map((part) => part.text).join("")
              }
            />
            <div>{text}</div>
          </div>
        );
        break;
      case "quote":
        content = <blockquote>{text}</blockquote>;
        break;
      case "callout":
        content = <aside className="task-content-callout">{text}</aside>;
        break;
      case "code":
        content = (
          <div className="task-content-code">
            {block.language && <small>{block.language}</small>}
            <pre>
              <code>{richText.map((part) => part.text).join("")}</code>
            </pre>
          </div>
        );
        break;
      case "divider":
        content = <hr />;
        break;
      default:
        content = (
          <p className="task-content-unsupported">
            暂不支持显示 {block.type || "未知"} 内容，请查看原任务来源。
          </p>
        );
    }
    output.push(
      <div className="task-content-block" key={index}>
        {content}
        {children.length > 0 && (
          <div className="task-content-children">
            <Blocks blocks={children} depth={depth + 1} />
          </div>
        )}
      </div>,
    );
  }
  return <>{output}</>;
}
function hasUnsupported(blocks: TaskContentBlock[], depth = 0): boolean {
  return (
    depth > 8 ||
    blocks.some(
      (block) =>
        !supported.has(block.type) ||
        (Array.isArray(block.children) &&
          block.children.length > 0 &&
          hasUnsupported(block.children, depth + 1)),
    )
  );
}

class TaskReadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

function TaskMaterialsSection({
  detail,
  taskId,
  accountId,
  csrfToken,
  onSaved,
}: {
  detail: TaskDetail;
  taskId: string;
  accountId?: string;
  csrfToken?: string | null;
  onSaved: () => void;
}) {
  const { task, source } = detail;
  const access =
    accountId && csrfToken && task.version
      ? { accountId, csrfToken, taskId, version: task.version, onSaved }
      : null;
  const props = {
    title: task.title,
    source,
    hasReview: Boolean(task.reviewLink),
  };
  if (
    !access &&
    !source.materials?.length &&
    source.state !== "unavailable" &&
    (task.reviewLink || !/^\s*practice\s*[:：]/i.test(task.title))
  )
    return null;
  return (
    <section className="task-detail-summary" aria-label="练习与关联资料">
      <h2>练习与关联资料</h2>
      {access ? (
        <>
          <TaskMaterialLink key={taskId + access.version} {...access} />
          <TaskMaterialUnlink {...access} {...props} />
        </>
      ) : (
        <TaskPracticeSource {...props} />
      )}
    </section>
  );
}
export function TaskDetailView({
  taskId,
  data,
  onBack,
  readyForFocus = true,
  principal,
  csrfToken,
  onChanged,
  onOpenReview,
  onReviewCalendar,
}: {
  principal?: TrustedPrincipal | null;
  csrfToken?: string;
  onChanged?: () => void;
  onOpenReview?: (sessionId: string) => void;
  onReviewCalendar?: () => void;
  taskId: string;
  data: Data;
  onBack: () => boolean;
  readyForFocus?: boolean;
}) {
  const preview = data.userRole === "preview",
    expectedOwner =
      data.userRole === "user" ? data.account?.id : "legacy:admin";
  const heading = useRef<HTMLHeadingElement | null>(null);
  const focusedDetail = useRef<string | null>(null);
  const userInteracted = useRef(false);
  useLayoutEffect(() => {
    userInteracted.current = false;
    focusedDetail.current = null;
    const interactions = ["wheel", "touchstart", "pointerdown", "keydown"];
    const abandon = () => {
      userInteracted.current = true;
      for (const name of interactions)
        window.removeEventListener(name, abandon, true);
    };
    for (const name of interactions)
      window.addEventListener(name, abandon, { passive: true, capture: true });
    return () => {
      for (const name of interactions)
        window.removeEventListener(name, abandon, true);
    };
  }, [taskId]);
  const snapshotTask = data.tasks?.find((task) => taskRouteId(task) === taskId);
  const revisions = [
    snapshotTask?.version,
    snapshotTask?.editedAt,
    data.sync?.notionReadAt,
    data.taskSync?.lastReconciledAt,
  ].filter(Boolean);
  const sourceRevision = revisions.length ? JSON.stringify(revisions) : null;
  const read = useMemoryRead(
    `tasks:detail:${taskId}:${sourceRevision ?? "unversioned"}`,
    async (signal) => {
      const response = await fetch(
        "/api/local/tasks/detail?id=" + encodeURIComponent(taskId),
        { signal, cache: "no-store" },
      );
      if (signal.aborted) throw new Error("Read superseded");
      if (response.status === 401) {
        throw new TaskReadError("请重新登录后读取任务详情", response.status);
      }
      const result = (await response.json()) as TaskDetail & { error?: string };
      if (signal.aborted) throw new Error("Read superseded");
      if (!response.ok)
        throw new TaskReadError(
          result.error || "任务详情暂时无法读取",
          response.status,
        );
      if (!expectedOwner || result.ownerId !== expectedOwner) {
        throw new TaskReadError("账号状态已变化", 401);
      }
      if (
        !result.task ||
        !result.body ||
        !result.source ||
        !Array.isArray(result.body.blocks)
      )
        throw new TaskReadError("任务详情格式异常，请重试");
      return result;
    },
    {
      enabled: !preview && Boolean(expectedOwner),
      timeoutMs: 15_000,
      freshMs: sourceRevision ? undefined : 0,
      discardOnError: (error) =>
        error instanceof TaskReadError &&
        [401, 403, 404].includes(error.status ?? 0),
    },
  );
  const detail = read.value;
  const reviewMaterialId = detail?.task.reviewLink?.materialVersionId;
  const reviewMaterials = useMemoryRead(
    `review:materials:${expectedOwner}:${reviewMaterialId ?? "none"}`,
    async (signal) => {
      const response = await fetch("/api/local/v2/materials/mine", {
        credentials: "same-origin",
        cache: "no-store",
        signal,
        headers: {
          "X-Workbench-Material-Course": "1",
          "X-Workbench-Material-Details": "1",
          [PERSONAL_MATERIAL_FORMAT_HEADER]: PERSONAL_MATERIAL_FORMAT,
        },
      });
      if (!response.ok) throw new Error("资料暂时无法读取");
      return z
        .object({
          contractVersion: z.literal("unnc-stage2-v1"),
          materials: ownedMaterialSchema.array().max(1000),
        })
        .strict()
        .parse(await boundedLearningJson(response));
    },
    {
      enabled: Boolean(
        reviewMaterialId &&
        principal?.kind === "account" &&
        principal.accountId === expectedOwner,
      ),
      timeoutMs: 15000,
      discardOnError: () => true,
    },
  );
  const error = read.error instanceof Error ? read.error : undefined;
  const loading = !preview && !detail && !error;
  useEffect(() => {
    if (error instanceof TaskReadError && error.status === 401)
      window.dispatchEvent(new Event("workbench-auth-expired"));
  }, [error]);
  useEffect(() => {
    if (
      !detail ||
      !readyForFocus ||
      focusedDetail.current === taskId ||
      userInteracted.current
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (userInteracted.current) return;
      heading.current?.focus({ preventScroll: true });
      if (document.activeElement !== heading.current) return;
      focusedDetail.current = taskId;
      const scrollY = window.history.state?.workbenchScrollY;
      window.scrollTo({
        top:
          typeof scrollY === "number" && Number.isFinite(scrollY) ? scrollY : 0,
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [detail, readyForFocus, taskId]);
  const sourceView =
      typeof window !== "undefined"
        ? window.history.state?.workbenchTaskSource?.location?.view
        : undefined,
    backLabel =
      sourceView === "today"
        ? "返回首页"
        : sourceView === "courses"
          ? "返回课程任务"
          : sourceView === "report"
            ? "返回批改报告"
            : "返回任务中心";
  const task = detail?.task,
    coursePending = ["unresolved", "unmapped"].includes(
      task?.courseMapping || "",
    ),
    reviewMaterial =
      task?.reviewLink &&
      detail?.source.materials?.find(
        (item) => item.materialVersionId === task.reviewLink?.materialVersionId,
      ),
    ownedReviewMaterial = reviewMaterials.value?.materials.find(
      (item) => item.materialVersionId === reviewMaterialId,
    ),
    reviewTitle = `复测 · ${ownedReviewMaterial?.displayName ?? ownedReviewMaterial?.filename ?? reviewMaterial?.filename ?? "资料名称暂不可用"}`,
    href = safeLink(detail?.source.url),
    blocks = detail?.body.blocks || [],
    partial = detail?.body.state === "partial" || hasUnsupported(blocks);
  const completion = task && (
    <TaskCompletion
      key={task.version}
      task={task}
      principal={principal}
      csrfToken={csrfToken}
      onSaved={() => {
        read.refresh();
        onChanged?.();
      }}
    />
  );
  return (
    <div className="task-detail-view">
      <div className="task-detail-back">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft size={15} />
          {backLabel}
        </Button>
        <span>{task?.reviewLink ? "复习详情" : "任务详情"}</span>
      </div>
      {preview ? (
        <section className="task-detail-state" role="status">
          <FileText />
          <h2>请登录后查看任务详情</h2>
        </section>
      ) : loading ? (
        <section className="task-detail-state" role="status" aria-busy="true">
          <RefreshCw className="spin" />
          <h2>正在读取任务详情…</h2>
          <p>读取当前账号已同步的任务内容。</p>
        </section>
      ) : error && !detail ? (
        <section className="task-detail-state task-detail-error" role="alert">
          <FileText />
          <h2>
            {error instanceof TaskReadError && error.status === 404
              ? "未找到这项任务"
              : "任务详情暂时无法读取"}
          </h2>
          <p>
            {error instanceof TaskReadError && error.status === 404
              ? "此任务不存在或不属于当前账号。请返回列表选择现有任务。"
              : error?.message || "任务详情读取超时，请重试"}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              read.refresh();
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重试读取详情
          </Button>
        </section>
      ) : (
        task &&
        detail && (
          <>
            {!task.reviewLink && completion}
            {read.loading && <p role="status">正在更新任务详情…</p>}
            {Boolean(read.error) && (
              <p role="status">
                更新失败，显示上次读取的内容。{" "}
                <button type="button" onClick={read.refresh}>
                  <ControlIcon icon={RefreshCw} />
                  重试
                </button>
              </p>
            )}
            <header className="task-detail-heading">
              <div>
                <span className="eyebrow">
                  {task.reviewLink
                    ? "复习"
                    : `${taskPublicId(task) || "任务详情"} · ${task.type || "事务"}`}
                </span>
                <h1 tabIndex={-1} ref={heading}>
                  {task.reviewLink ? (
                    <span title={reviewTitle}>{reviewTitle}</span>
                  ) : (
                    task.title
                  )}
                </h1>
              </div>
              <span
                className={
                  "task-detail-status" + (task.completed ? " completed" : "")
                }
              >
                {task.archived
                  ? task.reviewLink && !task.completed
                    ? "已取消安排"
                    : "已归档"
                  : task.completed
                    ? "已完成"
                    : "未完成"}
              </span>
            </header>
            {task.reviewLink ? (
              <>
                {principal?.kind === "account" &&
                  csrfToken &&
                  !task.completed &&
                  !task.archived &&
                  onOpenReview &&
                  (ownedReviewMaterial ||
                    (reviewMaterial && !reviewMaterial.unavailable)) && (
                    <ReviewLinkedTaskStart
                      accountId={principal.accountId}
                      csrfToken={csrfToken}
                      sessionId={task.reviewLink.sessionId}
                      answerId={task.reviewLink.answerId}
                      onOpen={onOpenReview}
                    />
                  )}
                <dl className="task-detail-properties review-task-properties">
                  <div>
                    <dt>复习日期</dt>
                    <dd>
                      {task.due
                        ? task.due + (task.due.length === 10 ? " · 全天" : "")
                        : "未定日"}
                    </dd>
                  </div>
                  <div>
                    <dt>关联课程</dt>
                    <dd>
                      {taskCourseLabel(task, data.courses)}
                      {coursePending && <small>部分课程名称尚未导入</small>}
                    </dd>
                  </div>
                </dl>
                <TaskOrigin task={task} source={detail.source} />
                {!task.completed && completion}
                {principal?.kind === "account" && csrfToken ? (
                  <>
                    <ReviewTaskContext
                      key={`${task.reviewLink.sessionId}:${task.reviewLink.answerId}`}
                      task={task}
                      accountId={principal.accountId}
                      csrfToken={csrfToken}
                    />
                    {reviewMaterials.value &&
                      !ownedReviewMaterial &&
                      !reviewMaterial && (
                        <p role="status">
                          复测原资料暂不可用，恢复该资料后可继续复测。
                        </p>
                      )}
                    {task.completed && (
                      <ReviewTaskRecords
                        reopen={completion}
                        sessionId={task.reviewLink.sessionId}
                        answerId={task.reviewLink.answerId}
                      />
                    )}
                  </>
                ) : (
                  <p role="status">登录后可查看复习题目和原作答。</p>
                )}
                <section className="task-detail-summary" aria-label="关联资料">
                  <h2>关联资料</h2>
                  {ownedReviewMaterial &&
                  !ownedReviewMaterial.originalId &&
                  !ownedReviewMaterial.courseId ? (
                    <p>
                      {ownedReviewMaterial.displayName ??
                        ownedReviewMaterial.filename}{" "}
                      · 资料入口暂不可用
                    </p>
                  ) : ownedReviewMaterial ? (
                    <TaskPracticeSource
                      title={task.title}
                      source={{
                        ...detail.source,
                        state: "ready",
                        materials: [
                          {
                            materialVersionId:
                              ownedReviewMaterial.materialVersionId,
                            courseId: ownedReviewMaterial.courseId ?? null,
                            filename:
                              ownedReviewMaterial.displayName ??
                              ownedReviewMaterial.filename,
                            originalId: ownedReviewMaterial.originalId,
                            pages: [],
                            unavailable: false,
                          },
                        ],
                      }}
                      hasReview
                    />
                  ) : reviewMaterial ? (
                    <TaskPracticeSource
                      title={task.title}
                      source={{ ...detail.source, materials: [reviewMaterial] }}
                      hasReview
                    />
                  ) : (
                    <p>关联资料暂时无法确认。</p>
                  )}
                </section>
                {principal?.kind === "account" &&
                principal.accountId === principal.dataOwner &&
                principal.capabilities.includes("own:tasks:write") &&
                csrfToken &&
                !preview ? (
                  <ReviewTaskAction
                    task={task}
                    accountId={principal.accountId}
                    csrfToken={csrfToken}
                    onChanged={() => {
                      read.refresh();
                      onChanged?.();
                    }}
                  />
                ) : (
                  onReviewCalendar &&
                  !task.archived &&
                  !task.completed && (
                    <button
                      type="button"
                      onClick={() => {
                        if (sourceView === "today") onBack();
                        else onReviewCalendar();
                      }}
                    >
                      <ControlIcon icon={CalendarDays} />
                      在日历调整日期
                    </button>
                  )
                )}
              </>
            ) : (
              <>
                <TaskOrigin task={task} source={detail.source} />
                <dl className="task-detail-properties">
                  <div>
                    <dt>任务日期</dt>
                    <dd>
                      {task.due
                        ? task.due + (task.due.length === 10 ? " · 全天" : "")
                        : "未设置或待确认"}
                    </dd>
                  </div>
                  <div>
                    <dt>开始时间</dt>
                    <dd>
                      {task.start
                        ? task.start +
                          (task.start.length === 10 ? " · 全天" : "")
                        : "未设置"}
                    </dd>
                  </div>
                  <div>
                    <dt>关联课程</dt>
                    <dd>
                      {taskCourseLabel(task, data.courses)}
                      {coursePending && (
                        <small className="task-course-unresolved">
                          部分课程名称尚未导入
                        </small>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>参加要求</dt>
                    <dd>{task.optional ? "选修 / 按需" : "常规要求"}</dd>
                  </div>
                </dl>
                <section className="task-detail-summary">
                  <h2>任务摘要</h2>
                  <p>{task.next || "尚无任务摘要。"}</p>
                </section>
                <TaskMaterialsSection
                  detail={detail}
                  taskId={taskId}
                  accountId={
                    principal?.kind === "account"
                      ? principal.accountId
                      : undefined
                  }
                  csrfToken={csrfToken}
                  onSaved={() => read.refresh()}
                />
                <section
                  className="task-detail-content"
                  aria-label="原始任务正文"
                >
                  <div className="task-detail-section-heading">
                    <h2>任务正文</h2>
                    <span>只读内容</span>
                  </div>
                  {detail.body.state === "unavailable" ? (
                    <div className="task-detail-body-notice" role="status">
                      <h3>暂无已保存的任务正文</h3>
                      <p>当前可查看任务属性和摘要；已有来源链接保留在下方。</p>
                    </div>
                  ) : (
                    <>
                      {partial && (
                        <p className="task-detail-body-notice" role="status">
                          正文展示可能不完整；请结合来源页面确认。
                        </p>
                      )}
                      {blocks.length ? (
                        <div className="task-rich-body">
                          <Blocks blocks={blocks} />
                        </div>
                      ) : detail.body.markdown?.trim() ? (
                        <div className="task-rich-body">
                          <ReactMarkdown
                            skipHtml
                            remarkPlugins={[remarkGfm]}
                            urlTransform={(url) => safeLink(url) || ""}
                            components={{
                              a: ({ href, children }) => {
                                const url = safeLink(href);
                                return url ? (
                                  <a
                                    href={url}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                  >
                                    {children}
                                  </a>
                                ) : (
                                  <span>{children}</span>
                                );
                              },
                              img: ({ alt }) => (
                                <span className="task-content-unsupported">
                                  图片暂无法显示{alt ? "：" + alt : ""}
                                  ，请查看原任务来源。
                                </span>
                              ),
                            }}
                          >
                            {detail.body.markdown}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <p className="task-detail-empty">
                          已保存的任务正文为空。
                        </p>
                      )}
                    </>
                  )}
                  {detail.body.warnings?.length > 0 && (
                    <ul
                      className="task-detail-warnings"
                      aria-label="正文读取提示"
                    >
                      {detail.body.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  )}
                </section>
                <footer className="task-detail-source">
                  <div>
                    <h2>来源</h2>
                    {href ? (
                      <a href={href} target="_blank" rel="noreferrer noopener">
                        打开原任务来源
                        <ExternalLink size={14} />
                      </a>
                    ) : (
                      <p>尚无可打开的来源链接。</p>
                    )}
                  </div>
                  <dl>
                    <div>
                      <dt>来源最后编辑</dt>
                      <dd>{readTime(detail.source.editedAt)}</dd>
                    </div>
                  </dl>
                </footer>
              </>
            )}
          </>
        )
      )}
    </div>
  );
}
