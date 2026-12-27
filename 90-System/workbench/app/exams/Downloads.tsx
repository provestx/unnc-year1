import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Download, FileArchive, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FileTypeEmblem } from "@/components/ui/studio";
import type { Batch, Reading } from "../../lib/exams/contract";
import { type Client, ExamError } from "./client";
import { DocumentPage } from "./Reader";
import { editions, number, readFile, type FileEntry } from "./files";
import type { PreparedFile } from "./archive";
import {
  checkDelivery,
  checkReading,
  EditionChanged,
  version,
} from "./quality";

type Single = { kind: "preview" | "pdf"; entry: FileEntry };
type Pack = { kind: "zip"; files: FileEntry[] };
type Action = Single | Pack;
type Progress = { message: string; start: number; changed: number };
type Failure = { message: string; action?: Action; source?: boolean };
const delivered = "文件已交给浏览器，请在下载列表查看。";

function Timer({ progress }: { progress: Progress }) {
  const [now, tick] = useState(progress.start);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = (t: number) => Math.max(0, Math.floor((now - t) / 1000));
  return (
    <small aria-live="off">
      已等待 {seconds(progress.start)} 秒 · 上次进展 {seconds(progress.changed)}{" "}
      秒前
    </small>
  );
}

// Packaging and reading a single file have separate abort signals. Neither
// can cancel the other, and late results may not replace a newer selection.
function useTransfer(client: Client, batch: Batch) {
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress>();
  const [error, fail] = useState<Failure>();
  const [receipt, setReceipt] = useState("");
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [client],
  );
  function clear() {
    fail(undefined);
    setReceipt("");
  }
  function cancel(message: string) {
    active.current?.abort();
    active.current = null;
    setProgress(undefined);
    setReceipt(message);
  }
  async function run(
    action: Action,
    work: (signal: AbortSignal, report: (s: string) => void) => Promise<void>,
  ) {
    if (active.current) return;
    clear();
    const request = new AbortController();
    const start = Date.now();
    active.current = request;
    function report(message: string) {
      if (!request.signal.aborted)
        setProgress({ message, start, changed: Date.now() });
    }
    report(
      action.kind === "zip"
        ? "正在准备文件…"
        : "正在读取" + action.entry.label + "…",
    );
    try {
      await work(request.signal, report);
      if (!request.signal.aborted && action.kind !== "preview")
        setReceipt(delivered);
    } catch (e) {
      if (request.signal.aborted) return;
      if (e instanceof EditionChanged) fail({ message: e.message });
      else if (e instanceof ExamError && e.code === "SOURCE_UNAVAILABLE") {
        const match = e.reason.match(/^file-\w+-(\d+)$/);
        const name = match && batch.sources[+match[1]]?.title;
        fail({
          message:
            (name ? "《" + name + "》" : "所选资料") +
            "已变更或撤回，请先查看原文件。",
          source: true,
        });
      } else if (
        e instanceof ExamError &&
        ["AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND", "UNSAFE_OUTPUT"].includes(
          e.code,
        )
      ) {
        fail({ message: e.message });
      } else {
        fail({
          message:
            action.kind === "zip"
              ? "文件没有打包完成。可以重试，也可以逐份下载。"
              : action.kind === "preview"
                ? "暂时无法打开预览。"
                : "下载未完成，请重试。",
          action,
        });
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        setProgress(undefined);
      }
    }
  }
  return { run, progress, receipt, error, clear, cancel };
}

export function Downloads({
  client,
  batch,
  course,
  onCourses,
}: {
  client: Client;
  batch: Batch;
  course: string;
  onCourses: () => void;
}) {
  const mock = batch.input.mode === "mock";
  const [book, choose] = useState(1);
  const [answers, include] = useState(false);
  const [currentOnly, limit] = useState(false);
  const [opened, show] = useState<{
    entry: FileEntry;
    reading: Reading;
    edition?: string;
    finalRevision?: string;
  }>();
  // Keep previews of finished books while another book is generated.
  // Hide them if the selected book itself is withdrawn or replaced.
  const preview =
    opened &&
    opened.entry.book <= batch.done &&
    opened.edition === version(batch, opened.entry.book) &&
    (!opened.finalRevision || opened.finalRevision === batch.revision) &&
    (opened.entry.part !== "index" || opened.entry.book === batch.done)
      ? opened
      : undefined;
  const single = useTransfer(client, batch);
  const pack = useTransfer(client, batch);
  const top = useRef<HTMLDivElement>(null);
  // This cache lives only for the current revision on this screen. The
  // server must still allow the read and final hand-off on every attempt.
  const { prepared } = useMemo(
    () => ({
      client,
      revision: batch.revision,
      prepared: new Map<string, PreparedFile>(),
    }),
    [client, batch.revision],
  );
  const [cached, setCached] = useState<{ revision: string; paths: string[] }>();
  const ready = cached?.revision === batch.revision ? cached.paths : [];
  const files = editions(batch);
  const index = files.find((f) => f.part === "index");
  const visible = files.filter((f) => f.book === book && f.part !== "index");
  const full = currentOnly ? visible : files;
  const practice = full.filter((f) => !f.solution);
  const busy = !!single.progress;
  const packing = !!pack.progress;
  const unit = mock ? "套" : "章";
  const groupName = (i: number) =>
    mock
      ? "模拟卷 " + number(i)
      : "第 " + number(i) + " 章 · " + batch.plan!.topics[i - 1];
  const label = (entries: FileEntry[]) =>
    [...new Set(entries.map((f) => f.label))].join("、");
  function changeBook(i: number) {
    choose(i);
    include(false);
    single.clear();
    if (currentOnly) pack.clear();
  }
  function restoreFocus() {
    if (!preview) return;
    const id = "exam-preview-" + preview.entry.part;
    show(undefined);
    single.clear();
    requestAnimationFrame(() => {
      const target = document.getElementById(id) ?? top.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
  }
  function run(action: Action) {
    if (action.kind === "zip") {
      return pack.run(action, async (signal, report) => {
        const { downloadArchive } = await import("./archive");
        signal.throwIfAborted();
        await downloadArchive(
          client,
          batch,
          course,
          action.files,
          signal,
          (i, phase = "正在读取") =>
            report(
              phase +
                " " +
                (i + 1) +
                " / " +
                action.files.length +
                " · " +
                action.files[i].label,
            ),
          {
            prepared,
            ready: () =>
              setCached({
                revision: batch.revision,
                paths: [...prepared.keys()],
              }),
          },
        );
      });
    }
    return single.run(action, async (signal, report) => {
      const { entry } = action;
      const reading = await readFile(client, batch.id, entry, signal);
      signal.throwIfAborted();
      checkReading(batch, entry.book, reading);
      if (action.kind === "preview") {
        show({
          entry,
          reading,
          edition: version(batch, entry.book),
          finalRevision:
            batch.state === "complete" ? batch.revision : undefined,
        });
        requestAnimationFrame(() => {
          top.current?.focus({ preventScroll: true });
          top.current?.scrollIntoView({ block: "start" });
        });
        return;
      }
      const { makePdf, saveFile } = await import("./pdf");
      signal.throwIfAborted();
      report("正在排版" + entry.label + "…");
      const rendered =
        prepared.get(entry.path) ??
        (await makePdf({
          batch,
          course,
          book: entry.book,
          part: entry.part,
          reading,
        }));
      signal.throwIfAborted();
      const { batch: latest } = await client.get({ id: batch.id }, signal);
      signal.throwIfAborted();
      checkDelivery(batch, latest, entry.book);
      saveFile(rendered.file, rendered.name, "pdf");
    });
  }

  function row(entry: FileEntry) {
    return (
      <div className="exam-file" key={entry.part}>
        <div className="exam-file-name">
          <FileTypeEmblem filename="document.pdf" size="sm" />
          <span>
            {entry.label}
            {ready.includes(entry.path) && <small> · 已就绪</small>}
          </span>
        </div>
        <Button
          type="button"
          disabled={busy}
          variant="ghost"
          aria-label={"预览" + entry.label}
          id={"exam-preview-" + entry.part}
          onClick={() => run({ kind: "preview", entry })}
        >
          预览
        </Button>
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          aria-label={"下载" + entry.label + " PDF"}
          onClick={() => run({ kind: "pdf", entry })}
        >
          <Download />
          下载
        </Button>
      </div>
    );
  }

  function notice(task: ReturnType<typeof useTransfer>) {
    const { progress, error, receipt } = task;
    if (progress)
      return (
        <div className="exam-row exam-file-notice">
          <div>
            <span role="status">{progress.message}</span>
            <Timer progress={progress} />
            {task === pack && (
              <small>
                请保持本页打开，可先预览或单独下载。取消后会保留本页已排版文件。
              </small>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              task.cancel(
                task === pack
                  ? "已取消打包。可查看已就绪的文件，或重新打包。"
                  : "已取消。",
              )
            }
          >
            {task === pack ? "取消打包" : "取消读取"}
          </Button>
        </div>
      );
    if (error)
      return (
        <div role="alert" className="exam-row exam-file-notice">
          {error.message}
          {error.source ? (
            <Button type="button" variant="outline" onClick={onCourses}>
              查看课程资料
            </Button>
          ) : error.action ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => run(error.action!)}
            >
              {error.action.kind === "preview" ? "重试预览" : "重试下载"}
            </Button>
          ) : null}
        </div>
      );
    return receipt ? (
      <p className="exam-file-notice" role="status">
        {receipt}
      </p>
    ) : null;
  }

  const notices = (
    <>
      {notice(pack)}
      {notice(single)}
    </>
  );
  return (
    <div
      className="exam-downloads"
      ref={top}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && preview) {
          e.stopPropagation();
          restoreFocus();
        }
      }}
    >
      {preview ? (
        <>
          <div className="exam-row exam-file-tools">
            <Button type="button" variant="ghost" onClick={restoreFocus}>
              <ArrowLeft />
              返回文件
            </Button>
            <div className="exam-row">
              <Button
                type="button"
                variant="outline"
                onClick={() => window.print()}
              >
                <Printer />
                打印
              </Button>
              <Button
                type="button"
                disabled={busy}
                variant={batch.state === "complete" ? "default" : "outline"}
                onClick={() => run({ kind: "pdf", entry: preview.entry })}
              >
                <Download />
                下载 PDF
              </Button>
            </div>
          </div>
          {notices}
          <article className="exam-document">
            <DocumentPage
              batch={batch}
              course={course}
              reading={preview.reading}
              part={preview.entry.part}
              book={preview.entry.book}
            />
          </article>
        </>
      ) : (
        <>
          <div className="exam-row exam-pack">
            <div>
              <h2>{mock ? "先做题" : "先看讲义"}</h2>
              <small>{label(practice)} · 不含分步答案</small>
            </div>
            <div className="exam-row exam-pack-actions">
              {batch.done > 1 && (
                <select
                  aria-label="打包范围"
                  value={currentOnly ? "one" : "all"}
                  disabled={packing}
                  onChange={(e) => {
                    limit(e.target.value === "one");
                    pack.clear();
                  }}
                >
                  <option value="all">
                    全部 {batch.done} {unit}
                  </option>
                  <option value="one">
                    第 {book} {unit}
                  </option>
                </select>
              )}
              <Button
                type="button"
                variant={batch.state === "complete" ? "default" : "outline"}
                disabled={packing}
                onClick={() => run({ kind: "zip", files: practice })}
              >
                <FileArchive />
                {mock ? "下载空白练习" : "下载讲义与练习"} ZIP ·{" "}
                {practice.length} 份
              </Button>
            </div>
          </div>
          {notices}
          <div className="exam-file-grid">
            <nav aria-label={mock ? "模拟卷目录" : "讲义目录"}>
              <select
                aria-label="文件目录"
                value={book}
                onChange={(e) => changeBook(+e.target.value)}
                disabled={busy}
              >
                {Array.from({ length: batch.done }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {groupName(i + 1)}
                  </option>
                ))}
              </select>
              {Array.from({ length: batch.done }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-current={book === i + 1 ? "true" : undefined}
                  onClick={() => changeBook(i + 1)}
                  disabled={busy}
                >
                  {groupName(i + 1)}
                </button>
              ))}
            </nav>
            <div>
              {mock && version(batch, book) && (
                <small>
                  第 {book} 套 · 版本 {version(batch, book)?.slice(0, 10)}
                  　练习和答案请使用同一版本。
                </small>
              )}
              {visible.filter((f) => !f.solution).map(row)}
              {mock &&
                batch.formulaBooks &&
                !batch.formulaBooks.includes(book) && (
                  <small>本卷未附独立公式表。</small>
                )}
              {index && (
                <>
                  <h3>全章总览</h3>
                  {row(index)}
                </>
              )}
              <Button
                type="button"
                variant="ghost"
                className="exam-reveal"
                aria-expanded={answers}
                aria-controls="exam-solutions"
                onClick={() => include(!answers)}
              >
                {answers ? "收起" : "展开"}答案与复盘
              </Button>
              <div id="exam-solutions" hidden={!answers}>
                {visible.filter((f) => f.solution).map(row)}
                <p>
                  完整版包含以上练习文件和
                  {label(full.filter((f) => f.solution))}。
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={packing}
                  onClick={() => run({ kind: "zip", files: full })}
                >
                  <FileArchive />
                  下载含答案完整版 ZIP · {full.length} 份
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
