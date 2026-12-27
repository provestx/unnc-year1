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
  FileTypeEmblem,
} from "@/components/ui/studio";
import { ContentLoading } from "@/components/content-loading";
import { resolveMaterialCourseId } from "../../lib/materials/display";
import {
  type Batch,
  type Inputs,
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
import { PageChoice } from "./PageChoice";
import { ScanRecovery } from "./ScanRecovery";
import { Blueprint, Scope } from "./Blueprint";
import { Downloads } from "./Downloads";
import { Checkpoint, resumeLabel } from "./Checkpoint";
import "./exams.css";

const states = {
  queued: "待生成",
  running: "正在生成",
  confirm: "待确认范围",
  complete: "已完成",
  failed: "未完成",
  uncertain: "正在确认结果",
  cancelled: "已停止",
};
const roles = { mock: "参考模考题", course: "课程资料", syllabus: "考纲" };
const modes = { mock: "模拟试卷", notes: "考前讲义" };
type Catalog = Awaited<ReturnType<Client["catalog"]>>;
const failure = {
  invalid: "上一轮没有生成完整内容。可从这里继续，无需重新选材。",
  exam_schema: "本次内容不完整，可补齐缺少的部分。",
  exam_format: "本次内容没有完整返回，可继续生成。",
  exam_math: "有公式无法正确显示，可重新生成这一部分。",
  exam_reference: "有引用与所选原文不符。请核对下方资料范围后继续。",
  exam_chart: "图表数据与题目或示例不一致，可重新生成这一部分。",
  exam_answer: "计算或答案未能核对一致，可重新生成这一部分。",
  exam_language: "中英文内容未能核对一致，可继续补全。",
  exam_layout: "题量、分问或分值与蓝图不符，可继续补全。",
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
  if (batch.state === "failed" && batch.questionIssues?.length)
    return "需修正 " + batch.questionIssues.length + " 题";
  if (batch.state === "failed" && batch.done) return "部分完成";
  if (batch.state !== "running" && batch.state !== "queued")
    return states[batch.state];
  if (batch.translating) return "正在补全中文解析";
  if (batch.missing === "chapter") return "正在补全讲义正文";
  if (batch.missing === "questions") return "正在补全题目";
  if (batch.repair) return "正在修正本次内容";
  if (!batch.plan) return "正在分析范围与蓝图";
  return (
    "正在生成第 " +
    (batch.done + 1) +
    (batch.input.mode === "mock" ? " 套" : " 章")
  );
}

function PreviewSheet({
  client,
  id,
  course,
  close,
}: {
  client: Client;
  id: string;
  course: string;
  close: () => void;
}) {
  const [page, go] = useState(1);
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
            {data.text || "此页尚无可读文本。"}
          </p>
        </>
      ) : (
        <p role="status">读取中…</p>
      )}
    </StudioResponsiveSheet>
  );
}

type Props = {
  owner: string;
  csrf: string;
  provider: string;
  initialCourse: string;
  onCourses: (course: string) => void;
};
export default function Exams({
  owner,
  csrf,
  provider,
  initialCourse,
  onCourses,
}: Props) {
  const client = useMemo(() => examClient(owner, csrf), [owner, csrf]);
  const [catalog, load] = useState<Catalog>();
  const [course, choose] = useState("");
  const [input, select] = useState<Inputs>({
    mode: "mock",
    courseId: "",
    sources: [],
  });
  const customRanges = useRef(
    new Map<string, { from?: number; to?: number }>(),
  );
  const [search, filter] = useState("");
  const [preview, inspect] = useState("");
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [library, showLibrary] = useState(false);
  const [history, list] = useState<BatchSummary[]>();
  const [batch, setBatch] = useState<Batch>();
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [paused, pause] = useState(false);
  const [error, fail] = useState("");
  const [reload, refresh] = useState(0);
  const [issue, setIssue] = useState<ExamError>();
  const [retryStop, setRetryStop] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [historyRefresh, refreshHistory] = useState(0);
  const [readingId, setReadingId] = useState("");
  const op = useRef({ key: "", id: "" });
  const active = useRef(0);
  const readTarget = useRef("");
  const stopTarget = useRef<Batch | null>(null);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let open = true;
    client
      .catalog()
      .then((data) => {
        if (!open) return;
        load(data);
        const requested = resolveMaterialCourseId(initialCourse, data.courses);
        const pending = client.pendingSelection();
        if (
          pending &&
          (!requested || requested === pending.input.courseId) &&
          pending.input.sources.every((s) =>
            data.materials.some(
              (m) =>
                m.courseId === pending.input.courseId &&
                m.materialVersionId === s.versionId,
            ),
          )
        ) {
          choose(pending.input.courseId);
          select(pending.input);
          op.current = { key: JSON.stringify(pending.input), id: pending.id };
          setReadingId(pending.id);
          setIssue(
            new ExamError("SOURCE_UNAVAILABLE", "file-empty-" + pending.index),
          );
          fail("resume-scan");
          return;
        }
        choose(
          requested ??
            data.courses.find((c) =>
              data.materials.some((m) => m.courseId === c.courseId),
            )?.courseId ??
            data.courses[0]?.courseId ??
            "",
        );
      })
      .catch((e) => {
        if (open) fail(errorText(e));
      });
    return () => {
      open = false;
    };
  }, [client, initialCourse, reload]);
  useEffect(() => {
    if (!course) return;
    let open = true;
    client
      .get({ courseId: course })
      .then((r) => {
        if (open) {
          list(r.list);
          setHistoryError(false);
        }
      })
      .catch(() => {
        if (open) setHistoryError(true);
      });
    return () => {
      open = false;
    };
  }, [client, course, library, batch?.state, reload, historyRefresh]);
  const run = useCallback(
    async (work: () => Promise<Batch>, background = false) => {
      const seq = ++active.current;
      fail("");
      setIssue(undefined);
      setRetryStop(false);
      setBusy(!background);
      try {
        const b = await work();
        if (active.current === seq) {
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
        if (active.current === seq) setBusy(false);
      }
    },
    [],
  );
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
    (id: string, inspectOnly = true) => {
      pause(inspectOnly);
      readTarget.current = id;
      setReadingId(id);
      stopTarget.current = null;
      return run(async () => (await client.get({ id })).batch);
    },
    [client, run],
  );
  useEffect(() => {
    if (!batch || busy || error || library) return;
    if (batch.state === "queued" && !paused) {
      const timer = setTimeout(() => action(batch, "advance", {}, true), 200);
      return () => clearTimeout(timer);
    }
    if (batch.state === "running") {
      const timer = setTimeout(
        () =>
          Date.now() - batch.attempt!.since > 150000
            ? action(batch, "recover")
            : read(batch.id, paused),
        2500,
      );
      return () => clearTimeout(timer);
    }
  }, [action, batch, busy, error, library, read, paused]);
  const step = !batch ? 1 : batch.count ? 3 : 2;
  useEffect(() => {
    if (step > 1) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
  }, [step]);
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
    setBusy(false);
    fail("");
    op.current = { key: "", id: "" };
    if (batch) {
      // A choice to skip unread pages applies only to the current analysis.
      select({
        ...batch.input,
        sources: batch.input.sources.map((source) => ({
          ...source,
          readableOnly: undefined,
        })),
      });
      choose(batch.input.courseId);
    }
  }
  function create(selection = input) {
    pause(false);
    const data = { ...selection, courseId: course };
    const key = JSON.stringify(data);
    if (op.current.key !== key) op.current = { key, id: crypto.randomUUID() };
    readTarget.current = op.current.id;
    setReadingId(op.current.id);
    const id = op.current.id;
    void run(async () => {
      const next = await client.post({ action: "create", input: data, id });
      if (client.pendingSelection()?.id === id) client.forgetSelection();
      return next;
    });
  }
  const files = catalog?.materials.filter((m) => m.courseId === course) ?? [];
  const match = files.filter((m) =>
    (m.displayName ?? m.filename)
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const selected = input.sources;
  const required = input.mode === "mock" ? "mock" : "course";
  function changeSelection(next: Inputs) {
    client.forgetSelection();
    if (issue?.reason.startsWith("file-")) {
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
      customRanges.current.set(versionId, { from, to });
      update(versionId, { allPages: true, from: 1, to: total });
    } else {
      const previous = customRanges.current.get(versionId);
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
  const working = batch && ["running", "queued"].includes(batch.state);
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
  const canAdjust = !!problem && problem[1] !== "missing" && !batch;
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
  const edit = issue && ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(issue.code);
  const missing = !!problem && !canAdjust;
  const message = problem
    ? (fileTitle
        ? "《" + fileTitle + "》"
        : "第 " + (fileIndex + 1) + " 份资料") +
      (problem[1] === "range"
        ? "超出了原文范围，请调整起始页或末页。"
        : problem[1] === "empty"
          ? "所选页没有可读文字，请换一页或在课程中完成识别。"
          : "暂时无法读取。请在课程中查看或恢复原文件。")
    : error;
  const historyContent = (limit?: number) =>
    historyError ? (
      <p role="alert">
        考试库暂时无法读取。{" "}
        <Button
          variant="outline"
          type="button"
          onClick={() => refreshHistory((n) => n + 1)}
        >
          重试
        </Button>
      </p>
    ) : (
      <History history={history?.slice(0, limit)} read={read} />
    );
  return (
    <StudioPage className="exam-space">
      <StudioMasthead
        illustration="tower"
        title="考试"
        actions={
          <Button
            variant="outline"
            type="button"
            disabled={!course || scanning}
            onClick={() => showLibrary(true)}
          >
            <FolderClock />
            考试库
          </Button>
        }
      />
      <div className="exam-steps" ref={heading} tabIndex={-1}>
        {["选择资料", "核对蓝图", "下载文件"].map((s, i) => (
          <span key={s} aria-current={i + 1 === step ? "step" : undefined}>
            <b aria-hidden>0{i + 1}</b> {s}
          </span>
        ))}
      </div>
      {error && canScan ? (
        <ScanRecovery
          key={JSON.stringify([course, selected[fileIndex]])}
          client={client}
          courseId={course}
          source={selected[fileIndex]}
          title={fileTitle ?? "所选资料"}
          restored={error === "resume-scan"}
          onBusy={(value) => {
            if (value)
              client.saveSelection(
                op.current.id,
                { ...input, courseId: course },
                fileIndex,
              );
            setScanning(value);
          }}
          adjust={adjustRange}
          resume={() => create()}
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
                if (missing) return onCourses(course);
                if (canAdjust || edit) adjustRange();
                else if (stopTarget.current) stop(stopTarget.current);
                else if (issue?.code === "NOT_FOUND") reset();
                else if (readTarget.current) void read(readTarget.current);
                else refresh((n) => n + 1);
              }}
            >
              {missing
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
          </div>
        )
      )}
      {!catalog && !error ? (
        <ContentLoading label="正在读取课程…" rows={3} />
      ) : !batch && catalog ? (
        <div
          className="exam-sheet"
          id="exam-form"
          tabIndex={-1}
          inert={scanning}
        >
          <div className="exam-row">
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
                reset();
                select({ ...input, mode, sources: [] });
              }}
            />
            <select
              aria-label="考试课程"
              value={course}
              onChange={(e) => {
                reset();
                choose(e.target.value);
                select({ ...input, sources: [] });
                filter("");
                list(undefined);
                fail("");
              }}
            >
              {catalog.courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="exam-grid exam-selection">
            <section>
              <h2>
                {input.mode === "mock" ? "选择参考模考题" : "选择课程资料"}
              </h2>
              <p>
                {input.mode === "mock"
                  ? "参考题型与分值另编新卷，试卷、答题卡与答案分开下载。"
                  : "按章生成讲义，习题和答案分别下载。"}
                可另选考纲限定范围。所选页文本将交给 {provider}
                ，长资料可能只读取节选。
              </p>
              {files.length > 4 && (
                <input
                  type="search"
                  placeholder="搜索本课程资料"
                  aria-label="搜索本课程资料"
                  value={search}
                  onChange={(e) => filter(e.target.value)}
                />
              )}
              <div className="exam-scroll">
                {match.map((m) => {
                  const id = m.materialVersionId,
                    s = selected.find((x) => x.versionId === id);
                  return (
                    <div className="exam-item" key={id}>
                      <div className="exam-row">
                        <label className="exam-check">
                          <input
                            type="checkbox"
                            checked={!!s}
                            disabled={!s && selected.length >= 12}
                            onChange={(e) =>
                              changeSelection({
                                ...input,
                                sources: e.target.checked
                                  ? [
                                      ...selected,
                                      { versionId: id, role: required },
                                    ]
                                  : selected.filter((x) => x.versionId !== id),
                              })
                            }
                          />
                          <FileTypeEmblem filename={m.filename} size="sm" />
                          <span>{m.displayName ?? m.filename}</span>
                        </label>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={(event) => {
                            previewTrigger.current = event.currentTarget;
                            inspect(id);
                          }}
                        >
                          预览
                        </Button>
                      </div>
                      {s && (
                        <div className="exam-range">
                          <select
                            aria-label="资料用途"
                            value={s.role}
                            onChange={(e) =>
                              update(id, {
                                role: e.target.value as typeof s.role,
                              })
                            }
                          >
                            {Object.entries(roles).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
                          {!s.allPages && (
                            <>
                              <input
                                type="number"
                                id={"exam-range-" + id}
                                aria-label="起始页"
                                placeholder="首页"
                                min={1}
                                max={2000}
                                value={s.from ?? ""}
                                onChange={(e) =>
                                  update(id, {
                                    from: +e.target.value || undefined,
                                  })
                                }
                              />
                              <input
                                type="number"
                                aria-label="末页"
                                placeholder="末页"
                                min={s.from ?? 1}
                                max={2000}
                                value={s.to ?? ""}
                                onChange={(e) =>
                                  update(id, {
                                    to: +e.target.value || undefined,
                                  })
                                }
                              />
                            </>
                          )}
                          <PageChoice
                            client={client}
                            courseId={course}
                            source={s}
                            choose={(total) => choosePages(s, total)}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
                {!match.length && (
                  <p>
                    {files.length
                      ? "没有匹配的资料。"
                      : "请先在课程中上传并归档资料。"}
                  </p>
                )}
              </div>
              <Button
                variant="ghost"
                type="button"
                onClick={() => onCourses(course)}
              >
                前往课程与资料
              </Button>
            </section>
            <div className="exam-actions">
              <small>
                已选 {selected.length} / 12 份 ·{" "}
                {selected.some((s) => s.role === required)
                  ? selected.every((s) => s.allPages)
                    ? "全选 " +
                      selected.reduce((n, s) => n + (s.to ?? 0), 0) +
                      " 页"
                    : selected.some((s) => s.readableOnly)
                      ? "已选择跳过未识别页"
                      : "留空使用已有文字"
                  : "至少选一份" + roles[required]}
              </small>
              <Button
                type="button"
                disabled={
                  busy ||
                  !!error ||
                  !selected.some((s) => s.role === required) ||
                  selected.some((s) => (s.from ?? 1) > (s.to ?? 2000))
                }
                onClick={() => create()}
              >
                分析范围与蓝图
              </Button>
            </div>
            <aside>
              <h2>最近的文件包</h2>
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
                    <strong>{progressLabel(batch, waiting)}</strong>
                    {batch.total > 0 && (
                      <span>
                        {" · "}
                        {batch.done} / {batch.count}{" "}
                        {batch.input.mode === "mock" ? "套" : "章"}
                        {batch.state !== "complete"
                          ? " · " + batch.progress + " / " + batch.total + " 步"
                          : ""}
                      </span>
                    )}
                  </div>
                  {waiting && !error && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => pause(false)}
                    >
                      继续生成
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
                {(working ||
                  batch.state === "failed" ||
                  batch.state === "uncertain") && (
                  <Checkpoint
                    key={batch.revision}
                    batch={batch}
                    client={client}
                  />
                )}
                {waiting && <small>继续会使用 AI，保留已保存的内容。</small>}
                {!!batch.total && batch.state !== "complete" && (
                  <progress
                    value={batch.progress}
                    max={batch.total}
                    aria-label="已完成生成步骤"
                  />
                )}
                {working && !waiting && !error && (
                  <small>
                    请保持本页打开，离开后可从考试库继续。校验失败时最多自动补一次。停止后已发出的请求仍可能消耗
                    AI 用量。
                  </small>
                )}
                {batch.state === "cancelled" && batch.attempt ? (
                  <p>
                    已停止后续生成。已发出的请求仍可能执行，查看进度不会重新发送。
                  </p>
                ) : batch.state === "uncertain" ? (
                  <p>暂时无法确认生成结果。查看进度不会重新发送资料。</p>
                ) : batch.failure && batch.state === "failed" ? (
                  <p role="alert">
                    {batch.failure === "blocked" && batch.checkpoint?.block
                      ? "本步未通过检查，已停止后续请求。可返回选材调整范围。"
                      : failure[batch.failure]}
                    {batch.missing === "chapter"
                      ? " 本章练习已保留。"
                      : batch.missing === "questions" &&
                          batch.input.mode === "notes"
                        ? " 本章正文已保留。"
                        : ""}
                    {batch.done ? " 已完成的内容可在下方下载。" : ""}
                    {batch.failure !== "source" &&
                      batch.failure !== "blocked" &&
                      " 继续会保留已保存内容，可能增加 AI 用量。"}
                  </p>
                ) : null}
              </div>
              <details>
                <summary>所选资料与范围</summary>
                <Scope batch={batch} />
                <p>{batch.plan?.topics.join(" · ")}</p>
                {batch.plan?.excluded && (
                  <p>不考范围 · {batch.plan.excluded}</p>
                )}
              </details>
              {!!batch.done && (
                <Downloads
                  key={batch.id}
                  onCourses={() => onCourses(course)}
                  client={client}
                  batch={batch}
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
          close={() => {
            inspect("");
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

function History({
  history,
  read,
}: {
  history?: BatchSummary[];
  read: (id: string) => void;
}) {
  if (!history) return <p role="status">读取中…</p>;
  if (!history.length)
    return <p>生成的文件会保存在这里，可随时回来下载或继续生成。</p>;
  return (
    <div>
      {history.map((b) => (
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
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </small>
            <small>
              {b.titles[0]}
              {b.titles.length > 1 ? " 等 " + b.titles.length + " 份" : ""}
            </small>
          </span>
          <span>
            {b.state === "failed" && b.done ? "部分完成" : states[b.state]}{" "}
            {b.count ? b.done + "/" + b.count : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
