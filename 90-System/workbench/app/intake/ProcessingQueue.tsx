"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  BookOpen,
  Clock3,
  FileText,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { createIntakeClient } from "../../lib/intake/client";
import type {
  CourseIdentity,
  TrustedPrincipal,
  UploadQueueItem,
  UploadQueuePage,
} from "../../lib/stage2-contracts";
import { IntakePanel } from "./IntakePanel";
import "./processing-queue.css";

const labels: Record<UploadQueueItem["state"], string> = {
  queued: "排队中",
  processing: "处理中",
  archived: "已归档",
  deleted: "已移入回收站",
  cancelled: "已取消处理",
  needs_review: "需要核对",
  failed: "处理失败",
  unknown: "结果待确认",
  paused: "已暂停",
};
const stages = {
  parse: "读取文件",
  recognize: "识别整理",
  archive: "归档资料",
};
const active = (item: UploadQueueItem) =>
  ["queued", "processing", "paused"].includes(item.state);
const attention = (item: UploadQueueItem) =>
  ["needs_review", "failed", "unknown"].includes(item.state);
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

export function ProcessingQueue({
  principal,
  csrfToken,
  courses,
  onCourses,
  onArchived,
  onProtectionChange,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  courses: readonly CourseIdentity[];
  onCourses: () => void;
  onArchived: () => void;
  onProtectionChange: (
    active: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
}) {
  const client = useMemo(
    () =>
      createIntakeClient({
        csrfToken,
        accountId:
          principal.kind === "account" ? principal.accountId : undefined,
      }),
    [csrfToken, principal],
  );
  const [page, setPage] = useState<UploadQueuePage | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [review, setReview] = useState<string | null>(null);
  const reviewProtected = useRef(false),
    mounted = useRef(true),
    reading = useRef(false),
    revision = useRef(0);
  const refresh = useCallback(
    async (cursor?: string) => {
      if (reading.current) return;
      reading.current = true;
      const request = ++revision.current;
      setBusy(true);
      try {
        const next = await client.queue(cursor);
        if (!mounted.current || request !== revision.current) return;
        setPage((previous) =>
          cursor && previous
            ? {
                ...next,
                items: [
                  ...previous.items.filter(
                    (item) =>
                      !next.items.some(
                        (fresh) => fresh.intakeId === item.intakeId,
                      ),
                  ),
                  ...next.items,
                ],
              }
            : next,
        );
        setError("");
      } catch {
        if (mounted.current && request === revision.current)
          setError(
            "暂时无法读取队列，以下保留上次确认的状态。刷新只读取进度，不会重新识别或扣额。",
          );
      } finally {
        reading.current = false;
        if (mounted.current && request === revision.current) setBusy(false);
      }
    },
    [client],
  );
  useEffect(() => {
    mounted.current = true;
    let current = true;
    void Promise.resolve().then(() => {
      if (current) void refresh();
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 15000);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      current = false;
      mounted.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      onProtectionChange(false, []);
    };
  }, [refresh, onProtectionChange]);
  const protectReview = useCallback(
    (value: boolean, contents?: Array<{ id: string; content: string }>) => {
      reviewProtected.current = value;
      onProtectionChange(value, contents);
    },
    [onProtectionChange],
  );
  const closeReview = () => {
    if (
      reviewProtected.current &&
      !window.confirm("核对内容尚未保存，关闭会丢弃本页编辑。是否继续？")
    )
      return;
    setReview(null);
    reviewProtected.current = false;
    onProtectionChange(false, []);
  };
  const items = page?.items ?? [];
  const visible = items.filter(
    (item) =>
      filter === "all" ||
      (filter === "active"
        ? active(item)
        : filter === "attention"
          ? attention(item)
          : item.state === "archived"),
  );
  return (
    <section className="processing-queue" aria-label="资料处理队列">
      <div className="processing-intro">
        <div className="processing-intro-icon">
          <Archive size={25} aria-hidden="true" />
        </div>
        <div>
          <h2>资料在这里继续整理</h2>
          <p>
            上传成功后由服务器排队处理，离开页面也会继续。完成后归档到你选择的课程；需要核对的内容会留在这里。
          </p>
        </div>
        <Button variant="outline" onClick={onCourses}>
          <BookOpen size={16} aria-hidden="true" />
          返回课程
        </Button>
      </div>
      <div className="processing-summary" aria-label="已读取的资料状态">
        {[
          ["待处理", items.filter(active).length],
          ["需关注", items.filter(attention).length],
          ["已归档", items.filter((item) => item.state === "archived").length],
        ].map(([label, count]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>
              {page ? count : "—"}
              <small>份</small>
            </strong>
          </div>
        ))}
      </div>
      <div className="processing-toolbar">
        <label>
          查看状态
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="all">全部资料</option>
            <option value="active">排队与处理中</option>
            <option value="attention">需要关注</option>
            <option value="archived">已归档</option>
          </select>
        </label>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw
            size={16}
            aria-hidden="true"
            className={busy ? "spin" : ""}
          />
          {busy ? "正在读取…" : "刷新进度"}
        </Button>
      </div>
      <p className="processing-help">
        统计仅包含当前已读取的资料。AI
        识别和整理可能存在错误，归档后仍请核对原件与整理内容。
      </p>
      {error && (
        <p role="alert" className="processing-error">
          {error}
        </p>
      )}
      {!page ? (
        <p role="status" className="processing-empty">
          {busy ? "正在读取你的处理队列…" : "暂未读取到队列。请刷新进度重试。"}
        </p>
      ) : !visible.length ? (
        <div className="processing-empty">
          <Clock3 size={24} aria-hidden="true" />
          <h3>
            {items.length ? "这个状态下暂时没有资料" : "队列里还没有资料"}
          </h3>
          <p>
            {items.length
              ? "换一个筛选条件，查看其他资料的进度。"
              : "在课程页选择课程并上传，资料会自动进入处理队列。"}
          </p>
        </div>
      ) : (
        <ul className="processing-list">
          {visible.map((item) => (
            <li
              key={item.intakeId}
              className="processing-item"
              data-state={item.state}
            >
              <div className="processing-file-icon">
                <FileText size={22} aria-hidden="true" />
              </div>
              <div className="processing-item-body">
                <div className="processing-item-heading">
                  <h3>{item.filename}</h3>
                  <span className="processing-state">{labels[item.state]}</span>
                </div>
                <p className="processing-course">{item.courseName}</p>
                <div className="processing-meta">
                  <span>
                    {item.generateExercises ? (
                      <>
                        <Sparkles size={14} aria-hidden="true" />
                        整理并生成练习题
                      </>
                    ) : (
                      "仅整理归档"
                    )}
                  </span>
                  <time dateTime={item.uploadedAt}>
                    {date(item.uploadedAt)} 上传
                  </time>
                </div>
                <p className="processing-item-note">
                  {item.state === "archived"
                    ? item.reviewRequired
                      ? "已归档到课程。AI 整理内容尚待人工核对。"
                      : "资料已归档到所选课程。"
                    : item.state === "processing"
                      ? `正在${item.stage ? stages[item.stage] : "处理资料"}，可以离开本页。`
                      : item.state === "queued"
                        ? "等待服务器处理，无需保持页面打开。"
                        : item.state === "unknown"
                          ? "处理结果尚未确认。原件保留，不会自动重发识别或退额。"
                          : item.state === "paused"
                            ? "处理暂时暂停，资料仍保留。请稍后读取最新进度。"
                            : item.state === "failed"
                              ? "本次处理未完成，资料仍保留。不会自动重试识别。"
                              : "资料暂未归档，请核对分类和整理结果。"}
                </p>
                {item.errorCode && (
                  <small className="processing-code">
                    状态代码：{item.errorCode}
                  </small>
                )}
                {item.state === "needs_review" && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (
                        !review ||
                        review === item.intakeId ||
                        !reviewProtected.current ||
                        window.confirm("当前核对内容尚未保存。是否切换资料？")
                      )
                        setReview(item.intakeId);
                    }}
                  >
                    核对并归档
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <div className="processing-more">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void refresh(page.nextCursor!)}
          >
            读取更多资料
          </Button>
        </div>
      )}
      {review && (
        <section className="processing-review" aria-label="核对待归档资料">
          <div className="processing-review-heading">
            <h2>核对待归档资料</h2>
            <Button variant="ghost" onClick={closeReview}>
              关闭核对
            </Button>
          </div>
          <IntakePanel
            key={review}
            principal={principal}
            csrfToken={csrfToken}
            exactCourses={courses}
            intakeId={review}
            client={client}
            onProtectionChange={protectReview}
            onCommitted={() => {
              reviewProtected.current = false;
              onProtectionChange(false, []);
              setReview(null);
              onArchived();
              void refresh();
            }}
          />
        </section>
      )}
    </section>
  );
}
