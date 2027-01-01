"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpenCheck,
  FolderClock,
  ScrollText,
  ArrowLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  SegmentedControl,
  StudioPage,
  StudioMasthead,
  StudioResponsiveSheet,
} from "@/components/ui/studio";
import { ContentLoading } from "@/components/content-loading";
import {
  useMemoryRead,
  useRetainedState,
} from "../../hooks/use-retained-state";
import { resolveMaterialCourseId } from "../../lib/materials/display";
import {
  type Batch,
  type Inputs,
  type ScanProgress,
  type BatchSummary,
} from "../../lib/exams/contract";
import {
  examClient,
  ExamError,
  errorText,
  unitName,
  type Client,
  type Preview,
} from "./client";
import { Selection } from "./Selection";
import { useExamIndex } from "./use-exam-index";
import {
  examDrafts,
  selectionKey,
  type Draft,
  type EditedPlan,
} from "./drafts";
import type { Coverage, SetPageTotal } from "./PageChoice";
import { ScanRecovery, scanRange } from "./ScanRecovery";
import { Blueprint, Scope } from "./Blueprint";
import { lazyView } from "@/components/lazy-view";
import { Checkpoint } from "./Checkpoint";
import {
  availableFiles,
  checkpoint,
  currentStep,
  correctionLabel,
  practiceReady,
  problems,
} from "./quality";
import { Corrections, RetryDetails } from "./Corrections";
import "./exams.css";

const Downloads = lazyView<
  Parameters<typeof import("./Downloads").Downloads>[0]
>(() =>
  import("./Downloads").then(({ Downloads }) => ({ default: Downloads })),
);

const states = {
  queued: "待生成",
  running: "正在生成",
  confirm: "待确认范围",
  complete: "已生成",
  failed: "生成中断",
  uncertain: "正在确认结果",
  cancelled: "已停止",
};
const modes = { mock: "模拟试卷", notes: "考前讲义" };
// The page provider is keyed by authenticated account, grants and session.
// Live batches, previews and downloads
// still go through the server on every explicit open.
const catalogOptions = {
  enabled: true,
  freshMs: 60_000,
  freshOnVisit: true,
  timeoutMs: 30_000,
  discardOnError: () => true,
};
const historyOptions = { ...catalogOptions, freshMs: 15_000 };
const failure = {
  invalid: "上一轮没有生成完整内容。可从这里继续，无需重新选材。",
  exam_schema: "本次内容不完整，可补齐缺少的部分。",
  exam_format: "本次内容没有完整返回，可继续生成。",
  exam_math: "有公式无法正确显示，可重新生成这一部分。",
  exam_reference: "有引用与所选原文不符。请核对下方资料范围后继续。",
  exam_chart: "图表数据与题目或示例不一致，可重新生成这一部分。",
  exam_answer: "计算或答案未能核对一致，可重新生成这一部分。",
  exam_language: "中英文内容未能核对一致，可继续补全。",
  exam_layout: "题量、分问或分值与设置不符，可继续补全。",
  exam_scope: "内容偏离了确认的主题，可按原范围继续生成。",
  exam_originality: "有题目与已有内容重复，可换一道新题。",
  exam_leak: "题面提前给出了答案，可重新生成这一部分。",
  blocked:
    "返回内容含有无法安全使用或互相冲突的信息。请返回选材，缩小资料范围。",
  response: "生成服务返回的信息不完整。请稍后从此处继续。",
  service: "暂时无法连接生成服务，请稍后再试。",
  quota: "用量已达限制，请稍后继续。",
  source: "资料发生变化，请重新选择。",
};

function progressLabel(batch: Batch, waiting: boolean) {
  if (waiting) return "已保存进度";
  if (batch.state === "failed" && problems(batch).length)
    return "需修正 " + problems(batch).length + " 题";
  if (practiceReady(batch)) return "可练习 · 试卷已通过检查";
  if (batch.state === "failed" && batch.failure === "exam_answer")
    return "答案需修正";
  if (batch.state === "failed" && batch.failure === "exam_reference")
    return "引用需核对";
  if (batch.state === "complete")
    return batch.input.mode === "notes" ? "可阅读" : "已生成 · 请核对后练习";
  if (batch.state === "failed" && batch.done) return "部分完成";
  if (batch.state !== "running" && batch.state !== "queued")
    return states[batch.state];
  if (batch.translating) return "正在补全中文解析";
  if (batch.missing === "chapter") return "正在补全讲义正文";
  if (batch.missing === "questions") return "正在补全题目";
  if (batch.repair) return "正在修正本次内容";
  if (!batch.plan) return "正在分析资料";
  return (
    "正在生成第 " +
    (batch.done + 1) +
    (batch.input.mode === "mock" ? " 套" : " 章")
  );
}

function resumeLabel(batch: Batch) {
  if (batch.translating) return "继续补译";
  const pending = currentStep(batch)?.pending;
  if (pending) {
    const more = batch.progress + 1 < batch.total ? "并继续" : "";
    if (batch.revising && problems(batch).length) return correctionLabel(batch);
    if (!pending.length) return "补全公式表" + more;
    return (
      (problems(batch).length ? "修正" : "补全") +
      "第 " +
      pending.join("、") +
      " 题" +
      more
    );
  }
  const correction = correctionLabel(batch);
  if (correction) return correction;
  if (!batch.plan) return "重新分析范围";
  if (batch.missing === "chapter") return "补全讲义正文";
  if (batch.missing === "questions") return "补全题目";
  return batch.total > 0
    ? "从第 " + (batch.progress + 1) + " 步继续"
    : "继续生成";
}

function savedStep(batch: Batch) {
  if (!batch.plan || !batch.total || batch.progress >= batch.total) return "";
  const unit = currentStep(batch);
  if (!unit) return "";
  if (unit.topic) return "下一步为第 " + unit.book + " 章 · " + unit.topic;
  if (!unit.type) return "";
  // Older records identify a scheduled group, not the individual failures.
  const scope = unit.pending
    ? unit.pending.length
      ? "待补第 " + unit.pending.join("、") + " 题"
      : "待补公式表"
    : "第 " +
      unit.first +
      (unit.size > 1 ? "–" + (unit.first + unit.size - 1) : "") +
      " 题";
  return (
    "当前范围为第 " +
    unit.book +
    " 套 · " +
    unit.type +
    " · " +
    scope +
    (unit.saved && !batch.translating
      ? " · 本套已保留 " + unit.saved + " 题"
      : "")
  );
}

function taskName(b: BatchSummary, detail?: Batch) {
  const plan = detail?.plan;
  if (!plan)
    return (
      b.titles[0] +
      (b.titles.length > 1 ? " 等 " + b.titles.length + " 份" : "")
    );
  if (b.mode === "notes")
    return (
      plan.topics[0] +
      (plan.topics.length > 1 ? " 等 " + plan.topics.length + " 章" : "")
    );
  return (
    (plan.sections.every((s) => s.choice)
      ? "单选卷"
      : plan.sections.length > 1
        ? "混合卷"
        : (plan.sections[0]?.type ?? "模拟卷")) +
    (plan.minutes ? " · " + plan.minutes + " 分钟" : "")
  );
}

function PreviewSheet({
  client,
  id,
  course,
  initialPage,
  span,
  close,
}: {
  client: Client;
  id: string;
  course: string;
  initialPage: number;
  span?: [number, number];
  close: () => void;
}) {
  const [page, go] = useState(initialPage);
  const [data, set] = useState<Preview>();
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    client
      .get({ courseId: course, preview: id, page })
      .then((r) => {
        if (active) set(r.preview);
      })
      .catch((e) => {
        if (active) fail(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [id, page, client, course]);
  const text =
    span && page === initialPage
      ? data?.text.trim().replace(/\s+/g, " ")
      : data?.text;
  return (
    <StudioResponsiveSheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="原文预览"
      description={data?.title}
      className="exam-overlay"
      bodyClassName="exam-space"
    >
      {error ? (
        <p role="alert">{error}</p>
      ) : data?.page === page ? (
        <>
          <div className="exam-row">
            <Button
              type="button"
              variant="outline"
              disabled={page === 1}
              onClick={() => go(page - 1)}
            >
              上一页
            </Button>
            <span>
              {unitName(data.unit, page)} / {data.total}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={page === data.total}
              onClick={() => go(page + 1)}
            >
              下一页
            </Button>
          </div>
          <p className="exam-source-text">
            {text && span && page === initialPage && span[1] <= text.length ? (
              <>
                {text.slice(0, span[0])}
                <mark>{text.slice(...span)}</mark>
                {text.slice(span[1])}
              </>
            ) : (
              text || "此页尚无可读文本。"
            )}
          </p>
        </>
      ) : (
        <p role="status">读取中…</p>
      )}
    </StudioResponsiveSheet>
  );
}

type Props = {
  onPlanRetained: () => void;
  owner: string;
  grantRevision: string;
  csrf: string;
  provider: string;
  initialCourse: string;
  onCourses: (course: string) => void;
  onCourseChange: (course: string) => void;
};
export default function Exams({
  onPlanRetained,
  owner,
  grantRevision,
  csrf,
  provider,
  initialCourse,
  onCourseChange,
  onCourses,
}: Props) {
  const client = useMemo(
    () => examClient(owner, csrf, grantRevision),
    [owner, csrf, grantRevision],
  );
  const courses = useMemoryRead(
    "courses:catalog:exams",
    client.courses,
    catalogOptions,
  );
  const materials = useMemoryRead(
    "materials:library:exams",
    client.materials,
    catalogOptions,
  );
  const { cached: snapshot, save } = useExamIndex(owner, grantRevision, csrf);
  // Scan recovery must reconcile against the server before any editing.
  const cached = snapshot && !client.pendingSelection() ? snapshot : undefined;
  const confirmedCatalog = useMemo(
    () =>
      courses.value && materials.value
        ? { courses: courses.value, materials: materials.value }
        : undefined,
    [courses.value, materials.value],
  );
  const catalogError = courses.error || materials.error;
  const catalog = confirmedCatalog ?? (!catalogError ? cached : undefined);
  const initialized = useRef(false);
  const drafts = useMemo(() => examDrafts(owner), [owner]);
  const [entryCourse] = useState(initialCourse);
  const [edited, select] = useState<Draft>();
  const input = useMemo<Draft>(() => {
    if (edited) return edited;
    if (cached && !catalogError) {
      const initial = resolveMaterialCourseId(
        entryCourse || drafts.recent() || cached.course,
        cached.courses,
      );
      // Never filter an in-progress draft using an old device snapshot.
      if (initial) return drafts.restore(initial, undefined);
    }
    return { mode: "mock", courseId: "", sources: [], goal: "reference" };
  }, [cached, catalogError, drafts, entryCourse, edited]);
  const course = input.courseId;
  const [totals, setTotals] = useState<Record<string, number | undefined>>({});
  const [coverage, setCoverage] = useState<
    Record<string, Coverage | undefined>
  >({});
  const setPageTotal = useCallback<SetPageTotal>((id, n, status) => {
    setTotals((prior) => ({ ...prior, [id]: n }));
    setCoverage((prior) => ({ ...prior, [id]: status }));
  }, []);
  // Retain edits across internal pages only, in the verified session's
  // in-memory cache. Never include a plan in examDrafts or device storage.
  const [edits, saveEdits] = useRetainedState<EditedPlan[]>(
    "exam:plan-edits:" + owner,
    [],
  );
  const rememberPlan = useCallback(
    (draft: EditedPlan) => {
      onPlanRetained();
      saveEdits((current) =>
        [
          draft,
          ...current.filter(
            (item) => item.id !== draft.id || item.goal !== draft.goal,
          ),
        ].slice(0, 24),
      );
    },
    [saveEdits, onPlanRetained],
  );
  const last = edits.find((e) => e.key === selectionKey(input));
  const customRanges = useRef(
    new Map<string, { from?: number; to?: number }>(),
  );
  const [search, filter] = useState("");
  const [preview, inspect] = useState("");
  const [previewPage, setPreviewPage] = useState(1);
  const [previewSpan, setPreviewSpan] = useState<[number, number]>();
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [library, showLibrary] = useState(false);

  const [batch, setBatch] = useState<Batch>();
  const libraryRead = useMemoryRead(
    "exams:history:" + course,
    async (signal) => (await client.get({ courseId: course }, signal)).list,
    { ...historyOptions, enabled: !!course && (!batch || library) },
  );
  const savedHistory =
    !libraryRead.error && !catalogError && cached?.course === course
      ? cached.history
      : undefined;
  const history = libraryRead.value ?? savedHistory;
  useEffect(() => {
    if (
      confirmedCatalog &&
      course &&
      libraryRead.value &&
      !libraryRead.loading &&
      !libraryRead.error &&
      !courses.loading &&
      !materials.loading
    ) {
      save(confirmedCatalog, course, libraryRead.value);
    }
  }, [
    confirmedCatalog,
    course,
    libraryRead.value,
    libraryRead.loading,
    libraryRead.error,
    courses.loading,
    materials.loading,
    save,
  ]);
  const downloadBatch = batch && availableFiles(batch);
  const [advancing, setAdvancing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [recent, setRecent] = useState<Record<string, Batch>>({});
  const [latestId, setLatestId] = useState("");
  const historyContentOrder = useMemo(
    () =>
      history?.slice().sort((a, b) => {
        const rank = (h: BatchSummary) =>
          h.id === latestId
            ? 0
            : h.state === "complete" || h.state === "cancelled"
              ? 2
              : 1;
        return rank(a) - rank(b);
      }),
    [history, latestId],
  );
  const [readAt, setReadAt] = useState(0);
  const reusable =
    last &&
    recent[last.id]?.state === "confirm" &&
    history?.some((item) => item.id === last.id && item.state === "confirm")
      ? last.id
      : history?.find(
          (h) =>
            h.state === "confirm" &&
            (!recent[h.id] || recent[h.id].state === "confirm") &&
            (h.id === last?.id ||
              (recent[h.id] &&
                selectionKey(recent[h.id].input) === selectionKey(input))),
        )?.id;
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [paused, pause] = useState(false);
  const scanTask = useRef<AbortController | null>(null);
  const [scanStatus, showScan] = useState<{
    index: number;
    progress?: ScanProgress;
  }>();
  useEffect(
    () => () => {
      scanTask.current?.abort();
      scanTask.current = null;
    },
    [],
  );
  const focusScan = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: "center" });
    }
  }, []);
  const [error, fail] = useState("");

  const [issue, setIssue] = useState<ExamError>();
  const [retryStop, setRetryStop] = useState(false);

  const [readingId, setReadingId] = useState("");
  const op = useRef({ key: "", id: "" });
  const active = useRef(0);
  const readTarget = useRef("");
  const stopTarget = useRef<Batch | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  const refreshCatalog = () => {
    courses.refresh();
    materials.refresh();
  };
  useEffect(() => {
    if (!confirmedCatalog || initialized.current) return;
    if (
      edited &&
      confirmedCatalog.courses.some((c) => c.courseId === edited.courseId)
    ) {
      initialized.current = true;
      return;
    }
    // Background revalidation must never replace a draft under edit.
    initialized.current = true;
    const data = confirmedCatalog;
    const requested = resolveMaterialCourseId(entryCourse, data.courses);
    const pending = client.pendingSelection();
    if (
      pending &&
      (!entryCourse || requested === pending.input.courseId) &&
      pending.input.sources.every((s) =>
        data.materials.some(
          (m) =>
            m.courseId === pending.input.courseId &&
            m.materialVersionId === s.versionId,
        ),
      )
    ) {
      select({
        ...drafts.restore(
          pending.input.courseId,
          data.materials,
          pending.input.mode,
        ),
        ...pending.input,
      });
      op.current = { key: JSON.stringify(pending.input), id: pending.id };
      setReadingId(pending.id);
      setIssue(
        new ExamError("SOURCE_UNAVAILABLE", "file-empty-" + pending.index),
      );
      fail("resume-scan");
      return;
    }
    const initial = entryCourse
      ? (requested ?? "")
      : (requested ??
        resolveMaterialCourseId(
          drafts.recent() ?? cached?.course,
          data.courses,
        ) ??
        data.courses.find((c) =>
          data.materials.some((m) => m.courseId === c.courseId),
        )?.courseId ??
        data.courses[0]?.courseId ??
        "");
    select(drafts.restore(initial, data.materials));
  }, [client, entryCourse, confirmedCatalog, drafts, edited, cached]);
  useEffect(() => {
    if (
      course &&
      edited &&
      confirmedCatalog?.courses.some((c) => c.courseId === course)
    )
      drafts.save(edited);
  }, [course, edited, drafts, confirmedCatalog]);
  const rememberRecent = useCallback((id: string, detail?: Batch) => {
    setRecent((current) => {
      if (current[id] === detail) return current;
      const next = { ...current };
      if (detail) next[id] = detail;
      else delete next[id];
      return next;
    });
  }, []);
  const run = useCallback(
    async (work: () => Promise<Batch>, background = false) => {
      const seq = ++active.current;
      fail("");
      setIssue(undefined);
      setRetryStop(false);
      setBusy(!background);
      setAdvancing(background);
      try {
        const b = await work();
        if (active.current === seq) {
          if (b.input.courseId !== course)
            throw Error("记录与当前课程不符，请返回考试库。");
          setReadAt(Date.now());
          setRecent((current) => ({ ...current, [b.id]: b }));
          setLatestId(b.id);
          setBatch(b);
          showLibrary(false);
        }
      } catch (e) {
        if (active.current === seq) {
          showLibrary(false);
          if (e instanceof ExamError) setIssue(e);
          setRetryStop(!!stopTarget.current);
          fail(stopTarget.current ? "尚未确认停止，请重试。" : errorText(e));
        }
      } finally {
        if (active.current === seq) {
          setBusy(false);
          setAdvancing(false);
        }
      }
    },
    [course],
  );
  // React may not commit disabled before two clicks in the same turn.
  // A check or stop can still supersede an active generation request.
  const requests = useRef(new Set<string>());
  const action = useCallback(
    async (
      b: Batch,
      action: string,
      params: object = {},
      background = false,
    ) => {
      const key = [b.id, b.revision, action].join("/");
      if (requests.current.has(key)) return;
      requests.current.add(key);
      try {
        await run(
          () =>
            client.post({ id: b.id, revision: b.revision, action, ...params }),
          background,
        );
      } finally {
        requests.current.delete(key);
      }
    },
    [run, client],
  );
  const read = useCallback(
    (id: string, inspectOnly = true, reuse = false) => {
      // Reopening the task already being generated must not supersede its live request.
      if (inspectOnly && library && !error && id === batch?.id && !reuse) {
        showLibrary(false);
        return;
      }
      if (inspectOnly) setCreating(reuse);
      pause(inspectOnly);
      readTarget.current = id;
      setReadingId(id);
      stopTarget.current = null;
      return run(async () => {
        const result = (await client.get({ id })).batch;
        if (
          result.id !== id ||
          (reuse && selectionKey(result.input) !== selectionKey(input))
        )
          throw Error("资料范围已变化，请重新选择。");
        return result;
      });
    },
    [client, run, input, library, batch?.id, error],
  );
  useEffect(() => {
    if (!batch || busy || error || library || advancing) return;
    if (paused && (batch.state === "queued" || batch.state === "running")) {
      // Another tab may own this run. Observing an existing job is GET-only.
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const { batch: next } = await client.get(
            { id: batch.id },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (next.id !== batch.id || next.input.courseId !== course)
            throw Error("记录与当前课程不符，请返回考试库。");
          setReadAt(Date.now());
          setBatch(next);
          setRecent((current) => ({ ...current, [next.id]: next }));
        } catch (e) {
          if (!controller.signal.aborted) fail(errorText(e));
        }
      }, 2500);
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }
    if (batch.state === "queued" && !paused) {
      const timer = setTimeout(() => action(batch, "advance", {}, true), 200);
      return () => clearTimeout(timer);
    }
    if (batch.state === "running") {
      const timer = setTimeout(
        () =>
          !paused && Date.now() - batch.attempt!.since > 150000
            ? action(batch, "recover")
            : read(batch.id, paused),
        2500,
      );
      return () => clearTimeout(timer);
    }
  }, [
    action,
    batch,
    busy,
    error,
    library,
    read,
    paused,
    advancing,
    client,
    course,
  ]);
  const step = !batch ? 1 : batch.count ? 3 : 2;
  const confirming = batch?.state === "confirm";
  useEffect(() => {
    if (step > 1) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
  }, [step, batch?.id, confirming]);
  // The mobile dock is outside the scrolling page. When a downward
  // scroll ends with only part of the primary action above the dock,
  // reveal its bottom edge. Never shift an input during a tap or typing.
  useEffect(() => {
    if (!window.matchMedia("(max-width: 850px)").matches) return;
    let last = window.scrollY;
    function reveal() {
      const down = window.scrollY > last;
      last = window.scrollY;
      if (
        !down ||
        document.activeElement?.matches("input,textarea,select") ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const button = heading.current?.parentElement?.querySelector<HTMLElement>(
        ".exam-actions button, .exam-pack-actions > button",
      );
      if (!button || button.matches(":disabled")) return;
      const edge =
        window.innerHeight -
        parseFloat(getComputedStyle(button).scrollMarginBottom);
      const box = button.getBoundingClientRect();
      if (box.top < edge + 16 && box.bottom > edge)
        window.scrollBy({
          top: Math.ceil(box.bottom - edge),
          behavior: "instant",
        });
    }
    document.addEventListener("scrollend", reveal);
    return () => document.removeEventListener("scrollend", reveal);
  }, [step]);
  function stop(b: Batch) {
    stopTarget.current = b;
    void run(async () => {
      const stopped = await client.post({
        action: "cancel",
        id: b.id,
        revision: b.revision,
      });
      if (!["cancelled", "complete"].includes(stopped.state)) throw Error();
      stopTarget.current = null;
      return stopped;
    });
  }
  function reset() {
    client.forgetSelection();
    stopTarget.current = null;
    readTarget.current = "";
    setReadingId("");
    pause(false);
    setIssue(undefined);
    setRetryStop(false);
    active.current++;
    setBatch(undefined);
    setCreating(false);
    setAdvancing(false);
    setBusy(false);
    fail("");
    op.current = { key: "", id: "" };
    // Viewing a different record must not replace the active selection.
    if (input.sources.some((s) => s.readableOnly))
      select({
        ...input,
        sources: input.sources.map((s) => ({ ...s, readableOnly: undefined })),
      });
  }
  function prepare(selection: Draft) {
    const data: Inputs = {
      courseId: course,
      mode: selection.mode,
      sources: selection.sources,
    };
    const key = JSON.stringify(data);
    if (op.current.key !== key) op.current = { key, id: crypto.randomUUID() };
    readTarget.current = op.current.id;
    setReadingId(op.current.id);
    return { id: op.current.id, data };
  }
  async function scanAndAnalyze(indexes: number[]) {
    if (scanTask.current) return;
    const task = new AbortController();
    scanTask.current = task;
    const selection = {
      ...input,
      sources: input.sources.map((s, i) =>
        indexes.includes(i) && !s.from && !s.to
          ? { ...s, from: 1, to: totals[s.versionId], allPages: true as const }
          : s,
      ),
    };
    const { id, data } = prepare(selection);
    select(selection);
    setCreating(true);
    setScanning(true);
    let index = indexes[0];
    try {
      for (index of indexes) {
        const {
          versionId,
          from = 1,
          to = totals[selection.sources[index].versionId],
        } = selection.sources[index];
        if (!to) throw Error();
        client.saveSelection(id, data, index);
        showScan({ index });
        const result = await scanRange(
          client,
          { courseId: course, versionId, from, to },
          task.signal,
          (progress) => showScan({ index, progress }),
        );
        task.signal.throwIfAborted();
        setPageTotal(versionId);
        if (!result.readable) throw Error();
      }
      create(selection);
    } catch (error) {
      if (scanTask.current === task) {
        setIssue(new ExamError("SOURCE_UNAVAILABLE", "file-scan-" + index));
        fail(
          task.signal.aborted
            ? "已暂停识别，已处理的页面会保留。"
            : error instanceof ExamError
              ? error.message
              : "识别暂时中断，已处理的页面会保留。",
        );
      }
    } finally {
      if (scanTask.current === task) {
        scanTask.current = null;
        showScan(undefined);
        setScanning(false);
      }
    }
  }
  function create(selection = input) {
    pause(false);
    setCreating(true);
    const { id, data } = prepare(selection);
    if (requests.current.has(id)) return;
    requests.current.add(id);
    void run(async () => {
      const next = await client.post({ action: "create", input: data, id });
      if (client.pendingSelection()?.id === id) client.forgetSelection();
      return next;
    }).finally(() => requests.current.delete(id));
  }
  const files = catalog?.materials.filter((m) => m.courseId === course) ?? [];
  const selected = input.sources;
  function changeSelection(next: Draft) {
    client.forgetSelection();
    if (issue?.reason.startsWith("file-") || issue?.code === "INVALID_INPUT") {
      fail("");
      setIssue(undefined);
    }
    select(next);
  }
  const update = (id: string, patch: Partial<Inputs["sources"][number]>) =>
    changeSelection({
      ...input,
      sources: selected.map((s) =>
        s.versionId === id ? { ...s, readableOnly: undefined, ...patch } : s,
      ),
    });
  function choosePages(source: Inputs["sources"][number], total?: number) {
    const { versionId, from, to } = source;
    if (total) {
      customRanges.current.set(course + input.mode + versionId, { from, to });
      update(versionId, { allPages: true, from: 1, to: total });
    } else {
      const previous = customRanges.current.get(
        course + input.mode + versionId,
      );
      update(versionId, {
        allPages: undefined,
        from: previous?.from,
        to: previous?.to,
      });
      requestAnimationFrame(() =>
        document.getElementById("exam-range-" + versionId)?.focus(),
      );
    }
  }
  const title = catalog?.courses.find((c) => c.courseId === course)?.name ?? "";
  const waiting = paused && batch?.state === "queued";
  const delayed =
    batch?.state === "running" &&
    paused &&
    batch.attempt &&
    readAt - batch.attempt.since > 150000;
  const working =
    !error && ((batch?.state === "running" && !delayed) || advancing);
  const mode = batch?.input.mode ?? input.mode;
  const goal = creating
    ? input.goal
    : (edits.find((e) => e.id === batch?.id)?.goal ?? "reference");
  const matchingEdits = batch
    ? edits.filter(
        (e) => e.key === selectionKey(batch.input) && e.goal === goal,
      )
    : [];
  // Reopening a saved analysis always prefers that batch's edits. Only
  // a new analysis of the same selection inherits the previous settings.
  const previous =
    matchingEdits.find((e) => e.id === batch?.id) ??
    (creating ? matchingEdits[0] : undefined);
  function switchDraft(next: string, mode?: Inputs["mode"]) {
    if (!catalog) return;
    reset();
    filter("");
    if (next !== course) {
      setRecent({});
      setLatestId("");
      setTotals({});
      setCoverage({});
      onCourseChange(next);
    }
    select(drafts.restore(next, catalog.materials, mode));
  }
  function openSource(
    button: HTMLButtonElement,
    id: string,
    page: number,
    span?: [number, number],
  ) {
    setPreviewSpan(span);
    previewTrigger.current = button;
    setPreviewPage(page);
    inspect(id);
  }
  function replaceFile() {
    changeSelection({
      ...input,
      sources: selected.filter((_, i) => i !== fileIndex),
    });
    filter("");
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          ".exam-picker :is(input,button:not(:disabled))",
        )
        ?.focus(),
    );
  }
  const problem = issue?.reason.match(
    /^file-(range|empty|scan|missing)-(\d+)$/,
  );
  const fileIndex = Number(problem?.[2]);
  const file = selected[fileIndex]?.versionId;
  const fileTitle =
    batch?.id === readingId
      ? batch.sources[fileIndex]?.title
      : (history?.find((b) => b.id === readingId)?.titles[fileIndex] ??
        files.find((m) => m.materialVersionId === file)?.filename);
  const canAdjust =
    !!problem &&
    problem[1] !== "missing" &&
    !!file &&
    !batch &&
    (creating || error === "resume-scan");
  const canScan =
    canAdjust &&
    (problem[1] === "empty" || problem[1] === "scan") &&
    files.some(
      (m) => m.materialVersionId === file && /\.pdf$/i.test(m.filename),
    );
  function adjustRange() {
    client.forgetSelection();
    setIssue(undefined);
    fail("");
    filter("");
    if (canAdjust && selected[fileIndex]?.allPages)
      return choosePages(selected[fileIndex]);
    requestAnimationFrame(() =>
      document
        .getElementById(canAdjust ? "exam-range-" + file : "exam-form")
        ?.focus(),
    );
  }
  const singleBlank = canAdjust && problem[1] === "empty" && totals[file] === 1;
  const edit = issue && ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(issue.code);
  const missing = !!problem && !canAdjust;
  const message = problem
    ? (fileTitle
        ? "《" + fileTitle + "》"
        : "第 " + (fileIndex + 1) + " 份资料") +
      (problem[1] === "range"
        ? "超出了原文范围，请调整起始页或末页。"
        : problem[1] === "empty"
          ? singleBlank
            ? "唯一一页没有可读文字。"
            : "所选页没有可读文字，请换一页或在课程中完成识别。"
          : "暂时无法读取。请在课程中查看或恢复原文件。")
    : error;
  const historyContent = (limit?: number) =>
    libraryRead.error ? (
      <p role="alert">
        考试库暂时无法读取。{" "}
        <Button variant="outline" type="button" onClick={libraryRead.refresh}>
          重试
        </Button>
      </p>
    ) : (
      <History
        history={historyContentOrder?.slice(0, limit)}
        read={read}
        recent={recent}
      />
    );
  return (
    <StudioPage className="exam-space">
      {!batch &&
        libraryRead.value &&
        historyContentOrder
          ?.slice(0, 4)
          .map((item) => (
            <RecentBatch
              key={item.id}
              client={client}
              course={course}
              item={item}
              remember={rememberRecent}
            />
          ))}
      <StudioMasthead
        illustration="tower"
        title="备考 · 讲义与模拟卷"
        actions={
          <Button
            variant="outline"
            type="button"
            disabled={!course || scanning || busy}
            onClick={() => showLibrary(true)}
          >
            <FolderClock />
            考试库
          </Button>
        }
      />
      <div className="exam-steps" ref={heading} tabIndex={-1}>
        {[
          "选择资料",
          mode === "mock" ? "确认考点和题型" : "确认章节",
          "查看与下载",
        ].map((s, i) => (
          <span key={s} aria-current={i + 1 === step ? "step" : undefined}>
            <b aria-hidden>0{i + 1}</b> {s}
          </span>
        ))}
      </div>
      {scanStatus && (
        <div
          className="exam-progress exam-scan"
          role="region"
          aria-label="扫描页文字识别"
          ref={focusScan}
          tabIndex={-1}
        >
          <p role="status">
            正在识别第 {scanStatus.index + 1} 份资料
            {scanStatus.progress &&
              " · 已处理 " +
                scanStatus.progress.checked +
                " / " +
                scanStatus.progress.total +
                " 页"}
          </p>
          <progress
            aria-label="文字识别进度"
            value={scanStatus.progress?.checked}
            max={scanStatus.progress?.total}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => scanTask.current?.abort()}
          >
            暂停识别
          </Button>
        </div>
      )}
      {error && canScan ? (
        <ScanRecovery
          key={JSON.stringify([course, selected[fileIndex]])}
          client={client}
          courseId={course}
          source={selected[fileIndex]}
          title={fileTitle ?? "所选资料"}
          restored={error === "resume-scan"}
          interrupted={
            error === "resume-scan"
              ? undefined
              : issue?.reason.startsWith("file-scan-") &&
                  error !== issue.message
                ? error
                : undefined
          }
          onBusy={(value) => {
            if (value)
              client.saveSelection(
                op.current.id,
                { mode: input.mode, sources: input.sources, courseId: course },
                fileIndex,
              );
            setScanning(value);
          }}
          adjust={adjustRange}
          singlePage={totals[file] === 1}
          replace={replaceFile}
          onCourses={() => onCourses(course)}
          resume={() => {
            setPageTotal(file);
            create();
          }}
          useReadable={() => {
            const next = {
              ...input,
              sources: selected.map((s, i) =>
                i === fileIndex
                  ? { ...s, allPages: undefined, readableOnly: true as const }
                  : s,
              ),
            };
            changeSelection(next);
            create(next);
          }}
        />
      ) : (
        error && (
          <div className="exam-warning" role="alert">
            {message}{" "}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                fail("");
                if (singleBlank) return replaceFile();
                if (missing) return onCourses(course);
                if (canAdjust || edit) adjustRange();
                else if (stopTarget.current) stop(stopTarget.current);
                else if (issue?.code === "NOT_FOUND") reset();
                else if (readTarget.current) void read(readTarget.current);
                else refreshCatalog();
              }}
            >
              {singleBlank
                ? "换一份资料"
                : missing
                  ? "查看课程资料"
                  : canAdjust
                    ? "调整页码"
                    : edit
                      ? "检查设置"
                      : retryStop || !readingId
                        ? "重试"
                        : issue?.code === "NOT_FOUND"
                          ? "返回选材"
                          : "查看进度"}
            </Button>
            {singleBlank && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => onCourses(course)}
              >
                查看课程资料
              </Button>
            )}
          </div>
        )
      )}
      {!batch &&
        !catalogError &&
        ((!confirmedCatalog && cached) ||
          (!libraryRead.value && savedHistory)) && (
          <p role="status" className="exam-history-loading">
            正在同步最新资料和考试记录…
          </p>
        )}
      {!batch && catalogError ? (
        <p className="exam-warning" role="alert">
          {errorText(catalogError)}{" "}
          <Button variant="outline" type="button" onClick={refreshCatalog}>
            重新读取课程和资料
          </Button>
        </p>
      ) : !catalog && !error && !batch ? (
        <ContentLoading label="正在读取课程…" rows={3} />
      ) : !batch && catalog ? (
        <div
          className="exam-sheet"
          id="exam-form"
          tabIndex={-1}
          inert={scanning || busy}
        >
          <div className="exam-row exam-toolbar" inert={!confirmedCatalog}>
            <SegmentedControl
              label="生成内容"
              value={input.mode}
              options={[
                {
                  id: "mock",
                  label: modes.mock,
                  icon: <ScrollText size={18} />,
                },
                {
                  id: "notes",
                  label: modes.notes,
                  icon: <BookOpenCheck size={18} />,
                },
              ]}
              onValueChange={(mode: Inputs["mode"]) => {
                if (mode !== input.mode) switchDraft(course, mode);
              }}
            />
            <select
              aria-label="考试课程"
              value={course}
              onChange={(e) => switchDraft(e.target.value)}
            >
              {!course && (
                <option value="" disabled>
                  请选择课程
                </option>
              )}
              {catalog.courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="exam-grid exam-selection">
            <Selection
              key={course + input.mode}
              input={input}
              client={client}
              files={files}
              totals={totals}
              coverage={coverage}
              scan={scanAndAnalyze}
              setPageTotal={setPageTotal}
              provider={provider}
              search={search}
              filter={filter}
              change={changeSelection}
              choosePages={choosePages}
              onCourses={() => onCourses(course)}
              preview={(button, id) => {
                previewTrigger.current = button;
                inspect(id);
              }}
              analyze={() => create()}
              disabled={busy || !!error || !confirmedCatalog}
              reuse={reusable ? () => read(reusable, true, true) : undefined}
            />
            <aside>
              <h2>最近任务</h2>
              {historyContent(4)}
              <p>请在生成前核对资料和范围。仅供自主练习，非官方试卷。</p>
            </aside>
          </div>
        </div>
      ) : batch ? (
        <div className="exam-sheet" id="exam-form" tabIndex={-1}>
          <div className="exam-row">
            <Button type="button" variant="ghost" onClick={reset}>
              <ArrowLeft />
              返回选材
            </Button>
            <strong>
              {title} · {modes[batch.input.mode]}
            </strong>
          </div>
          {batch.state === "confirm" ? (
            <Blueprint
              key={batch.id}
              batch={batch}
              goal={goal}
              previous={previous}
              onEdit={rememberPlan}
              busy={busy || !!error}
              confirm={(plan, count) => {
                pause(false);
                return action(batch, "confirm", { plan, count });
              }}
            />
          ) : (
            <>
              <div
                className="exam-progress"
                data-complete={batch.state === "complete" || undefined}
              >
                <div className="exam-row">
                  <div role="status">
                    <strong>
                      {delayed ? "正在确认结果" : progressLabel(batch, waiting)}
                    </strong>
                    {batch.total > 0 && (
                      <span>
                        {" · "}
                        {batch.done} / {batch.count}{" "}
                        {batch.input.mode === "mock" ? "套" : "章"}
                        {batch.state !== "complete" &&
                          " · 已保存 " +
                            batch.progress +
                            " / " +
                            batch.total +
                            " 步"}
                      </span>
                    )}
                  </div>
                  {!error && waiting && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => pause(false)}
                    >
                      {batch.plan
                        ? "从第 " + (batch.progress + 1) + " 步继续"
                        : "继续分析资料"}
                    </Button>
                  )}
                  {!error &&
                    batch.state === "failed" &&
                    batch.failure !== "source" &&
                    batch.failure !== "blocked" && (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          pause(false);
                          void action(batch, "retry");
                        }}
                      >
                        {resumeLabel(batch)}
                      </Button>
                    )}
                  {!error &&
                    (batch.state === "uncertain" ||
                      delayed ||
                      (batch.state === "cancelled" && batch.attempt)) && (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          pause(true);
                          void action(batch, "recover");
                        }}
                      >
                        查看进度
                      </Button>
                    )}
                  {working && !waiting && !error && (
                    <Button
                      variant="outline"
                      type="button"
                      disabled={busy}
                      onClick={() => stop(batch)}
                    >
                      停止生成
                    </Button>
                  )}
                </div>
                {(working || batch.state === "uncertain") && (
                  <Checkpoint key={batch.revision} batch={batch} />
                )}
                {!!batch.total && batch.state !== "complete" && (
                  <progress
                    value={batch.progress}
                    max={batch.total}
                    aria-label="已完成生成步骤"
                  />
                )}
                {!error && batch.state === "uncertain" && (
                  <Button
                    type="button"
                    disabled={busy}
                    variant="outline"
                    onClick={() => stop(batch)}
                  >
                    结束等待并保留已有内容
                  </Button>
                )}
                {!error && waiting && (
                  <small>
                    正在同步进度。若其他页面已停止生成，可从这里继续使用 AI
                    生成。
                  </small>
                )}
                {working && !waiting && (
                  <small>
                    请保持本页打开，离开后可从考试库继续。内容不完整时，AI
                    最多自动补一次。停止后会保留已完成的内容，已发出的请求仍可能执行。
                  </small>
                )}
                {batch.state === "cancelled" && batch.attempt ? (
                  <p>
                    已停止后续生成。已发出的请求仍可能执行，查看进度不会重新发送。
                  </p>
                ) : batch.state === "uncertain" || delayed ? (
                  <p>暂时无法确认生成结果。查看进度不会重新发送资料。</p>
                ) : batch.state === "failed" && problems(batch).length ? (
                  <>
                    {savedStep(batch) && <p>{savedStep(batch)}。</p>}
                    <Corrections
                      key={batch.revision}
                      client={client}
                      batch={batch}
                      preview={openSource}
                    />
                  </>
                ) : batch.failure && batch.state === "failed" ? (
                  <p role="alert">
                    {savedStep(batch) && (
                      <>
                        {savedStep(batch)}。<br />
                      </>
                    )}
                    {batch.failure === "blocked" && checkpoint(batch)?.block
                      ? "本次内容未通过检查，已停止后续生成。可返回选材调整范围。"
                      : failure[batch.failure]}
                    {batch.missing === "chapter"
                      ? " 本章练习已保留。"
                      : batch.missing === "questions" &&
                          batch.input.mode === "notes"
                        ? " 本章正文已保留。"
                        : ""}
                    {batch.done ? " 之前生成的文件仍可在下方查看。" : ""}
                    {batch.failure !== "source" &&
                      batch.failure !== "blocked" &&
                      " 已保存的步骤会保留。继续时，AI 只处理未完成的部分。"}
                  </p>
                ) : null}
                {batch.state === "failed" && checkpoint(batch) && (
                  <RetryDetails batch={batch} preview={openSource} />
                )}
                {batch.state === "failed" && (
                  <small className="exam-source-text">
                    参考编号 {batch.id.slice(0, 8)}
                  </small>
                )}
              </div>
              <details>
                <summary>所选资料与范围</summary>
                <Scope batch={batch} />
                {batch.input.sources.map((source, i) => (
                  <Button
                    variant="ghost"
                    type="button"
                    key={source.versionId}
                    onClick={(e) => {
                      previewTrigger.current = e.currentTarget;
                      inspect(source.versionId);
                    }}
                  >
                    查看第 {i + 1} 份原文
                  </Button>
                ))}
                <p>{batch.plan?.topics.join(" · ")}</p>
                {batch.plan?.excluded && (
                  <p>不考范围 · {batch.plan.excluded}</p>
                )}
              </details>
              {downloadBatch && !!downloadBatch.done && (
                <Downloads
                  key={batch.id}
                  onCourses={() => onCourses(course)}
                  client={client}
                  batch={downloadBatch}
                  openSource={openSource}
                  onRefresh={() => void read(batch.id)}
                  course={title}
                />
              )}
            </>
          )}
        </div>
      ) : null}
      {preview && (
        <PreviewSheet
          client={client}
          id={preview}
          course={course}
          initialPage={previewPage}
          span={previewSpan}
          close={() => {
            inspect("");
            setPreviewPage(1);
            setPreviewSpan(undefined);
            requestAnimationFrame(() => {
              previewTrigger.current?.focus({ preventScroll: true });
            });
          }}
        />
      )}
      <StudioResponsiveSheet
        open={library}
        onOpenChange={showLibrary}
        title="考试库"
        description={title}
        className="exam-overlay"
        bodyClassName="exam-space"
      >
        {historyContent()}
      </StudioResponsiveSheet>
    </StudioPage>
  );
}

function RecentBatch({
  client,
  course,
  item,
  remember,
}: {
  client: Client;
  course: string;
  item: BatchSummary;
  remember: (id: string, detail?: Batch) => void;
}) {
  const detail = useMemoryRead(
    `exams:recent:${course}:${item.id}:${item.state}:${item.done}`,
    async (signal) => {
      const { batch } = await client.get({ id: item.id }, signal);
      if (batch.id !== item.id || batch.input.courseId !== course)
        throw Error("记录与课程不符");
      return batch;
    },
    {
      ...historyOptions,
      freshMs:
        item.state === "queued" || item.state === "running"
          ? 0
          : historyOptions.freshMs,
    },
  );
  useEffect(() => {
    if (detail.value || detail.error) remember(item.id, detail.value);
  }, [item.id, detail.value, detail.error, remember]);
  return null;
}

function History({
  history,
  recent,
  read,
}: {
  history?: BatchSummary[];
  recent: Record<string, Batch>;
  read: (id: string) => void;
}) {
  if (!history)
    return (
      <p role="status" className="exam-history-loading">
        正在读取记录…
      </p>
    );
  if (!history.length)
    return <p>生成的文件会保存在这里，可随时回来下载或继续生成。</p>;
  return (
    <div>
      {history.map((b) => {
        const detail =
          recent[b.id]?.state === b.state ? recent[b.id] : undefined;
        const issues = problems(detail ?? b);
        const next =
          b.state === "failed" && issues.length
            ? "查看第 " + issues[0].number + " 题"
            : b.state === "failed" && detail?.total
              ? "第 " + (detail.progress + 1) + " 步"
              : b.state === "confirm"
                ? "确认设置"
                : b.state === "complete"
                  ? "查看文件"
                  : "查看进度";
        return (
          <button
            type="button"
            className="exam-history"
            key={b.id}
            onClick={() => read(b.id)}
          >
            <span>
              {modes[b.mode]}{" "}
              <small>
                {new Date(b.created).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                （北京时间）
              </small>
              <small>{taskName(b, detail)}</small>
            </span>
            <span>
              {b.state === "failed" && issues.length
                ? "需修正 " + issues.length + " 题"
                : detail && practiceReady(detail)
                  ? "可练习"
                  : detail?.state === "failed" &&
                      detail.failure === "exam_answer"
                    ? "需修正"
                    : detail?.state === "failed" &&
                        detail.failure === "exam_reference"
                      ? "引用需核对"
                      : states[b.state]}{" "}
              {b.count ? b.done + "/" + b.count : ""}
              <small>{next}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
