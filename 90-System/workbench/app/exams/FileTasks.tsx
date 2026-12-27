import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Batch, Reading } from "../../lib/exams/contract";
import { EditionChanged, checkReading } from "./quality";
import { ExamError, type Client } from "./client";
import { readFile, type FileEntry } from "./files";
import type { LayoutCache, Phase } from "./archive";

type Action =
  | { kind: "preview" | "pdf"; entry: FileEntry }
  | { kind: "zip"; files: FileEntry[] };
const key = (a: Action) => (a.kind === "zip" ? "zip" : a.kind + a.entry.path);
type Job = {
  version: string;
  action: Action;
  phase: Phase;
  index: number;
  start: number;
  updated: number;
  elapsed: Record<Phase, number>;
  reused: number;
  done?: boolean;
  error?: string;
  source?: boolean;
  retry?: boolean;
  cancelled?: boolean;
};

function describe(e: unknown, batch: Batch, action: Action) {
  if (e instanceof EditionChanged) return { error: e.message };
  if (e instanceof ExamError && e.code === "REVISION_CONFLICT")
    return { error: new EditionChanged().message };
  if (e instanceof ExamError && e.code === "SOURCE_UNAVAILABLE") {
    const match = e.reason.match(/^file-\w+-(\d+)$/);
    const name = match && batch.sources[+match[1]]?.title;
    return {
      error:
        (name ? "《" + name + "》" : "所选资料") +
        "已变更或撤回，请先查看原文件。",
      source: true,
    };
  }
  if (e instanceof ExamError && e.code === "UNSAFE_OUTPUT")
    return { error: "本卷需要重新核对，请从考试库重新打开。" };
  if (
    e instanceof ExamError &&
    ["AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND"].includes(e.code)
  )
    return { error: e.message };
  return {
    error:
      action.kind === "zip"
        ? "文件没有打包完成，已排版的文件会保留。"
        : action.kind === "preview"
          ? "暂时无法打开预览。"
          : "下载未完成。",
    retry: true,
  };
}

function Notice({
  job,
  onCancel,
  onRetry,
  onCourses,
}: {
  job: Job;
  onCancel: (id: string) => void;
  onRetry: (action: Action) => void;
  onCourses: () => void;
}) {
  const { action, done, updated, elapsed, index, reused, phase } = job;
  const [now, tick] = useState(() => performance.now());
  useEffect(() => {
    if (done) return;
    const interval = setInterval(() => tick(performance.now()), 1000);
    return () => clearInterval(interval);
  }, [done]);
  const zip = action.kind === "zip";
  const title = zip
    ? action.files.some((f) => f.solution)
      ? "含答案版"
      : "练习版"
    : (action.kind === "preview" ? "预览" : "下载") + action.entry.label;
  const entry = zip ? action.files[index] : action.entry;
  const label = entry
    ? "正在" +
      phase +
      (zip
        ? " " + (index + 1) + " / " + action.files.length + " · " + entry.label
        : "")
    : "正在核对文件版本";
  const seconds = (ms: number) => Math.max(0, Math.floor(ms / 1000));
  return (
    <div className="exam-row exam-file-notice">
      <div>
        <span role={job.error ? "alert" : "status"}>
          {title} ·{" "}
          {job.error ??
            (job.cancelled
              ? zip
                ? "已取消打包，已排版的文件会保留。"
                : "已取消。"
              : done
                ? "文件已交给浏览器，请在下载列表查看。"
                : label)}
        </span>
        {!done && (
          <div>
            已等待 {seconds(now - job.start)} 秒 · 上次进展在{" "}
            {seconds(now - updated)} 秒前
          </div>
        )}
        {!done && zip && (
          <small>
            请保持本页打开，可先预览或单独下载。取消后会保留本页已排版文件。
          </small>
        )}
        {done && action.kind !== "preview" && (
          <div>
            读取 {(elapsed.读取 / 1000).toFixed(2)} 秒 · 排版{" "}
            {(elapsed.排版 / 1000).toFixed(2)} 秒
            {zip && " · 打包 " + (elapsed.打包 / 1000).toFixed(2) + " 秒"}
            {reused > 0 && " · 复用 " + reused + " 份"}
          </div>
        )}
      </div>
      {!done && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => onCancel(key(action))}
        >
          {zip ? "取消打包" : "取消" + title}
        </Button>
      )}
      {job.source && (
        <Button type="button" variant="outline" onClick={onCourses}>
          查看课程资料
        </Button>
      )}
      {job.retry && (
        <Button type="button" variant="outline" onClick={() => onRetry(action)}>
          {job.cancelled && zip
            ? "继续打包"
            : action.kind === "preview"
              ? "重试预览"
              : "重试下载"}
        </Button>
      )}
    </div>
  );
}

export function useFileTasks(
  client: Client,
  batch: Batch,
  course: string,
  onCourses: () => void,
  preview: (entry: FileEntry, reading: Reading) => void,
) {
  const version =
    batch.state === "complete"
      ? batch.revision
      : (batch.blueprintVersion ?? batch.revision);
  function layoutVersion(entry: FileEntry) {
    return entry.part === "index" || batch.state === "complete"
      ? batch.revision
      : version;
  }
  const cache = useRef<LayoutCache>(new Map());
  const active = useRef(new Map<string, AbortController>());
  const [jobs, set] = useState<Record<string, Job>>({});
  const [ready, mark] = useState<Record<string, string>>({});
  useEffect(() => {
    const requests = active.current;
    const layouts = cache.current;
    return () => {
      requests.forEach((r) => r.abort());
      requests.clear();
      layouts.clear();
    };
  }, [client, batch.id, version, course]);

  function cancel(id: string) {
    active.current.get(id)?.abort();
    active.current.delete(id);
    set((old) => ({
      ...old,
      [id]: { ...old[id], cancelled: true, done: true, retry: true },
    }));
  }

  async function run(action: Action) {
    const id = key(action);
    if (active.current.has(id)) return;
    if (action.kind === "preview") {
      for (const other of active.current.keys())
        if (other.startsWith("preview")) cancel(other);
    }
    const request = new AbortController();
    active.current.set(id, request);
    const { signal } = request;
    const start = performance.now();
    let job: Job = {
      action,
      version,
      start,
      updated: start,
      phase: "读取",
      index: 0,
      elapsed: { 读取: 0, 排版: 0, 打包: 0 },
      reused: 0,
    };
    function update(changes: Partial<Job>) {
      if (signal.aborted) return;
      const updated = performance.now();
      job = {
        ...job,
        ...changes,
        updated,
        elapsed: {
          ...job.elapsed,
          [job.phase]: job.elapsed[job.phase] + updated - job.updated,
        },
      };
      const next = job;
      set((old) => ({ ...old, [id]: next }));
    }
    // Keep concurrent progress, the latest archive and one recent single file.
    set((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([k, t]) => k === "zip" || !t.done),
      ),
    );
    update({});
    try {
      if (action.kind === "preview") {
        const reading = await readFile(client, batch, action.entry, signal);
        signal.throwIfAborted();
        checkReading(batch, action.entry.book, reading);
        preview(action.entry, reading);
        set((old) =>
          Object.fromEntries(Object.entries(old).filter(([k]) => k !== id)),
        );
      } else {
        const files = action.kind === "zip" ? action.files : [action.entry];
        const { deliver } = await import("./archive");
        signal.throwIfAborted();
        await deliver(
          client,
          batch,
          course,
          files,
          action.kind === "zip",
          cache.current,
          signal,
          (phase, index, reused) => {
            if (reused !== undefined && !signal.aborted)
              mark((old) => ({
                ...old,
                [files[index].path]: layoutVersion(files[index]),
              }));
            update({ phase, index, reused: job.reused + (reused ? 1 : 0) });
          },
        );
        update({ done: true });
      }
    } catch (e) {
      if (!signal.aborted)
        update({ ...describe(e, batch, action), done: true });
    } finally {
      if (active.current.get(id) === request) active.current.delete(id);
    }
  }
  const busy = (a: Action) =>
    jobs[key(a)]?.version === version && !jobs[key(a)].done;
  const notice = Object.entries(jobs)
    .filter(([, job]) => job.version === version)
    .map(([id, job]) => (
      <Notice
        key={id}
        job={job}
        onCancel={cancel}
        onRetry={run}
        onCourses={onCourses}
      />
    ));
  return {
    busy,
    run,
    notice,
    isReady: (entry: FileEntry) => ready[entry.path] === layoutVersion(entry),
  };
}
