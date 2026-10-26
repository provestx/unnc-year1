"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowLeft, ExternalLink, FileText, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Data } from "@/lib/workbench-types";
import { taskCourseLabel, taskPublicId } from "@/lib/task-course-label";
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

export function TaskDetailView({
  taskId,
  data,
  onBack,
  readyForFocus = true,
}: {
  taskId: string;
  data: Data;
  onBack: () => boolean;
  readyForFocus?: boolean;
}) {
  const preview = data.userRole === "preview",
    expectedOwner =
      data.userRole === "user" ? data.account?.id : "legacy:admin";
  const [value, setValue] = useState<{
      id: string;
      detail?: TaskDetail;
      error?: string;
      status?: number;
    }>({ id: "" }),
    [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const focusedDetail = useRef<TaskDetail | null>(null);
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 15000);
    let current = true;
    void (async () => {
      try {
        const response = await fetch(
          "/api/local/tasks/detail?id=" + encodeURIComponent(taskId),
          { signal: controller.signal, cache: "no-store" },
        );
        if (response.status === 401) {
          if (current)
            window.dispatchEvent(new Event("workbench-auth-expired"));
          return;
        }
        const result = (await response.json()) as TaskDetail & {
          error?: string;
        };
        if (!response.ok) {
          if (current)
            setValue({
              id: taskId,
              status: response.status,
              error: result.error || "任务详情暂时无法读取",
            });
          return;
        }
        if (!expectedOwner || result.ownerId !== expectedOwner) {
          if (current)
            window.dispatchEvent(new Event("workbench-auth-expired"));
          return;
        }
        if (
          !result.task ||
          !result.body ||
          !result.source ||
          !Array.isArray(result.body.blocks)
        )
          throw new Error("任务详情格式异常，请重试");
        if (current) setValue({ id: taskId, detail: result });
      } catch (error) {
        if (current)
          setValue({
            id: taskId,
            error:
              error instanceof Error && error.name !== "AbortError"
                ? error.message
                : "任务详情读取超时，请重试",
          });
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => {
      current = false;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [taskId, retry, preview, expectedOwner]);
  const detail = value.id === taskId ? value.detail : undefined,
    error = value.id === taskId ? value.error : undefined,
    loading = !preview && !detail && !error;
  useEffect(() => {
    if (!detail || !readyForFocus || focusedDetail.current === detail) return;
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      if (document.activeElement !== heading.current) return;
      focusedDetail.current = detail;
      const scrollY = window.history.state?.workbenchScrollY;
      window.scrollTo({
        top:
          typeof scrollY === "number" && Number.isFinite(scrollY) ? scrollY : 0,
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [detail, readyForFocus]);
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
    href = safeLink(detail?.source.url),
    blocks = detail?.body.blocks || [],
    partial = detail?.body.state === "partial" || hasUnsupported(blocks);
  return (
    <div className="task-detail-view">
      <div className="task-detail-back">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft size={15} />
          {backLabel}
        </Button>
        <span>任务详情 · 只读</span>
      </div>
      {preview ? (
        <section className="task-detail-state" role="status">
          <FileText />
          <h2>私人任务详情仅对所属账号开放</h2>
          <p>预览账号可以查看获准展示的任务摘要。</p>
        </section>
      ) : loading ? (
        <section className="task-detail-state" role="status" aria-busy="true">
          <RefreshCw className="spin" />
          <h2>正在读取任务详情…</h2>
          <p>读取当前账号已同步的任务内容。</p>
        </section>
      ) : error ? (
        <section className="task-detail-state task-detail-error" role="alert">
          <FileText />
          <h2>
            {value.status === 404 ? "未找到这项任务" : "任务详情暂时无法读取"}
          </h2>
          <p>
            {value.status === 404
              ? "此任务不存在或不属于当前账号。请返回列表选择现有任务。"
              : error}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setValue({ id: "" });
              setRetry((n) => n + 1);
            }}
          >
            重试读取详情
          </Button>
        </section>
      ) : (
        task &&
        detail && (
          <>
            <header className="task-detail-heading">
              <div>
                <span className="eyebrow">
                  {taskPublicId(task) || "任务详情"} · {task.type || "事务"}
                </span>
                <h1 tabIndex={-1} ref={heading}>
                  {task.title}
                </h1>
              </div>
              <span
                className={
                  "task-detail-status" + (task.completed ? " completed" : "")
                }
              >
                {task.completed ? "已完成" : "未完成"}
              </span>
            </header>
            <dl className="task-detail-properties">
              <div>
                <dt>截止时间 · 北京时间</dt>
                <dd>
                  {task.due
                    ? task.due + (task.due.length === 10 ? " · 全天" : "")
                    : "无截止"}
                </dd>
              </div>
              <div>
                <dt>开始时间 · 北京时间</dt>
                <dd>
                  {task.start
                    ? task.start + (task.start.length === 10 ? " · 全天" : "")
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
                <dd>{task.optional ? "按需参加" : "必须完成"}</dd>
              </div>
            </dl>
            <section className="task-detail-summary">
              <h2>任务摘要</h2>
              <p>{task.next || "尚无任务摘要。"}</p>
            </section>
            <section className="task-detail-content" aria-label="原始任务正文">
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
                    <p className="task-detail-empty">已保存的任务正文为空。</p>
                  )}
                </>
              )}
              {detail.body.warnings?.length > 0 && (
                <ul className="task-detail-warnings" aria-label="正文读取提示">
                  {detail.body.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              )}
            </section>
            <footer className="task-detail-source">
              <div>
                <h2>来源与读取时间</h2>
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
                  <dt>任务快照读取</dt>
                  <dd>{readTime(detail.source.snapshotReadAt)}</dd>
                </div>
                <div>
                  <dt>正文缓存读取</dt>
                  <dd>{readTime(detail.source.bodyReadAt)}</dd>
                </div>
                <div>
                  <dt>来源最后编辑</dt>
                  <dd>{readTime(detail.source.editedAt)}</dd>
                </div>
              </dl>
            </footer>
          </>
        )
      )}
    </div>
  );
}
