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
  errorText,
  unitName,
  type Client,
  type Preview,
} from "./client";
import { Blueprint, Scope } from "./Blueprint";
import { Reader } from "./Reader";
import "./exams.css";

const states = {
  queued: "待生成",
  running: "正在生成",
  confirm: "待确认范围",
  complete: "已完成",
  failed: "需要处理",
  uncertain: "正在确认结果",
  cancelled: "已停止",
};
const roles = { mock: "参考模考题", course: "课程资料", syllabus: "考纲" };
const modes = { mock: "模拟试卷", notes: "考前讲义" };
type Catalog = Awaited<ReturnType<Client["catalog"]>>;
const failure = {
  invalid: "生成结果未通过内容或格式校验。",
  service: "本次未能生成。",
  quota: "用量已达限制，请稍后继续。",
  source: "资料发生变化，请重新选择。",
};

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
          <p>
            {data.text || "此页尚无可读文本。"}
            {data.text.length === 1500 ? "…" : ""}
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
  const [search, filter] = useState("");
  const [preview, inspect] = useState("");
  const [library, showLibrary] = useState(false);
  const [history, list] = useState<BatchSummary[]>();
  const [batch, setBatch] = useState<Batch>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [reload, refresh] = useState(0);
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
        choose(
          resolveMaterialCourseId(initialCourse, data.courses) ??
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
        if (open) list(r.list);
      })
      .catch((e) => {
        if (open) fail(errorText(e));
      });
    return () => {
      open = false;
    };
  }, [client, course, library, batch?.state, reload]);
  const run = useCallback(
    async (work: () => Promise<Batch>, background = false) => {
      const seq = ++active.current;
      fail("");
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
          fail(stopTarget.current ? "尚未确认停止，请重试。" : errorText(e));
        }
      } finally {
        if (active.current === seq) setBusy(false);
      }
    },
    [],
  );
  const action = useCallback(
    (b: Batch, action: string, params: object = {}, background = false) =>
      run(
        () =>
          client.post({ id: b.id, revision: b.revision, action, ...params }),
        background,
      ),
    [run, client],
  );
  const read = useCallback(
    (id: string) => {
      readTarget.current = id;
      stopTarget.current = null;
      return run(async () => (await client.get({ id })).batch);
    },
    [client, run],
  );
  useEffect(() => {
    if (!batch || busy || error || library) return;
    if (batch.state === "queued") {
      const timer = setTimeout(() => action(batch, "advance", {}, true), 200);
      return () => clearTimeout(timer);
    }
    if (batch.state === "running") {
      const timer = setTimeout(
        () =>
          Date.now() - batch.attempt!.since > 150000
            ? action(batch, "recover")
            : read(batch.id),
        2500,
      );
      return () => clearTimeout(timer);
    }
  }, [action, batch, busy, error, library, read]);
  const step = !batch ? 1 : batch.count ? 3 : 2;
  useEffect(() => {
    if (step > 1) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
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
    stopTarget.current = null;
    readTarget.current = "";
    active.current++;
    setBatch(undefined);
    setBusy(false);
    fail("");
    op.current = { key: "", id: "" };
    if (batch) {
      select(batch.input);
      choose(batch.input.courseId);
    }
  }
  function create() {
    const data = { ...input, courseId: course };
    const key = JSON.stringify(data);
    if (op.current.key !== key) op.current = { key, id: crypto.randomUUID() };
    readTarget.current = op.current.id;
    void run(() =>
      client.post({ action: "create", input: data, id: op.current.id }),
    );
  }
  const files = catalog?.materials.filter((m) => m.courseId === course) ?? [];
  const match = files.filter((m) =>
    (m.displayName ?? m.filename)
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const selected = input.sources;
  const required = input.mode === "mock" ? "mock" : "course";
  const update = (id: string, patch: Partial<Inputs["sources"][number]>) =>
    select({
      ...input,
      sources: selected.map((s) =>
        s.versionId === id ? { ...s, ...patch } : s,
      ),
    });
  const title = catalog?.courses.find((c) => c.courseId === course)?.name ?? "";
  const working = batch && ["running", "queued"].includes(batch.state);
  return (
    <StudioPage className="exam-space">
      <StudioMasthead
        illustration="tower"
        title="考试"
        actions={
          <Button
            variant="outline"
            type="button"
            disabled={!course}
            onClick={() => showLibrary(true)}
          >
            <FolderClock />
            考试库
          </Button>
        }
      />
      <div className="exam-steps" ref={heading} tabIndex={-1}>
        {["选择资料", "核对蓝图", "阅读与导出"].map((s, i) => (
          <span key={s} aria-current={i + 1 === step ? "step" : undefined}>
            0{i + 1}　{s}
          </span>
        ))}
      </div>
      {error && (
        <div className="exam-warning" role="alert">
          {error}{" "}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              fail("");
              if (stopTarget.current) stop(stopTarget.current);
              else if (readTarget.current) void read(readTarget.current);
              else refresh((n) => n + 1);
            }}
          >
            {stopTarget.current ? "重试" : "查看进度"}
          </Button>
        </div>
      )}
      {!catalog && !error ? (
        <ContentLoading label="正在读取课程…" rows={3} />
      ) : !batch && catalog ? (
        <div className="exam-sheet">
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
              onValueChange={(mode: Inputs["mode"]) =>
                select({ ...input, mode, sources: [] })
              }
            />
            <select
              aria-label="考试课程"
              value={course}
              onChange={(e) => {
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
          <div className="exam-grid">
            <section>
              <h2>
                {input.mode === "mock" ? "选择参考模考题" : "选择课程资料"}
              </h2>
              <p>
                {input.mode === "mock"
                  ? "提取题型与分值，另编新题。"
                  : "按章节整理概念、例题和自测。"}
                可另外勾选考纲，限定范围。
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
                              select({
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
                          onClick={() => inspect(id)}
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
                          <input
                            type="number"
                            aria-label="起始页"
                            placeholder="首页"
                            min={1}
                            max={2000}
                            value={s.from ?? ""}
                            onChange={(e) =>
                              update(id, { from: +e.target.value || undefined })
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
                              update(id, { to: +e.target.value || undefined })
                            }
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
            <aside>
              <h2>最近的考试包</h2>
              <History history={history?.slice(0, 4)} read={read} />
              <p>
                所选页的文本将交给 {provider}
                。长资料可能只读取节选，请在下一步核对。仅供自主练习，非官方试卷。
              </p>
            </aside>
          </div>
          <div className="exam-actions">
            <small>
              已选 {selected.length} / 12 份 ·{" "}
              {selected.some((s) => s.role === required)
                ? "留空表示全部页"
                : "至少选一份" + roles[required]}
            </small>
            <Button
              type="button"
              disabled={
                busy ||
                !selected.some((s) => s.role === required) ||
                selected.some((s) => (s.from ?? 1) > (s.to ?? 2000))
              }
              onClick={create}
            >
              分析范围与蓝图
            </Button>
          </div>
        </div>
      ) : batch ? (
        <div className="exam-sheet">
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
              busy={busy}
              confirm={(plan, count) =>
                action(batch, "confirm", { plan, count })
              }
            />
          ) : (
            <>
              <div className="exam-progress">
                <div className="exam-row">
                  <div role="status">
                    <strong>
                      {working
                        ? batch.plan
                          ? "正在生成第 " +
                            (batch.done + 1) +
                            (batch.input.mode === "mock" ? " 套" : " 章")
                          : "正在分析范围与蓝图"
                        : states[batch.state]}
                    </strong>
                    {batch.total > 0 && (
                      <span>
                        　完成 {batch.done} / {batch.count} · {batch.progress} /{" "}
                        {batch.total} 步
                      </span>
                    )}
                  </div>
                  {batch.state === "failed" && batch.failure !== "source" && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => action(batch, "retry")}
                    >
                      重试
                    </Button>
                  )}
                  {batch.state === "uncertain" && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => action(batch, "recover")}
                    >
                      查看进度
                    </Button>
                  )}
                  {(working ||
                    batch.state === "uncertain" ||
                    batch.state === "failed") && (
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
                {!!batch.total && (
                  <progress
                    value={batch.progress}
                    max={batch.total}
                    aria-label="已完成生成步骤"
                  />
                )}
                {working && (
                  <small>
                    保持本页打开可连续生成。离开后可从考试库继续。停止后保留已完成的内容，已发出的请求可能仍会执行。
                  </small>
                )}
                {batch.state === "uncertain" ? (
                  <p>暂时无法确认生成结果。查看进度不会重新发送资料。</p>
                ) : batch.failure && batch.state === "failed" ? (
                  <p role="alert">
                    {failure[batch.failure]} 已完成的内容会保留。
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
                <Reader
                  key={batch.id}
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
          close={() => inspect("")}
        />
      )}
      <StudioResponsiveSheet
        open={library}
        onOpenChange={showLibrary}
        title="考试库"
        description={title}
        bodyClassName="exam-space"
      >
        <History history={history} read={read} />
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
    return <p>生成后可在这里找到试卷和讲义，也可继续未完成的批次。</p>;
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
          </span>
          <span>
            {states[b.state]} {b.count ? b.done + "/" + b.count : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
