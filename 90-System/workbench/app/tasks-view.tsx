"use client";
import { useRef, useState, useEffect, useLayoutEffect } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { Data, Task } from "@/lib/workbench-types";
import { notionId, equal, patchValues } from "@/lib/tasks.mjs";
import "./tasks.css";
import type { WorkbenchLocation } from "@/hooks/use-workbench-location";
import {
  clampPage,
  taskRouteId,
  locationHref,
  locationDefaults,
} from "@/lib/workbench-state.mjs";
import { ListPagination } from "./list-pagination";
const statusName: Record<string, string> = {
  pending: "待同步",
  uncertain: "待回读确认",
  confirmed: "已确认",
  failed: "失败",
  conflict: "冲突待选择",
  snapshot: "已有快照 · 未取得编辑版本",
};
const fieldName: Record<string, string> = {
  title: "名称",
  due: "截止",
  start: "开始日期",
  courseIds: "课程",
  completed: "完成",
  type: "类型",
  optional: "参加要求",
};
type Form = {
  title: string;
  due: string;
  start: string;
  dueKind: string;
  startKind: string;
  courseId: string;
  type: string;
  optional: boolean;
};
const blank: Form = {
  title: "",
  due: "",
  start: "",
  dueKind: "date",
  startKind: "none",
  courseId: "",
  type: "事务",
  optional: false,
};
const dateInput = (v: string | null | undefined) => (v || "").replace(" ", "T");
function TaskBody({ task, enabled }: { task: Task; enabled: boolean }) {
  const [body, setBody] = useState<{
      blocks: { type: string; text: string; hasChildren: boolean }[];
      hasMore: boolean;
    } | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!enabled || !task.pageId) return;
    const c = new AbortController();
    void fetch("/api/local/tasks/body?id=" + task.pageId, { signal: c.signal })
      .then(async (r) => {
        const d = (await r.json()) as {
          error?: string;
          blocks: { type: string; text: string; hasChildren: boolean }[];
          hasMore: boolean;
        };
        if (!r.ok) throw new Error(d.error);
        setBody(d);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [task.pageId, enabled]);
  return (
    <div className="task-body">
      <p>Notion 正文只读。{!enabled && "持续连接未配置，可打开原页查看。"}</p>
      {error && <p role="alert">{error}</p>}
      {body?.blocks.map((b, i) => (
        <p key={i}>
          {b.text || `[${b.type}]`}
          {b.hasChildren && "（子内容请打开原页）"}
        </p>
      ))}
      {body?.hasMore && <p>正文超过首100个块，请打开原页阅读全文。</p>}
      {task.notion && (
        <a href={task.notion} target="_blank" rel="noreferrer">
          打开 Notion 原页
        </a>
      )}
    </div>
  );
}
export function TasksView({
  data,
  onChanged,
  course = "",
  compact = false,
  onProtectionChange,
  onConfirmLeave,
  location,
  navigate,
}: {
  data: Data;
  onChanged: () => void;
  course?: string;
  compact?: boolean;
  onProtectionChange?: (
    v: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
  onConfirmLeave?: (
    message: string,
    destructive: boolean,
    ids?: string[],
  ) => boolean;
  location: WorkbenchLocation;
  navigate: (
    patch: Partial<WorkbenchLocation>,
    replace?: boolean,
    check?: boolean,
  ) => boolean;
}) {
  const accountPreview =
      data.accountPreview === true || data.userRole === "user",
    preview =
      data.userRole === "preview" ||
      accountPreview ||
      data.previewDisabled?.includes("tasks-write") === true,
    ready = data.storageMode === "cloud" && data.taskSync?.schemaReady;
  const mode = location.tview,
    filter = location.tcourse,
    q = location.tq;
  const [show, setShow] = useState(false),
    [editing, setEditing] = useState<Task | null>(null),
    [form, setForm] = useState<Form>(blank),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [attempted, setAttempted] = useState(false);
  const autoInFlight = useRef(false),
    editorId = useRef(""),
    [initialForm, setInitialForm] = useState<Form>(blank);
  const dirty = show && !equal(form, initialForm),
    protectedEditor = show && (dirty || busy || attempted),
    editorContent = JSON.stringify(form);
  const canReadDetails = data.userRole !== "preview";
  const detail = preview
    ? null
    : data.tasks.find((t) => t.pageId === location.tdetail) || null;
  const setDetail = (t: Task | null) =>
    navigate({ tdetail: t?.pageId || "" }, false, !protectedEditor);
  function openDetail(t: Task) {
    const id = taskRouteId(t);
    if (canReadDetails && id && mayDiscardEditor())
      navigate(
        { view: "tasks", troute: id, tdetail: "" },
        false,
        !protectedEditor,
      );
  }
  const change = (patch: Partial<WorkbenchLocation>, replace = false) =>
    navigate({ ...patch, tpage: 1 }, replace, !protectedEditor);
  function mayDiscardEditor() {
    if (!show) return true;
    if (busy) {
      setError("任务正在保存或处理，已保留当前表单，请完成后再关闭或切换。");
      return false;
    }
    if (
      (dirty || attempted) &&
      !(onConfirmLeave
        ? onConfirmLeave("任务修改尚未保存。确认关闭并丢弃吗？", true, [
            editorId.current,
          ])
        : window.confirm("任务修改尚未保存。确认关闭并丢弃吗？"))
    ) {
      setError("已保留当前任务表单。请先保存，再关闭或切换任务。");
      return false;
    }
    return true;
  }
  function closeEditor() {
    if (!mayDiscardEditor()) return;
    setShow(false);
    setEditing(null);
    setForm(blank);
  }
  useEffect(() => {
    if (preview || !ready || !data.taskSync?.configured) return;
    const controller = new AbortController();
    let active = true,
      deferred = false;
    const poll = async () => {
      if (
        !active ||
        controller.signal.aborted ||
        document.visibilityState !== "visible" ||
        autoInFlight.current
      )
        return;
      if (
        document.documentElement.hasAttribute("data-workbench-revalidating")
      ) {
        deferred = true;
        return;
      }
      deferred = false;
      autoInFlight.current = true;
      try {
        const r = await fetch("/api/local/tasks/pull", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ background: true }),
          signal: controller.signal,
        });
        if (r.ok && active && !controller.signal.aborted) onChanged();
      } catch {
        /* Explicit refresh remains available after network failures. */
      } finally {
        autoInFlight.current = false;
      }
    };
    // Preserve a skipped initial/periodic pull until the same mounted account
    // is confirmed. An ordinary focus validation does not create a new pull.
    const observer = new MutationObserver(() => {
      if (
        deferred &&
        active &&
        !controller.signal.aborted &&
        !document.documentElement.hasAttribute("data-workbench-revalidating")
      )
        void poll();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-workbench-revalidating"],
    });
    const timer = setInterval(() => void poll(), 60000);
    void poll();
    return () => {
      active = false;
      observer.disconnect();
      clearInterval(timer);
      controller.abort();
    };
  }, [preview, ready, data.taskSync?.configured]); // eslint-disable-line react-hooks/exhaustive-deps
  const month = location.month || data.today.slice(0, 7),
    opId = useRef(""),
    [conflictTask, setConflictTask] = useState<Task | null>(null),
    [choices, setChoices] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    onProtectionChange?.(
      protectedEditor,
      protectedEditor ? [{ id: editorId.current, content: editorContent }] : [],
    );
  }, [protectedEditor, editorContent, onProtectionChange]);
  useEffect(() => () => onProtectionChange?.(false, []), [onProtectionChange]);
  const tasks = data.tasks.filter(
    (t) =>
      (!(course || filter) ||
        (t.courses || []).includes(course || filter) ||
        t.course === (course || filter)) &&
      t.title.toLowerCase().includes(q.toLowerCase()) &&
      (location.tshow === "all" ||
        (location.tshow === "done") === !!t.completed),
  );
  const monthTasks = tasks
      .filter((t) => t.due?.startsWith(month))
      .sort((a, b) => (a.due || "").localeCompare(b.due || "")),
    pageTasks = mode === "calendar" ? monthTasks : tasks;
  const page = clampPage(location.tpage, Math.ceil(pageTasks.length / 12)),
    paged = pageTasks.slice((page - 1) * 12, page * 12);
  useEffect(() => {
    if (location.tpage !== page) navigate({ tpage: page }, true, false);
  }, [location.tpage, page, navigate]);
  function open(t: Task | null) {
    if (!mayDiscardEditor()) return;
    editorId.current = `task-editor:${course || "global"}:${t?.pageId || t?.id || "new"}:${crypto.randomUUID()}`;
    setEditing(t);
    opId.current = crypto.randomUUID();
    const next = t
      ? {
          title: t.title,
          due: dateInput(t.due),
          start: dateInput(t.start),
          dueKind: t.due ? (t.due.length === 10 ? "date" : "time") : "none",
          startKind: t.start
            ? t.start.length === 10
              ? "date"
              : "time"
            : "none",
          courseId: t.courseIds?.[0] || "",
          type: t.type,
          optional: t.optional,
        }
      : { ...blank };
    setInitialForm(next);
    setForm(next);
    setAttempted(false);
    setError("");
    setShow(true);
  }
  async function post(route: string, body: unknown) {
    if (preview) throw new Error("此账号暂未开放任务修改与同步。");
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 25000);
    try {
      const r = await fetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const d = (await r.json()) as { error?: string; busy?: boolean };
      if (!r.ok) throw new Error(d.error || "请求失败");
      return d as { busy?: boolean };
    } finally {
      clearTimeout(timer);
    }
  }
  async function pull() {
    if (preview || !data.taskSync?.configured) return;
    setBusy(true);
    setError("");
    try {
      await post("/api/local/tasks/pull", {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取失败");
    } finally {
      setBusy(false);
      onChanged();
    }
  }
  async function sync() {
    if (preview || !data.taskSync?.configured) return;
    setBusy(true);
    setError("");
    try {
      const d = await post("/api/local/tasks/sync", {});
      if (d.busy)
        setError("另一位学习助手持有写入租约，操作保留在队列，稍后再试。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "同步失败");
    } finally {
      setBusy(false);
      onChanged();
    }
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const date = (v: string, k: string) =>
        k === "none"
          ? null
          : k === "date"
            ? v.slice(0, 10)
            : v.replace("T", " ");
      const values = {
        title: form.title,
        due: date(form.due, form.dueKind),
        start: date(form.start, form.startKind),
        courseIds:
          editing && form.courseId === (editing.courseIds?.[0] || "")
            ? editing.courseIds || []
            : form.courseId
              ? [form.courseId]
              : [],
        type: form.type,
        optional: form.optional,
      };
      const patch = editing
        ? Object.fromEntries(
            Object.entries(values).filter(
              ([k, v]) => !equal(v, editing[k as keyof Task]),
            ),
          )
        : values;
      if (editing && !Object.keys(patch).length) {
        setShow(false);
        return;
      }
      patchValues(patch, data.courses, !editing);
      if (
        !form.title.trim() ||
        (form.dueKind !== "none" && !form.due) ||
        (form.startKind !== "none" && !form.start)
      )
        throw new Error("请填写名称与所选日期");
      setAttempted(true);
      await post("/api/local/tasks/operations", {
        opId: opId.current,
        kind: editing ? "update" : "create",
        pageId: editing?.pageId,
        baseVersion: editing?.version,
        patch,
      });
      setShow(false);
      onChanged();
      if (data.taskSync?.configured) await sync();
    } catch (e) {
      setError(
        e instanceof Error && e.name === "AbortError"
          ? "响应超时；请点击重试确认，避免重复新建。"
          : e instanceof Error
            ? e.message
            : "保存失败",
      );
    } finally {
      setBusy(false);
    }
  }
  async function complete(t: Task) {
    setBusy(true);
    setError("");
    try {
      await post("/api/local/tasks/operations", {
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: t.pageId,
        baseVersion: t.version,
        patch: { completed: !t.completed },
      });
      onChanged();
      if (data.taskSync?.configured) await sync();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
      onChanged();
    }
  }
  async function retry(t: Task, selection?: Record<string, string>) {
    setBusy(true);
    setError("");
    try {
      await post("/api/local/tasks/retry", {
        opId: t.operationId,
        ...(selection
          ? { choices: selection, conflictVersion: t.conflictVersion }
          : {}),
      });
      setConflictTask(null);
      onChanged();
      if (data.taskSync?.configured) await sync();
    } catch (e) {
      setError(e instanceof Error ? e.message : "重试失败");
    } finally {
      setBusy(false);
      onChanged();
    }
  }
  const latestConflict = conflictTask
      ? data.tasks.find((t) => t.operationId === conflictTask.operationId)
      : null,
    conflictStale =
      !!conflictTask &&
      (!latestConflict ||
        latestConflict.syncStatus !== "conflict" ||
        latestConflict.conflictVersion !== conflictTask.conflictVersion);
  const canEdit = (t: Task) =>
    !t.archived &&
    !preview &&
    ready &&
    !!t.version &&
    ["confirmed", "snapshot", undefined].includes(t.syncStatus);
  function card(t: Task) {
    return (
      <article className="task-center-card" key={t.pageId || t.notion}>
        <div>
          {canReadDetails && taskRouteId(t) ? (
            <a
              className="task-center-title"
              data-task-open={taskRouteId(t)}
              href={locationHref({
                ...locationDefaults,
                view: "tasks",
                troute: taskRouteId(t),
              })}
              onClick={(event) => {
                if (
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  openDetail(t);
                }
              }}
            >
              <strong>{t.title}</strong>
            </a>
          ) : (
            <strong>{t.title}</strong>
          )}
          <span className={"task-sync-status " + (t.syncStatus || "snapshot")}>
            {statusName[t.syncStatus || "snapshot"]}
          </span>
        </div>
        <p>
          {t.due ? `${t.due} ${t.due.length === 10 ? "全天" : ""}` : "无截止"} ·{" "}
          {(t.courses || []).join(" / ") || t.course || "未关联课程"} ·{" "}
          {t.completed ? "已完成" : "未完成"}
        </p>
        {t.start && <p>开始：{t.start}</p>}
        {t.archived && (
          <p>Notion 页面已归档，待同步修改保留；请在 Notion 核对后重试。</p>
        )}
        {t.courseMapping === "missing" && (
          <small>课程关联尚未读取，读取最新后可归入课程。</small>
        )}
        {t.syncError && <p role="status">{t.syncError}</p>}
        <div className="task-card-actions">
          <Button
            variant="outline"
            size="sm"
            disabled={!canEdit(t) || busy}
            onClick={() => complete(t)}
          >
            {t.completed ? "重新打开" : "完成"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!canEdit(t) || busy}
            onClick={() => open(t)}
          >
            编辑
          </Button>
          {canReadDetails && taskRouteId(t) && (
            <Button
              size="sm"
              variant="ghost"
              data-task-open={taskRouteId(t)}
              onClick={() => openDetail(t)}
            >
              详情
            </Button>
          )}
          {!preview &&
            t.operationId &&
            ["failed", "uncertain", "pending"].includes(t.syncStatus || "") && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => retry(t)}
              >
                重试确认
              </Button>
            )}
          {!preview && t.syncStatus === "conflict" && (
            <Button
              size="sm"
              onClick={() => {
                setConflictTask(t);
                setChoices({});
                setError("");
              }}
            >
              处理冲突
            </Button>
          )}
        </div>
      </article>
    );
  }
  const first = new Date(month + "-01T12:00:00+08:00"),
    days = new Date(
      Number(month.slice(0, 4)),
      Number(month.slice(5)),
      0,
    ).getDate(),
    offset = (first.getUTCDay() + 6) % 7;
  return (
    <section className="tasks-view">
      <div className="section-heading">
        <h2>{compact ? "课程任务" : "任务中心"}</h2>
        <div className="task-card-actions">
          <Button
            variant="outline"
            disabled={preview || busy || !data.taskSync?.configured}
            onClick={pull}
          >
            读取 Notion
          </Button>
          <Button
            variant="outline"
            disabled={preview || busy || !data.taskSync?.configured}
            onClick={sync}
          >
            同步待办到 Notion
          </Button>
          <Button
            disabled={preview || busy || !ready}
            onClick={() => open(null)}
          >
            新增任务
          </Button>
        </div>
      </div>
      {!compact && !accountPreview && (
        <p>
          Notion 回读一致才显示已确认。完成和重新打开仍以 Notion 勾选 为准。
        </p>
      )}
      {!preview && !data.taskSync?.configured && (
        <p className="sync-warning">
          持续 Notion 连接尚未配置。
          {ready
            ? "新增内容可排队，已有任务需读取版本后编辑。"
            : "升级尚未完成，当前只读展示已有任务。"}{" "}
          待同步不计为完成。
        </p>
      )}
      {preview && (
        <p>
          {accountPreview
            ? "任务与已同步正文仅供查看。新增、编辑、完成与 Notion 同步在本次账号预览中暂未开放。"
            : "预览可查看任务和课程；任务写入与私人详情只对 admin 开放。"}
        </p>
      )}
      {data.taskSync?.lastError && (
        <p className="sync-warning" role="status">
          上次任务同步失败：{data.taskSync.lastError}
          。系统会退避重试，待同步内容保留。
        </p>
      )}
      {!preview && data.taskSync && (
        <p className="task-queue-summary" role="status">
          {data.taskSync.readAt
            ? "任务已读取：" +
              new Date(data.taskSync.readAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
              })
            : "尚未读取最新任务"}{" "}
          · 队列剩余 {data.taskSync.queueRemaining ?? data.taskSync.pending} 项
          · 失败 {data.taskSync.failed} 项
          {(data.taskSync.nextAttemptAt || data.taskSync.retryAt) &&
            " · 下次重试 " +
              new Date(
                (data.taskSync.nextAttemptAt || data.taskSync.retryAt)!,
              ).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
        </p>
      )}
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      <div className="task-toolbar">
        {!course && (
          <label>
            课程
            <select
              aria-label="任务课程筛选"
              value={filter}
              onChange={(e) => change({ tcourse: e.target.value })}
            >
              <option value="">全部课程</option>
              {data.courses.map((c) => (
                <option key={c.id}>{c.id}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          完成状态
          <select
            aria-label="任务完成状态"
            value={location.tshow}
            onChange={(e) => change({ tshow: e.target.value })}
          >
            <option value="open">未完成</option>
            <option value="done">已完成</option>
            <option value="all">全部任务</option>
          </select>
        </label>
        <label>
          搜索
          <input
            aria-label="任务搜索"
            value={q}
            onChange={(e) => change({ tq: e.target.value }, true)}
            placeholder="任务名称"
            maxLength={100}
          />
        </label>
        <div className="task-card-actions">
          {(["list", "board", "calendar"] as const).map((m) => (
            <Button
              key={m}
              variant={mode === m ? "default" : "outline"}
              onClick={() => change({ tview: m })}
            >
              {m === "list" ? "列表" : m === "board" ? "看板" : "日历"}
            </Button>
          ))}
        </div>
      </div>
      {mode === "list" ? (
        <div className="task-center-list">{paged.map(card)}</div>
      ) : mode === "board" ? (
        <div className="task-board">
          {[false, true].map((done) => (
            <div key={String(done)}>
              <h3>{done ? "已完成" : "未完成"}</h3>
              {paged.filter((t) => t.completed === done).map(card)}
            </div>
          ))}
        </div>
      ) : (
        <>
          <label className="task-month">
            查看月份
            <input
              type="month"
              value={month}
              onChange={(e) => {
                if (/^\d{4}-\d{2}$/.test(e.target.value))
                  change({ month: e.target.value });
              }}
            />
          </label>
          <p className="muted">
            按北京时间截止日期展示；全天与具体时间分别标明。
          </p>
          <div className="task-calendar">
            {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
              <strong key={d}>周{d}</strong>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div className="calendar-blank" key={"blank" + i} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const date = month + "-" + String(i + 1).padStart(2, "0");
              return (
                <div className="calendar-day" key={date}>
                  <strong>{i + 1}</strong>
                  {tasks
                    .filter((t) => t.due?.slice(0, 10) === date)
                    .map((t) => (
                      <button
                        className={
                          t.completed
                            ? "calendar-task completed"
                            : "calendar-task open"
                        }
                        key={t.pageId || t.notion}
                        disabled={!canReadDetails || !taskRouteId(t)}
                        data-task-open={taskRouteId(t)}
                        onClick={() => openDetail(t)}
                      >
                        <span>
                          {t.due?.length === 10 ? "全天" : t.due?.slice(11)}
                        </span>
                        {t.title}
                        <small>
                          {t.completed ? "已完成" : "未完成"} ·{" "}
                          {statusName[t.syncStatus || "snapshot"]}
                        </small>
                      </button>
                    ))}
                </div>
              );
            })}
          </div>
          <div className="task-agenda" aria-label="本月任务议程">
            {[...new Set(paged.map((t) => t.due!.slice(0, 10)))].map((date) => (
              <div className="task-agenda-day" key={date}>
                <h3>
                  {date.slice(5)} · 本页{" "}
                  {paged.filter((t) => t.due?.startsWith(date)).length} 项
                </h3>
                {paged.filter((t) => t.due?.startsWith(date)).map(card)}
              </div>
            ))}
            {!monthTasks.length && <p>本月没有匹配的截止任务。</p>}
            <ListPagination
              page={page}
              total={monthTasks.length}
              onPage={(tpage) => navigate({ tpage }, false, !protectedEditor)}
              label="任务议程分页"
            />
          </div>
          <p>
            无截止任务：{tasks.filter((t) => !t.due).length} 项（列表可查看）
          </p>
        </>
      )}
      {mode !== "calendar" && (
        <ListPagination
          page={page}
          total={tasks.length}
          onPage={(tpage) => navigate({ tpage }, false, !protectedEditor)}
          label="任务分页"
        />
      )}
      {!tasks.length && (
        <p className="empty-line">
          {(course || filter) &&
          data.tasks.some((t) => t.courseMapping === "missing")
            ? "课程关联尚未读取；当前空列表不代表课程没有任务。配置连接并读取 Notion 后再查看。"
            : accountPreview && !data.tasks.length
              ? "此账号还没有任务。任务新增与修改暂未开放。"
              : "没有匹配任务。可调整课程、完成状态或搜索条件。"}
        </p>
      )}
      {location.tdetail && !detail && (
        <p role="status">
          {accountPreview
            ? "任务详情在本次账号预览中暂未开放。"
            : preview
              ? "私人任务详情仅对 admin 开放。"
              : "此任务详情暂不可用，请重新读取任务。"}
          <Button variant="ghost" onClick={() => setDetail(null)}>
            关闭详情
          </Button>
        </p>
      )}
      <Dialog
        open={show}
        onOpenChange={(v) => {
          if (!v) closeEditor();
        }}
      >
        <DialogContent className="task-editor">
          <DialogHeader>
            <DialogTitle>{editing ? "编辑任务" : "新增任务"}</DialogTitle>
            <DialogDescription>
              截止与开始日期均为北京时间。正文在 Notion 中编辑。
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={busy || attempted}>
            <label>
              名称
              <input
                aria-label="任务名称"
                value={form.title}
                maxLength={200}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </label>
            <label>
              课程
              <select
                aria-label="任务课程"
                value={form.courseId}
                onChange={(e) => setForm({ ...form, courseId: e.target.value })}
              >
                <option value="">无课程关联</option>
                {data.courses
                  .filter((c) => c.notion && notionId(c.notion || ""))
                  .map((c) => (
                    <option key={c.id} value={notionId(c.notion || "")}>
                      {c.id} · {c.name}
                    </option>
                  ))}
              </select>
            </label>
            {(["due", "start"] as const).map((k) => {
              const kind = k === "due" ? "dueKind" : "startKind";
              return (
                <div key={k}>
                  <label>
                    {k === "due" ? "截止" : "开始日期"}
                    <select
                      aria-label={k === "due" ? "截止类型" : "开始类型"}
                      value={form[kind]}
                      onChange={(e) =>
                        setForm({ ...form, [kind]: e.target.value })
                      }
                    >
                      <option value="date">全天日期</option>
                      <option value="time">具体时间</option>
                      <option value="none">无</option>
                    </select>
                  </label>
                  {form[kind] !== "none" && (
                    <input
                      aria-label={k === "due" ? "任务截止" : "任务开始"}
                      type={form[kind] === "time" ? "datetime-local" : "date"}
                      value={
                        form[kind] === "date" ? form[k].slice(0, 10) : form[k]
                      }
                      onChange={(e) =>
                        setForm({ ...form, [k]: e.target.value })
                      }
                    />
                  )}
                </div>
              );
            })}
            <label>
              类型
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
              >
                {["作业", "考试", "活动", "事务"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.optional}
                onChange={(e) =>
                  setForm({ ...form, optional: e.target.checked })
                }
              />
              按需事项
            </label>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy} onClick={submit}>
            {busy ? "保存中…" : attempted ? "重试保存" : "保存并排队"}
          </Button>
          {attempted && <p>提交后固定本次内容，响应不明时可安全重试。</p>}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!detail}
        onOpenChange={(v) => {
          if (!v) setDetail(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail?.title}</DialogTitle>
            <DialogDescription>来自 Notion 的只读正文</DialogDescription>
          </DialogHeader>
          {detail && (
            <TaskBody
              key={detail.pageId}
              task={detail}
              enabled={!preview && !!data.taskSync?.configured}
            />
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!conflictTask}
        onOpenChange={(v) => {
          if (!v) setConflictTask(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>选择冲突字段</DialogTitle>
            <DialogDescription>
              不同字段已局部合并；下次写入前仍会检查最新版本。
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{error}</p>}
          {conflictStale && (
            <div role="status">
              <p>冲突已变化，原选择已暂停。请载入最新冲突后重新选择。</p>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (latestConflict?.syncStatus === "conflict") {
                    setConflictTask(latestConflict);
                    setChoices({});
                    setError("");
                  } else {
                    setConflictTask(null);
                    onChanged();
                  }
                }}
              >
                载入最新冲突
              </Button>
            </div>
          )}
          {Object.entries(conflictTask?.conflict || {}).map(([k, c]) => (
            <label key={k}>
              {fieldName[k]}
              <p>
                网页：{JSON.stringify(c.local)} · Notion：
                {JSON.stringify(c.remote)}
              </p>
              <select
                aria-label={"冲突 " + fieldName[k]}
                value={choices[k] || ""}
                onChange={(e) =>
                  setChoices({ ...choices, [k]: e.target.value })
                }
              >
                <option value="">请选择</option>
                <option value="local">保留网页修改</option>
                <option value="remote">保留 Notion 修改</option>
              </select>
            </label>
          ))}
          {conflictTask && !conflictTask.conflictVersion && (
            <p role="status">
              旧冲突尚无可验证版本。请关闭此窗口，先点击“同步待办到
              Notion”回读冲突，再重新选择。
            </p>
          )}
          <Button
            disabled={
              busy ||
              conflictStale ||
              !conflictTask?.conflictVersion ||
              Object.keys(conflictTask?.conflict || {}).some((k) => !choices[k])
            }
            onClick={() => {
              if (conflictTask) void retry(conflictTask, choices);
            }}
          >
            保存选择并重新比较
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
