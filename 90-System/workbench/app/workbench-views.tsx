"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDraftSave } from "@/hooks/use-draft-save";
import { convergeSessionReview, syncState } from "@/lib/workbench-state.mjs";
import {
  BookOpen,
  ExternalLink,
  Brain,
  Save,
  Download,
  CheckCircle2,
  RefreshCw,
  Link2,
  NotebookPen,
  Target,
  ArrowLeft,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { PracticeLifecycle } from "@/lib/practice-lifecycle.mjs";
import { readPracticeSession } from "@/lib/practice-read.mjs";
import {
  practiceArchiveIntent,
  archivePracticeWithReadback,
} from "@/lib/practice-archive.mjs";
import { aggregateModelUsage } from "@/lib/model-usage.mjs";
import type {
  Data,
  Session,
  Review,
  CloudSync,
  RecallMode,
  Item,
  DrillAttempt,
  ReviewItem,
} from "@/lib/workbench-types";
import { drillPassed } from "@/lib/recall.mjs";
import { guidedReviewItems } from "@/lib/drill.mjs";
import { DrillFeedback, DrillAttempts } from "./drill-feedback";
const formatTime = (s: string | null | undefined) =>
  s
    ? new Date(s).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "尚未读取";
function sessionInput(s: Session) {
  return {
    ...s,
    items: s.items.map((i) => {
      const copy = { ...i };
      delete copy.drillAttempts;
      return copy;
    }),
  };
}
function download(
  name: string,
  text: string,
  type = "text/markdown;charset=utf-8",
) {
  const a = document.createElement("a"),
    url = URL.createObjectURL(new Blob([text], { type }));
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export { CoursesView } from "./courses-view";
function sessionState(s: Session) {
  const r = s.review;
  if (s.historyStatus === "no-answer") return "无有效作答 · 未计入学习状态";
  return r?.status === "graded"
    ? r.importedAt
      ? "已批改 · 已写入记录"
      : "已批改 · 待写入记录"
    : r?.status === "grading"
      ? "批改中"
      : r?.status === "failed"
        ? "批改失败"
        : "待批改";
}
export function syncRunning(s: CloudSync | null | undefined, now: string) {
  return syncState(s, Date.parse(now)) === "running";
}
export async function startSync(path: string, body?: unknown) {
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
      signal: controller.signal,
    });
    const d = (await r.json()) as CloudSync & { error?: string };
    if (!r.ok) throw new Error(d.error || "唤起同步失败，请重试");
    if (!d.firedAt || !Number.isFinite(Date.parse(d.firedAt)))
      throw new Error("未收到有效同步状态，请重新读取后重试");
    return {
      firedAt: d.firedAt,
      url: d.url,
      finishedAt: d.finishedAt,
    } as CloudSync;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError")
      throw new Error("唤起同步超时，请重新读取状态或重试");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

function ReviewPanel({
  session,
  cloud,
  preview,
  grading,
  error,
  onGrade,
  onBack,
  sync,
  now,
  importing,
  onImport,
  onArchive,
  archiving,
  loading = false,
}: {
  session: Session;
  cloud: boolean;
  preview?: boolean;
  grading: boolean;
  error: string;
  onGrade: () => void;
  onBack: () => void;
  sync: CloudSync | null;
  now: string;
  importing: boolean;
  onImport: () => void;
  onArchive?: () => void;
  archiving: boolean;
  loading?: boolean;
}) {
  const review = session.review,
    graded = review?.status === "graded",
    hasValidAnswer =
      session.hasValidAnswer ??
      session.items.some((i) => i.state === "answered" && !!i.answer.trim()),
    awaitingImport =
      cloud && !preview && graded && hasValidAnswer && !review.importedAt,
    running = syncRunning(sync, now),
    count = (v: string) =>
      review?.items.filter((i) => i.verdict === v).length || 0,
    skipped = session.items.filter((i) => i.state !== "answered").length;
  const isDrill = session.mode === "drill";
  const guided = session.drillFlow === "guided-v1";
  const uniqueIds = [...new Set(session.items.map((i) => i.id))];
  const usage = aggregateModelUsage(review?.items || []);
  const tokens = (value: number | null) =>
    value === null ? "未提供" : value.toLocaleString("zh-CN");

  return (
    <>
      {preview ? (
        <div className="finished-heading">
          <CheckCircle2 size={28} />
          <h2>
            {graded
              ? "预览批改结果（仅本页）"
              : grading
                ? "模型批改中…"
                : "预览模式：回答仅在当前页面保留"}
          </h2>
          <p>
            {graded && !hasValidAnswer
              ? "本轮没有有效作答，未计入学习状态。结果仅在当前页面保留，可以导出；刷新或退出后清空。"
              : graded && guided
                ? `本轮逐项补练已结束；${session.items.filter(drillPassed).length}/${session.items.length} 个要点答对。掌握度、连续正确次数与复习安排沿用原记录。${preview ? "结果只保留在当前页面。" : review.importedAt ? "补练原文已写入学习记录。" : "每次原答、补答和反馈已保存在云端；可点“立即入账”追加补练记录。"}`
                : graded
                  ? `正确 ${count("正确")} · 部分正确 ${count("部分正确")} · 错误 ${count("错误")}${skipped ? ` · 未作答/跳过 ${skipped}` : ""}。结果只显示在本页，不保存、不入账，掌握度和复习日期仍是 admin 当前状态；刷新或退出即清空。`
                  : grading
                    ? "按课程整理笔记逐题批改，通常一两分钟，请留在此页。"
                    : "本轮回答只在当前页面。可以请云端模型批改：回答只为这次批改发送给模型，结果只显示在本页，不保存、不入账、不改变任何记录。刷新或退出即清空；需要保留可以导出到本机。"}
          </p>
        </div>
      ) : (
        <div className="finished-heading">
          <CheckCircle2 size={28} />
          <h2>
            {graded && !hasValidAnswer
              ? "本轮已结束 · 无有效作答"
              : graded
                ? guided
                  ? "精细追问补练结果"
                  : isDrill
                    ? "精细追问批改结果"
                    : session.mode === "mastery"
                      ? "掌握检测批改结果"
                      : "旧版练习批改结果"
                : grading || review?.status === "grading"
                  ? "云端批改中…"
                  : isDrill
                    ? "精细追问回答已保存"
                    : session.mode === "mastery"
                      ? "掌握检测回答已保存"
                      : "旧版练习回答已保存"}
          </h2>
          <p>
            {graded && !hasValidAnswer
              ? "本轮没有有效作答，未计入学习状态；掌握度、复习日期和正式学习统计保持原记录。原始练习仍可查看、导出或移入回收站。"
              : graded && guided
                ? `本轮逐项补练已结束；${session.items.filter(drillPassed).length}/${session.items.length} 个要点答对。掌握度、连续正确次数与复习安排沿用原记录。${review.importedAt ? "补练原文已写入学习记录。" : running ? "学习助手正在同步补练原文。" : "每次原答、补答和反馈已保存在云端；可点“立即入账”追加补练记录。"}`
                : graded
                  ? `正确 ${count("正确")} · 部分正确 ${count("部分正确")} · 错误 ${count("错误")}${skipped ? ` · 未作答/跳过 ${skipped}` : ""}。${isDrill ? "本轮按原题合并评定；未完成小问会在下方列出。本轮补练不代表重新完整检测原题。" : ""}${review.importedAt ? "已写入学习记录和 Notion。" : running ? "掌握度和下次复习日期已在网站更新；学习助手正在云端同步，写入正式记录和 Notion，约 5–10 分钟后刷新查看。" : "掌握度和下次复习日期已在网站更新。点“立即入账”由学习助手写入正式记录和 Notion；不点也会在今晚 22:30 或明早启动检查时写入。"}`
                  : grading || review?.status === "grading"
                    ? "按课程整理笔记逐题批改，通常一两分钟。请留在此页等待；如超过 5 分钟没有结果，可以重新批改。"
                    : cloud
                      ? "由云端按批改规则逐题判定。"
                      : "待学习助手统一批改，掌握度和复习日期沿用原记录。"}
          </p>
        </div>
      )}
      {error && (
        <p className="danger" role="alert">
          {error}
        </p>
      )}
      {review?.status === "failed" && review.error && !error && (
        <p className="danger">上次批改失败：{review.error}</p>
      )}
      <div className="session-actions">
        {cloud && !graded && (
          <Button onClick={onGrade} disabled={grading || loading}>
            {grading ? (
              <RefreshCw className="spin" size={16} />
            ) : (
              <Brain size={16} />
            )}
            {review?.status === "failed"
              ? "重新批改"
              : preview
                ? "模型批改（结果仅本页）"
                : "开始批改"}
          </Button>
        )}
        {awaitingImport &&
          (running ? (
            <a
              className="notion-link"
              href={sync?.url || "https://claude.ai/code/routines"}
              target="_blank"
              rel="noreferrer"
            >
              入账进行中 · 查看进度
              <ExternalLink size={15} />
            </a>
          ) : (
            <Button onClick={onImport} disabled={importing || loading}>
              {importing ? (
                <RefreshCw className="spin" size={16} />
              ) : (
                <NotebookPen size={16} />
              )}
              立即入账
            </Button>
          ))}
        <Button
          variant="outline"
          onClick={() =>
            download(`recall-${session.id}.md`, exportSession(session))
          }
        >
          <Download size={16} />
          {preview
            ? "导出本轮回答到本机"
            : cloud
              ? "导出原始回答"
              : "导出给学习助手批改"}
        </Button>
        <Button
          variant="outline"
          onClick={onBack}
          disabled={grading || archiving || loading}
        >
          返回练习列表
        </Button>
        {onArchive && (
          <Button
            variant="outline"
            onClick={onArchive}
            disabled={
              grading ||
              archiving ||
              importing ||
              loading ||
              review?.status === "grading"
            }
          >
            <Trash2 size={16} />
            删除本轮记录
          </Button>
        )}
      </div>
      {graded && hasValidAnswer && usage.calls > 0 && (
        <p className="muted">
          本轮模型用量：输入 {tokens(usage.promptTokens)} · 输出{" "}
          {tokens(usage.completionTokens)} · 缓存命中{" "}
          {tokens(usage.cacheHitTokens)} token
        </p>
      )}
      <div className="answer-list">
        {isDrill
          ? uniqueIds.map((qid) => {
              const subItems = session.items.filter((i) => i.id === qid);
              const r = graded
                ? review.items.find((x) => x.id === qid)
                : undefined;
              return (
                <article key={qid} className="drill-review-card">
                  <div className="eyebrow">
                    {qid} ·{" "}
                    {r?.verdict ? (
                      <span className={"verdict verdict-" + r.verdict}>
                        {r.verdict}
                      </span>
                    ) : subItems.every((s) => s.state === "answered") ? (
                      "全部小问已答"
                    ) : subItems.some((s) => s.state === "answered") ? (
                      "部分小问已答"
                    ) : (
                      "未回答/跳过"
                    )}
                  </div>
                  <div className="drill-sub-list">
                    {subItems.map((sub) => (
                      <div
                        key={sub.subIndex || sub.question}
                        className="drill-sub-row"
                      >
                        <span className="drill-sub-label">
                          小问 {sub.subIndex}/{sub.subTotal}：{sub.question}
                        </span>
                        <p className="drill-sub-answer">
                          {sub.answer ||
                            (sub.state === "skipped"
                              ? "【此小问跳过】"
                              : "【未回答】")}
                        </p>
                        <DrillAttempts attempts={sub.drillAttempts} />
                      </div>
                    ))}
                  </div>
                  {r?.verdict && (
                    <div className="review-detail">
                      {r.gaps && (
                        <p>
                          <strong>缺漏：</strong>
                          {r.gaps}
                        </p>
                      )}
                      {r.misconceptions && (
                        <p>
                          <strong>误解：</strong>
                          {r.misconceptions}
                        </p>
                      )}
                      {r.keyPoints.length > 0 && (
                        <>
                          <strong>正确要点</strong>
                          <ul>
                            {r.keyPoints.map((k, n) => (
                              <li key={n}>{k}</li>
                            ))}
                          </ul>
                        </>
                      )}
                      {r.uncertain && (
                        <p className="muted">【待核实】{r.uncertain}</p>
                      )}
                      {r.nextStem && (
                        <p>
                          <strong>下次题干：</strong>
                          {r.nextStem}
                        </p>
                      )}
                      {r.correctionNote && (
                        <p className="review-correction">
                          {r.correctionNote}
                          {r.cloudOriginal
                            ? `（云端原判：${r.cloudOriginal.verdict || "—"}／${r.cloudOriginal.mastery}${r.cloudOriginal.substantive ? "，计入实质性错误" : ""}）`
                            : ""}
                        </p>
                      )}
                      <p className="review-meta">
                        {preview ? "预览参考，未计入记录 · " : ""}
                        {r.guidedPractice
                          ? "引导补练 · 掌握度与复习安排沿用原记录"
                          : `本轮追问漏点已评定 · 题目掌握度 ${r.masteryBefore || "未作答"} → ${r.mastery} · 下次复习 ${r.next}${r.substantive ? " · 计入实质性错误" : ""}`}
                      </p>
                    </div>
                  )}
                </article>
              );
            })
          : session.items.map((i) => {
              const r = graded
                ? review.items.find((x) => x.id === i.id)
                : undefined;
              return (
                <article key={i.id}>
                  <div className="eyebrow">
                    {i.id} ·{" "}
                    {r?.verdict ? (
                      <span className={"verdict verdict-" + r.verdict}>
                        {r.verdict}
                      </span>
                    ) : i.state === "answered" ? (
                      "已回答"
                    ) : i.state === "skipped" ? (
                      "跳过"
                    ) : (
                      "未回答"
                    )}
                  </div>
                  <h3>{i.question}</h3>
                  <p>{i.answer || "本题保持原状态和到期日。"}</p>
                  {r?.verdict && (
                    <div className="review-detail">
                      {r.gaps && (
                        <p>
                          <strong>缺漏：</strong>
                          {r.gaps}
                        </p>
                      )}
                      {r.misconceptions && (
                        <p>
                          <strong>误解：</strong>
                          {r.misconceptions}
                        </p>
                      )}
                      {r.keyPoints.length > 0 && (
                        <>
                          <strong>正确要点</strong>
                          <ul>
                            {r.keyPoints.map((k, n) => (
                              <li key={n}>{k}</li>
                            ))}
                          </ul>
                        </>
                      )}
                      {r.uncertain && (
                        <p className="muted">【待核实】{r.uncertain}</p>
                      )}
                      {r.nextStem && (
                        <p>
                          <strong>下次题干：</strong>
                          {r.nextStem}
                        </p>
                      )}
                      {r.correctionNote && (
                        <p className="review-correction">
                          {r.correctionNote}
                          {r.cloudOriginal
                            ? `（云端原判：${r.cloudOriginal.verdict || "—"}／${r.cloudOriginal.mastery}${r.cloudOriginal.substantive ? "，计入实质性错误" : ""}）`
                            : ""}
                        </p>
                      )}
                      {
                        <p className="review-meta">
                          {preview ? "预览参考，未计入记录 · 若计入：" : ""}
                          题目掌握度 {r.masteryBefore || "未作答"} → {r.mastery}{" "}
                          · 下次复习 {r.next}
                          {r.substantive ? " · 计入实质性错误" : ""}
                        </p>
                      }
                    </div>
                  )}
                </article>
              );
            })}
      </div>
    </>
  );
}

function exportSession(s: Session) {
  const isDrill = s.mode === "drill";
  if (isDrill) {
    const qIds = [...new Set(s.items.map((i) => i.id))];
    const done = s.items.filter((i) => i.state === "answered").length;
    const skipped = s.items.filter((i) => i.state === "skipped").length;
    const pending = s.items.filter((i) => i.state === "pending").length;
    const body = qIds
      .map((qid) => {
        const subItems = s.items.filter((i) => i.id === qid);
        const first = subItems[0];
        const subs = subItems
          .map(
            (sub) =>
              `### 小问 ${sub.subIndex || 1}/${sub.subTotal || subItems.length}：${sub.question}\n\n状态：${sub.state === "answered" ? "已回答" : sub.state === "skipped" ? "跳过" : "未回答"}\n\n原始回答：\n\n${sub.answer || "（未作答/跳过）"}${sub.drillAttempts?.map((a, n) => `\n\n第 ${n + 1} 次回答（${a.verdict}）：\n\n${a.answer}\n\n对应要点：${a.keyPoints.join("；")}\n缺漏：${a.gaps || "无"}；误解：${a.misconceptions || "无"}`).join("") || ""}`,
          )
          .join("\n\n");
        return `## ${qid}\n\n${first.originalQuestion ? `原题：${first.originalQuestion}\n\n` : ""}${subs}`;
      })
      .join("\n\n---\n\n");

    return `# 回忆练习 · 精细追问 · 待批改\n\n练习 ID：${s.id}\n保存时间：${s.updatedAt}\n模式：精细追问\n原题数：${qIds.length}；小问数：${s.items.length}（已回答：${done}；跳过：${skipped}；未回答：${pending}）\n\n${s.drillFlow === "guided-v1" ? "本轮为逐项反馈后的引导补练；仅追加补练原文和诊断，不更新 tracker、题干、复习日期或错误次数。" : "请按 UNNC-Year1/AGENTS.md 批改本轮，保留原文；本文件为工作台草稿，尚未写入课程正式回答、tracker、错题或 Notion。"}同一原题的多个小问归并为一条正式题级结果；整题未答保持原状态，部分作答不得仅凭已答部分判整题掌握。\n\n${body}`;
  }

  const done = s.items.filter((i) => i.state === "answered").length;
  return `# 回忆练习 · ${s.mode === "mastery" ? "掌握检测 · " : ""}待批改\n\n练习 ID：${s.id}\n保存时间：${s.updatedAt}\n${s.mode ? `模式：${s.mode === "mastery" ? "掌握检测" : "精细追问"}\n` : ""}已回答：${done}；跳过：${s.items.filter((i) => i.state === "skipped").length}；未回答：${s.items.filter((i) => i.state === "pending").length}\n\n请按 UNNC-Year1/AGENTS.md 批改本轮，保留原文；本文件为工作台草稿，尚未写入课程正式回答、tracker、错题或 Notion。跳过和未回答保持原到期日。\n\n${s.items.map((i) => `## ${i.id}\n\n题干：${i.question}\n\n状态：${i.state === "answered" ? "已回答" : i.state === "skipped" ? "跳过" : "未回答"}\n\n原始回答：\n\n${i.answer}\n`).join("\n")}`;
}

export function PracticeView(
  props: Parameters<typeof AvailablePracticeView>[0],
) {
  if (
    props.data.accountPreview === true ||
    props.data.userRole === "user" ||
    props.data.previewDisabled?.includes("practice")
  )
    return (
      <div className="account-feature-disabled" role="status">
        <h2>回忆练习与批改暂未开放</h2>
        <p>本次账号预览支持登录与查看自己的课程资料。</p>
      </div>
    );
  return <AvailablePracticeView {...props} />;
}
function AvailablePracticeView({
  data,
  onChanged,
  initialCourse = "CALC",
  mode = "mastery",
  onModeChange,
  onHistory,
  onBackToList,
  initialSession,
  archivedSessionIds = [],
  onArchived,
  onProtectionChange,
  onConfirmLeave,
  onCourseChange,
  onSyncStarted,
  cloudSync = null,
  syncNow = new Date().toISOString(),
}: {
  data: Data;
  onChanged: () => void;
  initialCourse?: string;
  mode?: RecallMode;
  onModeChange?: (m: RecallMode) => void;
  onHistory?: (course?: string, status?: string) => void;
  onBackToList?: () => boolean;
  initialSession?: Session | null;
  archivedSessionIds?: string[];
  onArchived?: (id: string, archived: boolean) => void;
  onProtectionChange?: (
    protectedInput: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
  onConfirmLeave?: (
    message: string,
    destructive: boolean,
    ids?: string[],
  ) => boolean;
  onCourseChange?: (course: string) => void;
  onSyncStarted?: (sync: CloudSync) => void;
  cloudSync?: CloudSync | null;
  syncNow?: string;
}) {
  const [masterySession, setMasterySession] = useState<Session | null>(null);
  const [drillSession, setDrillSession] = useState<Session | null>(null);
  const [legacySession, setLegacySession] = useState<Session | null>(null);

  const [masteryAnswer, setMasteryAnswer] = useState("");
  const [drillAnswer, setDrillAnswer] = useState("");
  const [legacyAnswer, setLegacyAnswer] = useState("");

  const [masterySaved, setMasterySaved] = useState("");
  const [drillSaved, setDrillSaved] = useState("");
  const [legacySaved, setLegacySaved] = useState("");

  const lifecycle = useRef(new PracticeLifecycle()),
    blockedIds = useRef(new Set<string>()),
    previousArchives = useRef(new Set<string>()),
    controllers = useRef(new Map<AbortController, string>()),
    protectionContentsRef = useRef<Array<{ id: string; content: string }>>([]),
    activeRead = useRef<AbortController | null>(null),
    inputRevisions = useRef(
      new Map<string, { content: string; revision: number }>(),
    ),
    pendingReadApproval = useRef<{
      candidateId: string;
      content: string;
      replacingIds: string[];
    } | null>(null),
    resumeSequence = useRef(0),
    activeIds = useRef({ busy: "", grading: "", importing: "", loading: "" });
  const [archiveTarget, setArchiveTarget] = useState<Session | null>(null),
    [archiveBusy, setArchiveBusy] = useState(false),
    [archiveError, setArchiveError] = useState(""),
    [loadingSessionId, setLoadingSessionId] = useState("");
  const [readFailure, setReadFailure] = useState<{
    candidate: Session;
    message: string;
  } | null>(null);
  const archiveIntent = useRef<ReturnType<typeof practiceArchiveIntent> | null>(
    null,
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [grading, setGrading] = useState(false),
    [importing, setImporting] = useState(false);
  const cloud = data.storageMode === "cloud";
  // preview：练习只存在本组件内存，刷新或退出即清空；不读取也不显示 admin 的练习记录。
  const preview = data.userRole === "preview";
  const [previewSessions, setPreviewSessions] = useState<Session[]>([]);
  const [previewList, setPreviewList] = useState<string | null>(null);
  const locallySaved = [masterySession, drillSession, legacySession].filter(
    (s): s is Session =>
      !!s?.id &&
      !!s.updatedAt &&
      !blockedIds.current.has(s.id) &&
      !archivedSessionIds.includes(s.id),
  );
  const visibleSessions = preview
    ? previewSessions
    : [
        ...locallySaved,
        ...data.sessions.filter(
          (s) =>
            !s.archivedAt &&
            !blockedIds.current.has(s.id || "") &&
            !archivedSessionIds.includes(s.id || "") &&
            !locallySaved.some((local) => local.id === s.id),
        ),
      ].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  const roundSize = 6;

  const isDrill = mode === "drill" && !legacySession;
  const isLegacy = !!legacySession;

  const course = isLegacy
    ? legacySession.items[0]?.course || initialCourse
    : initialCourse;
  const setCourse = (course: string) => onCourseChange?.(course);

  const session = isLegacy
    ? legacySession
    : isDrill
      ? drillSession
      : masterySession;
  const setSession = isLegacy
    ? setLegacySession
    : isDrill
      ? setDrillSession
      : setMasterySession;

  const answer = isLegacy
    ? legacyAnswer
    : isDrill
      ? drillAnswer
      : masteryAnswer;
  const setAnswer = isLegacy
    ? setLegacyAnswer
    : isDrill
      ? setDrillAnswer
      : setMasteryAnswer;

  const saved = isLegacy ? legacySaved : isDrill ? drillSaved : masterySaved;
  const setSaved = isLegacy
    ? setLegacySaved
    : isDrill
      ? setDrillSaved
      : setMasterySaved;

  const maySave =
    !preview && (data.storageMode !== "cloud" || data.userRole === "admin");
  const masteryWriter = useDraftSave(
    masterySession,
    masteryAnswer,
    maySave && !busy && !grading && !archiveBusy && !loadingSessionId,
    (s) => {
      setMasterySession(s);
      setMasterySaved(`已保存 ${formatTime(s.updatedAt)}`);
    },
  );
  const drillWriter = useDraftSave(
    drillSession,
    drillAnswer,
    maySave && !busy && !grading && !archiveBusy && !loadingSessionId,
    (s) => {
      setDrillSession(s);
      setDrillSaved(`已保存 ${formatTime(s.updatedAt)}`);
    },
  );
  const legacyWriter = useDraftSave(
    legacySession,
    legacyAnswer,
    maySave && !busy && !grading && !archiveBusy && !loadingSessionId,
    (s) => {
      setLegacySession(s);
      setLegacySaved(`已保存 ${formatTime(s.updatedAt)}`);
    },
  );
  const writer = isLegacy
    ? legacyWriter
    : isDrill
      ? drillWriter
      : masteryWriter;
  function cancelRead() {
    resumeSequence.current++;
    activeRead.current?.abort();
    activeRead.current = null;
  }
  function clearArchived(id: string) {
    if (
      pendingReadApproval.current?.candidateId === id ||
      pendingReadApproval.current?.replacingIds.includes(id)
    )
      pendingReadApproval.current = null;
    blockedIds.current.add(id);
    lifecycle.current.invalidate(id);
    if (activeIds.current.loading === id) cancelRead();
    setReadFailure((old) => (old?.candidate.id === id ? null : old));
    masteryWriter.invalidate(id);
    drillWriter.invalidate(id);
    legacyWriter.invalidate(id);
    for (const [controller, sessionId] of controllers.current)
      if (sessionId === id) controller.abort();
    if (masterySession?.id === id) {
      setMasteryAnswer("");
      setMasterySaved("");
    }
    if (drillSession?.id === id) {
      setDrillAnswer("");
      setDrillSaved("");
    }
    if (legacySession?.id === id) {
      setLegacyAnswer("");
      setLegacySaved("");
    }
    setMasterySession((old) => (old?.id === id ? null : old));
    setDrillSession((old) => (old?.id === id ? null : old));
    setLegacySession((old) => (old?.id === id ? null : old));
    if (activeIds.current.busy === id) {
      activeIds.current.busy = "";
      setBusy(false);
    }
    if (activeIds.current.grading === id) {
      activeIds.current.grading = "";
      setGrading(false);
    }
    if (activeIds.current.importing === id) {
      activeIds.current.importing = "";
      setImporting(false);
    }
    if (activeIds.current.loading === id) {
      activeIds.current.loading = "";
      setLoadingSessionId("");
    }
    if (session?.id === id) {
      setError("");
      const remaining = protectionContentsRef.current.filter(
        (slot) => slot.id !== id,
      );
      onProtectionChange?.(remaining.length > 0, remaining);
    }
    if (archiveTarget?.id === id) {
      setArchiveTarget(null);
      setArchiveError("");
      archiveIntent.current = null;
    }
  }
  useEffect(() => {
    if (preview) return;
    const next = new Set(archivedSessionIds);
    for (const id of next)
      if (!previousArchives.current.has(id)) clearArchived(id);
    for (const id of previousArchives.current)
      if (!next.has(id)) {
        blockedIds.current.delete(id);
        lifecycle.current.allow(id);
        masteryWriter.allow(id);
        drillWriter.allow(id);
        legacyWriter.allow(id);
      }
    previousArchives.current = next;
  }, [archivedSessionIds, preview]);
  useEffect(
    () => () => {
      cancelRead();
      for (const controller of controllers.current.keys()) controller.abort();
    },
    [],
  );
  async function sessionRequest<T>(
    ticket: ReturnType<PracticeLifecycle["capture"]>,
    path: string,
    init: RequestInit = {},
  ) {
    if (!lifecycle.current.current(ticket))
      throw new DOMException("练习已归档", "AbortError");
    const controller = new AbortController();
    controllers.current.set(controller, ticket.id);
    try {
      const r = await fetch(path, { ...init, signal: controller.signal });
      const value = (await r.json()) as T;
      if (!lifecycle.current.current(ticket))
        throw new DOMException("练习已归档", "AbortError");
      return { response: r, value };
    } finally {
      controllers.current.delete(controller);
    }
  }
  function sessionDelay(
    ticket: ReturnType<PracticeLifecycle["capture"]>,
    ms: number,
  ) {
    return new Promise<void>((resolve, reject) => {
      const controller = new AbortController();
      controllers.current.set(controller, ticket.id);
      const timer = setTimeout(() => {
        controllers.current.delete(controller);
        if (lifecycle.current.current(ticket)) resolve();
        else reject(new DOMException("练习已归档", "AbortError"));
      }, ms);
      controller.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          controllers.current.delete(controller);
          reject(new DOMException("练习已归档", "AbortError"));
        },
        { once: true },
      );
    });
  }
  // Summary polls advance report metadata only after an on-demand detail read.
  // Draft answers remain owned by their editor, including during its debounce.
  useEffect(() => {
    if (preview) return;
    let active = true;
    for (const local of [masterySession, drillSession, legacySession]) {
      if (!local?.id || !local.updatedAt || blockedIds.current.has(local.id))
        continue;
      const server = data.sessions.find((s) => s.id === local.id);
      if (
        (server && (local.status !== "awaiting-review" || !server.review)) ||
        (!server && !cloud)
      )
        continue;
      const meta = (review: Review | null | undefined) =>
        JSON.stringify(
          review && {
            status: review.status,
            startedAt: review.startedAt,
            gradedAt: review.gradedAt,
            importedAt: review.importedAt,
          },
        );
      const setter = !local.mode
        ? setLegacySession
        : local.mode === "drill"
          ? setDrillSession
          : setMasterySession;
      if (server && !server.summaryOnly) {
        queueMicrotask(() => {
          if (active) setter((old) => convergeSessionReview(old, server));
        });
        continue;
      }
      if (server && meta(local.review) === meta(server.review)) continue;
      const ticket = lifecycle.current.capture(local.id);
      void sessionRequest<{ session?: Session }>(
        ticket,
        "/api/local/history/session?id=" + encodeURIComponent(local.id),
      )
        .then(({ response, value }) => {
          if (!active) return;
          if (!response.ok || !value.session) {
            setError(
              "完整批改状态暂时无法读取，已保留当前回答与报告。请重新读取。",
            );
            return;
          }
          if (value.session.archivedAt) {
            clearArchived(local.id!);
            onArchived?.(local.id!, true);
            return;
          }
          setter((old) => convergeSessionReview(old, value.session));
        })
        .catch(() => {
          if (active && lifecycle.current.current(ticket))
            setError(
              "完整批改状态暂时无法读取，已保留当前回答与报告。请重新读取。",
            );
        });
    }
    return () => {
      active = false;
    };
  }, [data.sessions, preview, cloud]);
  async function archiveCurrent() {
    if (!archiveTarget?.id || !archiveIntent.current || archiveBusy || !maySave)
      return;
    const id = archiveTarget.id;
    setArchiveBusy(true);
    setArchiveError("");
    try {
      await archivePracticeWithReadback(archiveIntent.current);
      clearArchived(id);
      onArchived?.(id, true);
      onChanged();
      onHistory?.();
    } catch (e) {
      setArchiveError(
        e instanceof Error && e.name !== "AbortError"
          ? e.message
          : "连接中断，删除状态尚未确认。请重试确认。",
      );
    } finally {
      setArchiveBusy(false);
    }
  }

  const autoSaving =
    masteryWriter.saving || drillWriter.saving || legacyWriter.saving;
  const unsaved =
    masteryWriter.dirty || drillWriter.dirty || legacyWriter.dirty;
  const previewContent =
    preview &&
    ([masteryAnswer, drillAnswer, legacyAnswer].some(Boolean) ||
      previewSessions.some((s) => s.items.some((i) => i.answer)));
  const protectedSlots = [
    { s: masterySession, answer: masteryAnswer, w: masteryWriter },
    { s: drillSession, answer: drillAnswer, w: drillWriter },
    { s: legacySession, answer: legacyAnswer, w: legacyWriter },
  ];
  const protectedContents = new Map<string, { id: string; content: string }>();
  function contentOf(s: Session, answer?: string) {
    return JSON.stringify(
      s.items.map((item, index) => ({
        id: item.id,
        subIndex: item.subIndex,
        answer:
          answer !== undefined && index === s.index
            ? answer
            : (item.drillAttempts?.at(-1)?.answer ?? item.answer),
      })),
    );
  }
  // Track clean intermediate values too: X -> Y -> X is a new edit, while
  // saving, polling and focus changes keep the same revision.
  for (const { s, answer } of protectedSlots)
    if (s?.id) {
      const content = contentOf(s, answer);
      const old = inputRevisions.current.get(s.id);
      inputRevisions.current.set(s.id, {
        content,
        revision: old ? old.revision + Number(old.content !== content) : 1,
      });
    }
  function promptContent(s: Session, answer?: string) {
    return JSON.stringify({
      revision: inputRevisions.current.get(s.id || "")?.revision || 1,
      content: contentOf(s, answer),
    });
  }
  if (preview)
    for (const s of previewSessions) {
      if (s.id && s.items.some((item) => item.answer))
        protectedContents.set(s.id, { id: s.id, content: promptContent(s) });
    }
  for (const { s, answer, w } of protectedSlots) {
    if (
      s?.id &&
      (w.dirty ||
        w.saving ||
        writingSlot({ session: s, writer: w }) ||
        (preview && (answer || s.items.some((item) => item.answer))))
    )
      protectedContents.set(s.id, {
        id: s.id,
        content: promptContent(s, answer),
      });
  }
  const protectionContent = JSON.stringify([...protectedContents.values()]);
  protectionContentsRef.current = [...protectedContents.values()];
  useLayoutEffect(() => {
    onProtectionChange?.(
      unsaved ||
        autoSaving ||
        busy ||
        importing ||
        archiveBusy ||
        !!previewContent,
      JSON.parse(protectionContent),
    );
    return () => onProtectionChange?.(false);
  }, [
    unsaved,
    autoSaving,
    busy,
    importing,
    archiveBusy,
    previewContent,
    protectionContent,
    onProtectionChange,
  ]);
  function confirmPracticeLeave(
    message: string,
    destructive: boolean,
    ids?: string[],
  ) {
    const allowed = onConfirmLeave
      ? onConfirmLeave(message, destructive, ids)
      : window.confirm(message);
    if (!allowed)
      setError(
        "已保留当前回答。同一份内容不再重复弹窗；请先保存或导出，再关闭或替换练习。",
      );
    return allowed;
  }
  // 掌握检测候选：到期且使用中的原题
  const masteryCandidates = data.questions
    .filter(
      (q) => q.active && q.due && (course === "all" || q.course === course),
    )
    .sort(
      (a, b) =>
        a.next.localeCompare(b.next) ||
        ["未掌握", "模糊", "未作答", "掌握"].indexOf(a.mastery) -
          ["未掌握", "模糊", "未作答", "掌握"].indexOf(b.mastery) ||
        a.course.localeCompare(b.course) ||
        a.id.localeCompare(b.id),
    );
  const validMasteryCandidates = masteryCandidates.filter(
    (q) => q.hasReliableOriginal === true && !!q.originalQuestion,
  );
  const missingMasteryStemsCount =
    masteryCandidates.length - validMasteryCandidates.length;

  // 精细追问候选：排除整题掌握、未答过、停用题，只包含有追问小问依据的题
  const drillCandidates = data.questions
    .filter(
      (q) =>
        q.active &&
        (course === "all" || q.course === course) &&
        q.drillQuestions &&
        q.drillQuestions.length > 0,
    )
    .sort(
      (a, b) =>
        a.next.localeCompare(b.next) ||
        ["未掌握", "模糊"].indexOf(a.mastery) -
          ["未掌握", "模糊"].indexOf(b.mastery) ||
        a.course.localeCompare(b.course) ||
        a.id.localeCompare(b.id),
    );
  const unresolvedDrill = data.questions.filter(
    (q) =>
      q.active &&
      ["未掌握", "模糊"].includes(q.mastery) &&
      (course === "all" || q.course === course) &&
      !q.drillQuestions?.length,
  );
  const [generating, setGenerating] = useState(false);
  async function generate() {
    if (generating || preview || loadingSessionId) return;
    setGenerating(true);
    setError("");
    try {
      for (const q of unresolvedDrill
        .filter((q) => q.drillEvidence && q.revisedQuestion)
        .slice(0, 6)) {
        let done = false;
        for (let attempt = 0; attempt < 35; attempt++) {
          const r = await fetch("/api/local/questions/split", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: q.id }),
          });
          const result = (await r.json()) as { error?: string };
          if (r.status === 202) {
            await new Promise((resolve) => setTimeout(resolve, 5000));
            continue;
          }
          if (!r.ok) throw new Error(result.error || "生成失败，请重试");
          done = true;
          break;
        }
        if (!done) throw new Error("小问仍在生成，请稍后重试");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成失败，可重试");
    } finally {
      onChanged();
      setGenerating(false);
    }
  }
  const drillSubTotal = drillCandidates.reduce(
    (sum, q) => sum + (q.drillQuestions?.length || 0),
    0,
  );

  function begin() {
    if (loadingSessionId) return;
    setPreviewList(null);
    setReadFailure(null);
    if (isDrill) {
      const selected = drillCandidates.slice(0, roundSize);
      const items: Item[] = [];
      for (const q of selected) {
        q.drillQuestions!.forEach((subPrompt, idx) => {
          items.push({
            id: q.id,
            subIndex: idx + 1,
            subTotal: q.drillQuestions!.length,
            question: subPrompt,
            ...(idx === 0
              ? { originalQuestion: q.originalQuestion || q.question }
              : {}),
            course: q.course,
            week: q.week,
            answer: "",
            state: "pending",
          });
        });
      }
      if (!items.length) return;
      setDrillSession({
        id: crypto.randomUUID(),
        mode: "drill",
        drillFlow: "guided-v1",
        label: course === "all" ? "跨课程精细追问" : course + " 精细追问",
        items,
        index: 0,
      });
      setDrillAnswer("");
      setDrillSaved("");
      setError("");
    } else {
      const items = validMasteryCandidates.slice(0, roundSize).map((q) => ({
        id: q.id,
        question: q.originalQuestion || q.question,
        course: q.course,
        week: q.week,
        answer: "",
        state: "pending" as const,
      }));
      if (!items.length) return;
      setMasterySession({
        id: crypto.randomUUID(),
        mode: "mastery",
        label: course === "all" ? "跨课程掌握检测" : course + " 掌握检测",
        items,
        index: 0,
      });
      setMasteryAnswer("");
      setMasterySaved("");
      setError("");
    }
  }

  // A selected history record is loaded once; ordinary navigation keeps unsaved inputs.
  useEffect(() => {
    if (initialSession) void resume(initialSession);
  }, [initialSession]);
  function writingSlot(slot: {
    session: Session | null;
    writer: { saving: boolean };
  }) {
    const id = slot.session?.id;
    return (
      slot.writer.saving ||
      (!!id &&
        (activeIds.current.busy === id ||
          activeIds.current.grading === id ||
          activeIds.current.importing === id ||
          (archiveBusy && archiveTarget?.id === id)))
    );
  }
  function closeLegacy() {
    if (
      writingSlot({ session: legacySession, writer: legacyWriter }) ||
      loadingSessionId
    ) {
      setError("旧版练习正在保存或处理，请完成后再返回当前模式。");
      return;
    }
    if (
      legacyWriter.dirty &&
      !confirmPracticeLeave(
        "旧版练习有未保存的回答。返回当前模式会丢弃这些改动，是否继续？",
        true,
        legacySession?.id ? [legacySession.id] : undefined,
      )
    )
      return;
    setLegacySession(null);
    setLegacyAnswer("");
    pendingReadApproval.current = null;
    setLegacySaved("");
    setReadFailure(null);
    setError("");
  }
  async function resume(candidate: Session) {
    if (
      !candidate.id ||
      candidate.archivedAt ||
      archivedSessionIds.includes(candidate.id)
    ) {
      setError("本轮已移入回收站，请先在练习记录中恢复。");
      return;
    }
    if (activeIds.current.loading === candidate.id) return;
    const target =
      candidate.mode === "drill"
        ? { session: drillSession, writer: drillWriter }
        : candidate.mode === "mastery"
          ? { session: masterySession, writer: masteryWriter }
          : { session: legacySession, writer: legacyWriter };
    const sameSession = target.session?.id === candidate.id;
    const replacing = sameSession ? [] : [target];
    if (candidate.mode && legacySession)
      replacing.push({ session: legacySession, writer: legacyWriter });
    if (replacing.some(writingSlot)) {
      setError("要切换的练习正在保存或处理，请完成后再切换。");
      return;
    }
    const replacingIds = replacing.flatMap((slot) =>
      slot.session?.id ? [slot.session.id] : [],
    );
    const replacementContent = JSON.stringify(
      protectionContentsRef.current
        .filter((slot) => replacingIds.includes(slot.id))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    const needsDiscard = replacing.some((slot) => slot.writer.dirty);
    const approvedRetry =
      pendingReadApproval.current?.candidateId === candidate.id &&
      pendingReadApproval.current.content === replacementContent;
    if (
      needsDiscard &&
      !approvedRetry &&
      !confirmPracticeLeave(
        "当前要关闭或替换的练习有未保存的回答。继续切换会丢弃这些改动，是否继续？",
        true,
        replacingIds,
      )
    )
      return;
    // Continue only this already approved, unfinished read. A warning alone,
    // another candidate, or any answer edit cannot authorize replacement.
    pendingReadApproval.current = needsDiscard
      ? { candidateId: candidate.id, content: replacementContent, replacingIds }
      : null;
    const approval = pendingReadApproval.current;
    cancelRead();
    setPreviewList(null);
    setReadFailure(null);
    if (sameSession) {
      pendingReadApproval.current = null;
      activeIds.current.loading = "";
      setLoadingSessionId("");
      if (candidate.mode) {
        setLegacySession(null);
        setLegacyAnswer("");
        setLegacySaved("");
        onModeChange?.(candidate.mode);
      }
      setError("");
      return;
    }
    const sequence = resumeSequence.current;
    let s = candidate;
    if (cloud && !preview) {
      activeIds.current.loading = candidate.id;
      setLoadingSessionId(candidate.id);
      setError("");
      try {
        const controller = new AbortController();
        activeRead.current = controller;
        controllers.current.set(controller, candidate.id);
        let r: Response, d: { session?: Session; error?: string };
        try {
          const result = await readPracticeSession(candidate.id, {
            controller,
          });
          r = result.response;
          d = result.value;
        } finally {
          controllers.current.delete(controller);
          if (activeRead.current === controller) activeRead.current = null;
        }
        if (sequence !== resumeSequence.current) return;
        if (!r.ok || !d.session)
          throw new Error(d.error || "完整练习暂时无法读取，请重试");
        if (d.session.archivedAt) {
          clearArchived(candidate.id);
          onArchived?.(candidate.id, true);
          setError("本轮已移入回收站，请先在练习记录中恢复。");
          return;
        }
        s = d.session;
        blockedIds.current.delete(candidate.id);
        lifecycle.current.allow(candidate.id);
        masteryWriter.allow(candidate.id);
        drillWriter.allow(candidate.id);
        legacyWriter.allow(candidate.id);
      } catch (e) {
        if (sequence === resumeSequence.current)
          setReadFailure({
            candidate,
            message:
              e instanceof Error && e.name === "PracticeReadTimeoutError"
                ? e.message
                : `${e instanceof Error ? e.message : "完整练习暂时无法读取"}。已保留当前回答，可重新读取练习。`,
          });
        return;
      } finally {
        if (sequence === resumeSequence.current) {
          activeIds.current.loading = "";
          setLoadingSessionId("");
        }
      }
    }
    if (sequence !== resumeSequence.current) return;
    const currentReplacement = JSON.stringify(
      protectionContentsRef.current
        .filter((slot) => replacingIds.includes(slot.id))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    if (
      needsDiscard &&
      (pendingReadApproval.current !== approval ||
        currentReplacement !== replacementContent)
    ) {
      setReadFailure({
        candidate,
        message:
          "读取期间回答或练习状态已改变，已保留当前内容。请重新选择练习。",
      });
      return;
    }
    pendingReadApproval.current = null;
    if (!s.mode) {
      setLegacySession(s);
      setLegacyAnswer(s.items[s.index]?.answer || "");
      setLegacySaved(s.updatedAt ? `上次保存 ${formatTime(s.updatedAt)}` : "");
    } else if (s.mode === "drill") {
      setLegacySession(null);
      setLegacyAnswer("");
      setLegacySaved("");
      onModeChange?.("drill");
      setDrillSession(
        s.status === "draft" ? { ...s, drillFlow: "guided-v1" } : s,
      );
      setDrillAnswer(s.items[s.index]?.answer || "");
      setDrillSaved(s.updatedAt ? `上次保存 ${formatTime(s.updatedAt)}` : "");
    } else {
      setLegacySession(null);
      setLegacyAnswer("");
      setLegacySaved("");
      onModeChange?.("mastery");
      setMasterySession(s);
      setMasteryAnswer(s.items[s.index]?.answer || "");
      setMasterySaved(s.updatedAt ? `上次保存 ${formatTime(s.updatedAt)}` : "");
    }
    setError("");
  }

  async function grade(s: Session) {
    if (!s.id || grading || loadingSessionId) return;
    const ticket = lifecycle.current.capture(s.id);
    if (!lifecycle.current.current(ticket)) return;
    activeIds.current.grading = s.id;
    setGrading(true);
    setError("");
    try {
      if (preview) {
        const { response: r, value: review } = await sessionRequest<
          Review & { error?: string }
        >(ticket, "/api/local/preview/grade", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: s.mode,
            label: s.label,
            items: s.items,
            index: s.index,
          }),
        });
        if (!r.ok) throw new Error(review.error || "批改失败，可以重新批改");
        const next = { ...s, review };
        setSession(next);
        setPreviewSessions((list) =>
          list.map((x) => (x.id === next.id ? next : x)),
        );
        return;
      }
      for (let tries = 0; tries < 40; tries++) {
        const { response: r, value: review } = await sessionRequest<
          Review & { error?: string }
        >(ticket, "/api/local/sessions/grade", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: s.id }),
        });
        if (r.status === 202) {
          setSession({ ...s, review });
          await sessionDelay(ticket, 5000);
          continue;
        }
        if (!r.ok) throw new Error(review.error || "批改失败，可以重新批改");
        setSession({ ...s, review });
        onChanged();
        return;
      }
      throw new Error("批改时间过长，请稍后在练习列表查看");
    } catch (e) {
      if (lifecycle.current.current(ticket))
        setError(e instanceof Error ? e.message : "批改失败，可以重新批改");
    } finally {
      if (
        lifecycle.current.current(ticket) &&
        activeIds.current.grading === s.id
      ) {
        activeIds.current.grading = "";
        setGrading(false);
      }
    }
  }
  async function importNow(s: Session) {
    if (!s.id || importing || preview || loadingSessionId) return;
    const ticket = lifecycle.current.capture(s.id);
    if (!lifecycle.current.current(ticket)) return;
    activeIds.current.importing = s.id;
    setImporting(true);
    setError("");
    try {
      const result = await startSync("/api/local/sessions/import", {
        id: s.id,
      });
      if (lifecycle.current.current(ticket)) {
        onSyncStarted?.(result);
        onChanged();
      }
    } catch (e) {
      if (lifecycle.current.current(ticket))
        setError(
          e instanceof Error ? e.message : "唤起学习助手失败，可以稍后再试",
        );
    } finally {
      if (
        lifecycle.current.current(ticket) &&
        activeIds.current.importing === s.id
      ) {
        activeIds.current.importing = "";
        setImporting(false);
      }
    }
  }

  async function checkAnswer(value: string) {
    if (!session?.id || busy || loadingSessionId) return;
    const ticket = lifecycle.current.capture(session.id);
    if (!lifecycle.current.current(ticket)) return;
    if (!value.trim()) {
      setError("请写下回答，或选择“不会”。");
      return;
    }
    if (!cloud) {
      setError("请在云端工作台使用逐项批改。");
      return;
    }
    activeIds.current.busy = session.id;
    setBusy(true);
    setError("");
    try {
      let draft: Session = { ...session, drillFlow: "guided-v1" as const };
      if (!preview) {
        const items = draft.items.map((i, n) =>
          n === draft.index ? { ...i, answer: value } : i,
        );
        draft = await writer.write(sessionInput({ ...draft, items }));
        if (!lifecycle.current.current(ticket)) return;
        setDrillSession(draft);
      }
      const input = preview
        ? sessionInput({
            ...draft,
            items: draft.items.map((i, n) =>
              n === draft.index
                ? { ...i, answer: value, state: "answered" }
                : i,
            ),
          })
        : { id: draft.id, updatedAt: draft.updatedAt, answer: value };
      const { response: r, value: result } = await sessionRequest<
        Session & DrillAttempt & { error?: string }
      >(
        ticket,
        preview
          ? "/api/local/preview/drill-answer"
          : "/api/local/sessions/drill-answer",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!r.ok) throw new Error(result.error || "批改失败，可以重试");
      let next: Session = result;
      if (preview) {
        const time = new Date().toISOString();
        next = {
          ...draft,
          id: draft.id || crypto.randomUUID(),
          status: "draft",
          createdAt: draft.createdAt || time,
          updatedAt: time,
          items: draft.items.map((i, n) =>
            n === draft.index
              ? {
                  ...i,
                  answer: value,
                  state: "answered",
                  drillAttempts: [...(i.drillAttempts || []), result],
                }
              : i,
          ),
        };
        setPreviewSessions((list) => [
          next,
          ...list.filter((s) => s.id !== next.id),
        ]);
      }
      setDrillSession(next);
      setDrillAnswer(value);
      setDrillSaved(
        preview
          ? "检查结果仅保留在当前页面"
          : `回答与反馈已保存 ${formatTime(next.updatedAt)}`,
      );
    } catch (e) {
      if (lifecycle.current.current(ticket))
        setError(
          e instanceof Error ? e.message : "批改失败，回答仍保留，可以重试",
        );
    } finally {
      if (lifecycle.current.current(ticket)) {
        activeIds.current.busy = "";
        setBusy(false);
      }
    }
  }

  async function save(
    action: "draft" | "answer" | "skip" | "unknown" | "finish" | "next",
  ) {
    if (!session?.id || busy || loadingSessionId) return;
    const ticket = lifecycle.current.capture(session.id);
    if (!lifecycle.current.current(ticket)) return;
    const items = session.items.map((i) => ({ ...i }));
    const current = items[session.index];
    const guided =
      session.mode === "drill" && session.drillFlow === "guided-v1";
    if (guided && (action === "answer" || action === "unknown")) {
      await checkAnswer(action === "unknown" ? "不会" : answer);
      return;
    }
    if (guided && action === "skip") {
      setError("当前要点答对后才能进入下一问。");
      return;
    }
    if (action === "next" && !drillPassed({ ...current, answer })) {
      setError("请先答对当前要点。");
      return;
    }
    if (current) {
      if (action === "answer" && !answer.trim()) {
        setError("请写下回答，或选择“不会”或“跳过”。");
        return;
      }
      current.answer =
        action === "unknown" ? "不会" : action === "skip" ? "" : answer;
      current.state =
        action === "skip"
          ? "skipped"
          : action === "answer" ||
              action === "unknown" ||
              (action === "finish" && !!answer.trim())
            ? "answered"
            : current.state;
    }
    const advance = ["answer", "skip", "unknown", "next"].includes(action);
    const index = advance ? session.index + 1 : session.index;
    const finish = action === "finish" || index >= items.length;
    if (preview) {
      const time = new Date().toISOString(),
        s: Session = {
          ...session,
          id: session.id || crypto.randomUUID(),
          items,
          index: Math.min(index, items.length),
          status: finish ? "awaiting-review" : "draft",
          createdAt: session.createdAt || time,
          updatedAt: time,
          review:
            finish && guided
              ? {
                  status: "graded",
                  startedAt: time,
                  gradedAt: time,
                  importedAt: null,
                  model: null,
                  error: null,
                  items: guidedReviewItems(
                    { ...session, items },
                    data.questions,
                  ) as ReviewItem[],
                }
              : null,
        };
      setSession(s);
      setPreviewSessions((list) => [s, ...list.filter((x) => x.id !== s.id)]);
      setSaved(`仅保留在当前页面 ${formatTime(time)}`);
      setError("");
      if (advance) setAnswer(items[index]?.answer || "");
      return;
    }
    activeIds.current.busy = session.id;
    setBusy(true);
    setError("");
    try {
      const s = await writer.write({
        ...sessionInput({ ...session, items }),
        index,
        finish,
        advanceDrill: action === "next",
      });
      if (!lifecycle.current.current(ticket)) return;
      setSession(s);
      setSaved(`已保存 ${formatTime(s.updatedAt)}`);
      if (advance) setAnswer(items[index]?.answer || "");
      onChanged();
      if (finish && cloud) void grade(s);
    } catch (e) {
      if (lifecycle.current.current(ticket)) {
        setSaved("保存失败，回答仍保留在本页");
        setError(
          e instanceof Error ? e.message : "保存失败，回答仍保留在输入框",
        );
      }
    } finally {
      if (lifecycle.current.current(ticket)) {
        activeIds.current.busy = "";
        setBusy(false);
      }
    }
  }

  const current = session?.items[session.index];
  const finished = session?.status === "awaiting-review";

  return (
    <div className="practice-layout">
      <section className="practice-main">
        {loadingSessionId && (
          <p role="status">
            <RefreshCw className="spin" size={16} />
            正在读取完整练习…
          </p>
        )}
        {readFailure && (
          <div>
            <p role="alert" className="danger">
              {readFailure.message}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={!!loadingSessionId}
              onClick={() => void resume(readFailure.candidate)}
            >
              重新读取练习
            </Button>
          </div>
        )}
        {error && !session && !isDrill && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
        {isLegacy && (
          <div className="legacy-session-banner">
            <span>当前正在查看或作答旧版练习记录</span>
            <Button
              size="sm"
              variant="outline"
              onClick={closeLegacy}
              disabled={!!loadingSessionId}
            >
              <ArrowLeft size={14} />
              返回当前模式
            </Button>
          </div>
        )}
        {!session || (preview && previewList === session.id) ? (
          isDrill ? (
            <>
              <div className="practice-intro">
                <div className="practice-icon">
                  <Target size={29} />
                </div>
                <h2>精细追问 · 查漏补缺</h2>
                <p>
                  只追问上次漏答或答错的要点，一次一个小问。每次提交后显示判定与对应要点，答对后才能进入下一问。
                </p>
              </div>
              <div className="practice-setup">
                <label>选择课程</label>
                <Select value={course} onValueChange={setCourse}>
                  <SelectTrigger aria-label="追问课程">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {data.courses.length > 0 && (
                      <SelectItem value="all">所有课程</SelectItem>
                    )}
                    {data.courses
                      .filter((c) => c.questions)
                      .map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.id} · {c.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <div className="practice-details">
                  <span>待追问 {drillCandidates.length} 道原题</span>
                  <span>共 {drillSubTotal} 个小问</span>
                  <span>
                    本轮 {Math.min(roundSize, drillCandidates.length)} 道原题 ·{" "}
                    {drillCandidates
                      .slice(0, roundSize)
                      .reduce(
                        (n, q) => n + (q.drillQuestions?.length || 0),
                        0,
                      )}{" "}
                    小问
                  </span>
                  <span>一次一个小问</span>
                </div>
                <Button
                  disabled={!drillCandidates.length || !!loadingSessionId}
                  onClick={begin}
                  className="begin-button"
                >
                  开始精细追问
                </Button>
                {unresolvedDrill.length > 0 && (
                  <div className="drill-unresolved">
                    <p className="muted">
                      另有 {unresolvedDrill.length} 道题尚无可用小问：
                      {cloud
                        ? "需要生成或缺少最近判定依据。"
                        : "本机只能使用有明确编号且对应最近判定的小问；需要语义拆分的题请在云端生成。"}
                    </p>
                    {preview && (
                      <p className="muted">
                        预览模式不生成新的小问，可以体验已生成小问的题目。
                      </p>
                    )}
                    {cloud &&
                      !preview &&
                      unresolvedDrill.some(
                        (q) => q.drillEvidence && q.revisedQuestion,
                      ) && (
                        <Button
                          variant="outline"
                          onClick={() => void generate()}
                          disabled={generating || !!loadingSessionId}
                        >
                          {generating
                            ? "正在生成小问…"
                            : error
                              ? "重试生成小问"
                              : "生成精细小问"}
                        </Button>
                      )}
                  </div>
                )}
                {!drillCandidates.length && !unresolvedDrill.length && (
                  <p
                    className="empty-line"
                    style={{ textAlign: "center", paddingTop: "16px" }}
                  >
                    当前没有待追问的要点。你可以进入掌握检测，检验完整题目。
                  </p>
                )}
                {error && (
                  <p role="alert" className="danger">
                    {error}
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="practice-intro">
                <div className="practice-icon">
                  <Brain size={29} />
                </div>
                <h2>掌握检测 · 整体检验</h2>
                <p>
                  使用完整原题检验整体掌握情况。一次只显示一道题，结束后统一批改。
                </p>
              </div>
              <div className="practice-setup">
                <label>选择课程</label>
                <Select value={course} onValueChange={setCourse}>
                  <SelectTrigger aria-label="练习课程">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {data.courses.length > 0 && (
                      <SelectItem value="all">所有课程</SelectItem>
                    )}
                    {data.courses
                      .filter((c) => c.questions)
                      .map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.id} · {c.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <div className="practice-details">
                  <span>到期 {validMasteryCandidates.length} 题</span>
                  <span>
                    本轮 {Math.min(roundSize, validMasteryCandidates.length)} 题
                  </span>
                  <span>约 15 分钟</span>
                </div>
                {missingMasteryStemsCount > 0 && (
                  <p
                    className="muted"
                    style={{
                      fontSize: "12px",
                      marginBottom: "12px",
                      textAlign: "center",
                    }}
                  >
                    （有 {missingMasteryStemsCount} 题因缺少可靠完整原题已排除）
                  </p>
                )}
                <Button
                  disabled={
                    !validMasteryCandidates.length || !!loadingSessionId
                  }
                  onClick={begin}
                  className="begin-button"
                >
                  开始掌握检测
                </Button>
                {!validMasteryCandidates.length && (
                  <p
                    className="empty-line"
                    style={{ textAlign: "center", paddingTop: "16px" }}
                  >
                    当前没有到期的检测题目。已掌握的题会在到达下次复习日期时自动出现。
                  </p>
                )}
              </div>
            </>
          )
        ) : finished ? (
          <ReviewPanel
            session={session}
            cloud={cloud}
            preview={preview}
            archiving={archiveBusy}
            loading={!!loadingSessionId}
            onArchive={
              cloud && maySave
                ? () => {
                    archiveIntent.current = practiceArchiveIntent(
                      session.id!,
                      crypto.randomUUID(),
                    );
                    setArchiveError("");
                    setArchiveTarget(session);
                  }
                : undefined
            }
            grading={grading}
            error={error}
            onGrade={() => void grade(session)}
            onBack={() => {
              if (!preview && onBackToList) {
                onBackToList();
                return;
              }
              if (preview) {
                if (
                  previewContent &&
                  !confirmPracticeLeave(
                    "当前有未保存的内容或正在处理的操作。继续离开吗？",
                    false,
                  )
                )
                  return;
                setPreviewList(session.id || null);
              }
              setReadFailure(null);
              setError("");
            }}
            sync={cloudSync}
            now={syncNow}
            importing={importing}
            onImport={() => void importNow(session)}
          />
        ) : current ? (
          <>
            <div className="question-progress">
              <span>{session.label}</span>
              <span>
                第 {session.index + 1} / {session.items.length}{" "}
                {session.mode === "drill" ? "问" : "题"}
              </span>
            </div>
            <Progress
              value={(session.index / session.items.length) * 100}
              aria-label="本轮答题进度"
            />
            <div className="question-body">
              <div className="eyebrow">
                {current.subIndex && current.subTotal
                  ? `${current.id} · 小问 ${current.subIndex}/${current.subTotal}`
                  : current.id}
              </div>
              <h2>{current.question}</h2>
              <label
                htmlFor={`recall-answer-${initialCourse}`}
                className="sr-only"
              >
                我的回答
              </label>
              <Textarea
                id={`recall-answer-${initialCourse}`}
                value={answer}
                disabled={busy || grading || !!loadingSessionId}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setSaved("尚有未保存内容");
                }}
                placeholder={
                  session.mode === "drill"
                    ? "针对本小问回答…"
                    : "用自己的话回答…"
                }
                className="answer-input"
                maxLength={10000}
              />
              <div className="save-status" aria-live="polite">
                {preview
                  ? "预览模式：回答仅在当前页面保留，刷新或退出即清空。"
                  : writer.saving
                    ? "正在保存草稿…"
                    : writer.failure
                      ? `保存失败：${writer.failure}`
                      : writer.dirty
                        ? "尚有未保存内容，稍后自动保存…"
                        : saved || "输入后自动保存草稿。"}
                {!preview && writer.failure && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      writer.retry();
                      void save("draft");
                    }}
                    disabled={busy || autoSaving || !!loadingSessionId}
                  >
                    重试保存
                  </Button>
                )}
              </div>
              {session.drillFlow === "guided-v1" &&
                !!current.drillAttempts?.length && (
                  <DrillFeedback
                    attempt={current.drillAttempts.at(-1)!}
                    changed={current.drillAttempts.at(-1)!.answer !== answer}
                  />
                )}
              {error && (
                <p className="danger" role="alert">
                  {error}
                </p>
              )}
              <div className="question-actions">
                {session.drillFlow === "guided-v1" ? (
                  <>
                    {drillPassed({ ...current, answer }) ? (
                      <Button
                        onClick={() => save("next")}
                        disabled={
                          busy || autoSaving || grading || !!loadingSessionId
                        }
                      >
                        {session.index + 1 === session.items.length
                          ? "完成本轮"
                          : "进入下一问"}
                      </Button>
                    ) : (
                      <Button
                        onClick={() => save("answer")}
                        disabled={
                          busy || autoSaving || grading || !!loadingSessionId
                        }
                      >
                        {busy ? (
                          <>
                            <RefreshCw className="spin" size={15} />
                            正在检查…
                          </>
                        ) : current.drillAttempts?.length ? (
                          "补答并检查"
                        ) : (
                          "提交并查看要点"
                        )}
                      </Button>
                    )}
                  </>
                ) : (
                  <Button
                    onClick={() => save("answer")}
                    disabled={
                      busy || autoSaving || grading || !!loadingSessionId
                    }
                  >
                    保存并进入下一{session.mode === "drill" ? "问" : "题"}
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => save("unknown")}
                  disabled={busy || autoSaving || !!loadingSessionId}
                >
                  不会
                </Button>
                {session.drillFlow !== "guided-v1" && (
                  <Button
                    variant="ghost"
                    onClick={() => save("skip")}
                    disabled={busy || autoSaving || !!loadingSessionId}
                  >
                    跳过
                  </Button>
                )}
              </div>
              <div className="secondary-actions">
                <Button
                  variant="ghost"
                  onClick={() => save("draft")}
                  disabled={busy || autoSaving || !!loadingSessionId}
                >
                  <Save size={15} />
                  保存草稿
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => save("finish")}
                  disabled={busy || autoSaving || !!loadingSessionId}
                >
                  结束本轮
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </section>
      <aside className="practice-aside">
        <div className="practice-history-heading">
          <h3>未完成练习</h3>
          {!preview && onHistory && (
            <button
              className="history-text-button"
              onClick={() => onHistory("", "draft")}
            >
              查看全部
            </button>
          )}
        </div>
        {visibleSessions
          .filter((s) => s.status === "draft")
          .slice(0, 3)
          .map((s) => (
            <button
              className="saved-session"
              key={s.id}
              disabled={
                busy ||
                autoSaving ||
                grading ||
                archiveBusy ||
                !!loadingSessionId
              }
              onClick={() => void resume(s)}
            >
              <div className="session-title-line">
                <span
                  className={
                    "session-mode-tag " +
                    (s.mode === "drill"
                      ? "session-mode-drill"
                      : s.mode === "mastery"
                        ? "session-mode-mastery"
                        : "session-mode-legacy")
                  }
                >
                  {s.mode === "drill"
                    ? "精细追问"
                    : s.mode === "mastery"
                      ? "掌握检测"
                      : "旧版练习"}
                </span>
                <strong>{s.label}</strong>
              </div>
              <span>
                {s.status === "awaiting-review"
                  ? preview
                    ? s.review?.status === "graded"
                      ? "已批改 · 仅本页预览"
                      : "已结束 · 仅本页预览"
                    : sessionState(s)
                  : `草稿 · 已答 ${s.answeredCount ?? s.items.filter((i) => i.state === "answered").length}/${s.itemCount ?? s.items.length}`}
              </span>
              <small>{formatTime(s.updatedAt)}</small>
            </button>
          ))}
        {!visibleSessions.some((s) => s.status === "draft") && (
          <p className="muted">暂无未完成练习。</p>
        )}
        <div className="practice-history-heading">
          <h3>最近 3 轮</h3>
        </div>
        {visibleSessions
          .filter((s) => s.status !== "draft")
          .slice(0, 3)
          .map((s) => (
            <button
              className="saved-session"
              key={s.id}
              disabled={
                busy ||
                autoSaving ||
                grading ||
                archiveBusy ||
                !!loadingSessionId
              }
              onClick={() => void resume(s)}
            >
              <div className="session-title-line">
                <span
                  className={
                    "session-mode-tag " +
                    (s.mode === "drill"
                      ? "session-mode-drill"
                      : s.mode === "mastery"
                        ? "session-mode-mastery"
                        : "session-mode-legacy")
                  }
                >
                  {s.mode === "drill"
                    ? "精细追问"
                    : s.mode === "mastery"
                      ? "掌握检测"
                      : "旧版练习"}
                </span>
                <strong>{s.label}</strong>
              </div>
              <span>
                {s.status === "awaiting-review"
                  ? preview
                    ? s.review?.status === "graded"
                      ? "已批改 · 仅本页预览"
                      : "已结束 · 仅本页预览"
                    : sessionState(s)
                  : `草稿 · 已答 ${s.answeredCount ?? s.items.filter((i) => i.state === "answered").length}/${s.itemCount ?? s.items.length}`}
              </span>
              <small>{formatTime(s.updatedAt)}</small>
            </button>
          ))}
        {!visibleSessions.some((s) => s.status !== "draft") && (
          <p className="muted">
            {preview
              ? "本页练习在刷新或退出后清空。"
              : "完成一轮练习后，可在这里查看。"}
          </p>
        )}
        {!preview && onHistory && (
          <Button
            variant="outline"
            className="history-all-button"
            onClick={() => onHistory()}
          >
            查看全部练习记录
            <ArrowLeft size={14} className="rotate-180" />
          </Button>
        )}
        <div className="practice-rule">
          <h3>{preview ? "预览模式" : "保留真实学习记录"}</h3>
          <p>
            {session?.drillFlow === "guided-v1" || isDrill
              ? "每次提交后显示当前要点，答对后再进入下一问。原答与补答都保留；补练不改变独立掌握度或复习日期。"
              : preview
                ? "可以完整体验一题一答、跳过、不会、保存草稿、结束本轮和模型批改；回答只在请求批改时发给模型，结果只显示在本页，不保存，也不改变正式记录。"
                : cloud
                  ? "结束本轮后由云端按批改规则逐题判定，掌握度和下次复习日期立即在网站生效；学习助手随后把原文和结果写入正式记录、错题和 Notion。"
                  : "练习草稿单独保存。批改确认后，学习助手再更新正式作答、错题和 Notion 摘要。"}
          </p>
        </div>
      </aside>
      <Dialog
        open={!!archiveTarget}
        onOpenChange={(open) => {
          if (!open && !archiveBusy) {
            setArchiveTarget(null);
            setArchiveError("");
            archiveIntent.current = null;
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除本轮练习记录？</DialogTitle>
            <DialogDescription>
              本轮将移入可恢复回收站。原始回答与批改证据保留；已入账的正式成绩、错题次数、掌握度、复习日期、学习资料与
              Notion 均不回滚。待入账流程仍继续。
            </DialogDescription>
          </DialogHeader>
          <p>可以在“练习记录 → 回收站”恢复本轮。</p>
          {archiveError && (
            <p role="alert" className="danger">
              {archiveError}
            </p>
          )}
          <div className="session-actions">
            <Button
              disabled={archiveBusy}
              onClick={() => void archiveCurrent()}
            >
              {archiveBusy ? (
                <>
                  <RefreshCw size={16} className="spin" />
                  正在确认删除…
                </>
              ) : archiveError ? (
                "重试确认删除"
              ) : (
                "确认移入回收站"
              )}
            </Button>
            <Button
              variant="outline"
              disabled={archiveBusy}
              onClick={() => {
                setArchiveTarget(null);
                archiveIntent.current = null;
                setArchiveError("");
              }}
            >
              取消
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function SyncView(props: { data: Data; onChanged: () => void }) {
  if (
    props.data.accountPreview === true ||
    props.data.userRole === "user" ||
    props.data.previewDisabled?.includes("sync")
  )
    return (
      <div className="account-feature-disabled" role="status">
        <h2>云端同步暂未开放</h2>
        <p>本次账号预览不会同步学习记录、Notion 或日历。</p>
      </div>
    );
  return <AvailableSyncView {...props} />;
}
function AvailableSyncView({
  data,
  onChanged,
}: {
  data: Data;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const state = data.taskSync,
    preview = data.userRole === "preview",
    metrics = state?.metrics?.cumulative;
  async function refresh() {
    if (preview) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/local/notion-refresh", { method: "POST" });
      const d = (await r.json()) as {
        error?: string;
        busy?: boolean;
        backoff?: boolean;
      };
      if (!r.ok) throw new Error(d.error || "读取失败");
      if (d.busy) setError("其他学习助手持有租约，稍后重试读取。");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="sync-layout">
      <section className="sync-panel">
        <div className="section-heading">
          <h2>Notion 任务</h2>
          <span className="status-badge">
            {data.sync.liveConfigured ? "持续连接已配置" : "快照模式"}
          </span>
        </div>
        <div className="sync-facts">
          <div>
            <span>最后成功读取</span>
            <strong>
              {formatTime(state?.readAt || data.sync.notionReadAt)}
            </strong>
          </div>
          <div>
            <span>任务记录</span>
            <strong>
              {data.sync.notionTotal} 条 ·{" "}
              {data.tasks.filter((t) => !t.completed).length} 条未完成
            </strong>
          </div>
          <div>
            <span>本地任务对齐</span>
            <strong>{data.sync.localAlignedAt || "尚未记录"}</strong>
          </div>
          <div>
            <span>待对齐差异</span>
            <strong>{data.sync.differences} 条</strong>
          </div>
          {!preview && state && (
            <>
              <div>
                <span>最后全量对账</span>
                <strong>{formatTime(state.lastReconciledAt)}</strong>
              </div>
              <div>
                <span>待处理队列</span>
                <strong>
                  {state.queueRemaining ?? state.pending} 项 · 失败{" "}
                  {state.failed} 项
                </strong>
              </div>
              <div>
                <span>最旧等待</span>
                <strong>{formatTime(state.oldestPendingAt)}</strong>
              </div>
              <div>
                <span>下次重试</span>
                <strong>
                  {formatTime(state.nextAttemptAt || state.retryAt)}
                </strong>
              </div>
              <div>
                <span>最后队列排空</span>
                <strong>{formatTime(state.lastQueueDrainedAt)}</strong>
              </div>
              {!!state.legacyPending && (
                <div>
                  <span>旧版完成勾选</span>
                  <strong>{state.legacyPending} 项待学习助手回读</strong>
                </div>
              )}
            </>
          )}
        </div>
        {!preview && state?.lastError && (
          <p role="status" className="sync-warning">
            最近失败：{state.lastError}。排队内容保留。
          </p>
        )}
        {!preview && metrics && (
          <p className="muted">
            确定性任务模块累计：API 请求 {metrics.httpRequests} 次 · 重试{" "}
            {metrics.retries} 次 · 缓存命中 {metrics.cacheHits} 次 · 模型调用{" "}
            {metrics.modelCalls} 次。此计量不含学习助手与批改模型。
          </p>
        )}
        <p>
          手机端继续在 Notion
          查看和勾选任务。读取按钮仅获取状态；修改任务后在任务中心同步并回读确认。
          {data.storageMode === "cloud"
            ? "课程资料随 Git 发布更新。"
            : "本地刷新重新读取学习目录。"}
        </p>
        <div className="session-actions">
          <a
            href="https://app.notion.com/p/3efd47655ea381209e2df7c45395aa58"
            target="_blank"
            rel="noreferrer"
            className="notion-link"
          >
            打开 Notion 今天
            <ExternalLink size={15} />
          </a>
          <Button
            variant="outline"
            disabled={preview || !data.sync.liveConfigured || busy}
            onClick={refresh}
          >
            <RefreshCw size={15} />
            读取最新 Notion 任务
          </Button>
        </div>
        {!data.sync.liveConfigured && (
          <p className="muted">
            持续 Notion
            连接尚未配置。当前快照由学习助手读取；网站排队内容尚未写入 Notion。
          </p>
        )}
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
      </section>
      <section className="sync-panel">
        <div className="section-heading">
          <h2>课后反馈摘要</h2>
          <Link2 size={18} />
        </div>
        {data.feedback.map((f) => (
          <div className="feedback-row" key={f.path}>
            <strong>{f.course}</strong>
            <span className="status-badge">
              {f.status === "synced"
                ? "最近记录：已同步"
                : f.status === "pending"
                  ? "待同步"
                  : "尚未记录"}
            </span>
            <small>{f.updatedAt?.replace(" Asia/Shanghai", "")}</small>
          </div>
        ))}
        <p className="muted">状态来自 Git 摘要，表示最近一次同步结果。</p>
      </section>
      <section className="sync-panel">
        <h2>数据分工</h2>
        <div className="ownership-grid">
          <div>
            <BookOpen />
            <h3>Git 学习目录</h3>
            <p>原始资料、正式笔记、题目掌握度和错题。</p>
          </div>
          <div>
            <Link2 />
            <h3>Notion</h3>
            <p>正式任务状态、课程关联、移动端入口和学习摘要。</p>
          </div>
          <div>
            <Brain />
            <h3>学习工作台与 D1</h3>
            <p>
              练习草稿、批改、任务缓存与待同步队列；正式学习记录由学习助手入账。
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
