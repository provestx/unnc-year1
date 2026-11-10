"use client";
import { useState } from "react";
import { Link2, RefreshCw, Save, X } from "lucide-react";
import { ControlIcon } from "../components/control-icon";
import { z } from "zod";
import { ownedMaterialSchema } from "@/lib/materials/display";
import { invalidatePrivateReads } from "@/lib/device-result-cache";

type Props = {
  accountId: string;
  csrfToken: string;
  taskId: string;
  version: string;
  onSaved: () => void;
};
export function TaskMaterialLink({
  accountId,
  csrfToken,
  taskId,
  version,
  onSaved,
}: Props) {
  const storageKey = `task-material-link:v1:${accountId}:${taskId}`;
  const attemptSchema = z
    .object({
      opId: z.string().uuid(),
      materialVersionId: z.string().uuid(),
      baseVersion: z.string().min(1).max(200),
    })
    .strict();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [items, setItems] = useState<z.infer<typeof ownedMaterialSchema>[]>([]),
    [selected, setSelected] = useState(""),
    [error, setError] = useState(""),
    [journalUnavailable, setJournalUnavailable] = useState(false),
    [operation, setOperation] = useState<{
      opId: string;
      materialVersionId: string;
      baseVersion: string;
    } | null>(null);
  const load = async () => {
    setOpen(true);
    setBusy(true);
    setError("");
    setJournalUnavailable(false);
    setOperation(null);
    setSelected("");
    try {
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const pending = attemptSchema.parse(JSON.parse(saved));
          setOperation(pending);
          setSelected(pending.materialVersionId);
        }
      } catch {
        // Preserve an unreadable journal: it may identify an operation whose
        // response was lost. The material list remains useful in read-only mode.
        setJournalUnavailable(true);
      }
      const response = await fetch("/api/local/v2/materials/mine", {
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "X-Workbench-Material-Course": "1",
          "X-Workbench-Material-Details": "1",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) throw Error();
      const data = z
        .object({
          contractVersion: z.literal("unnc-stage2-v1"),
          materials: ownedMaterialSchema.array().max(1000),
        })
        .strict()
        .parse(await response.json());
      setItems(data.materials);
    } catch {
      setError("本人资料暂时无法读取，请重试。");
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!selected || busy || journalUnavailable) return;
    const attempt = operation ?? {
      opId: crypto.randomUUID(),
      materialVersionId: selected,
      baseVersion: version,
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify(attempt));
    } catch {
      setError("浏览器本地缓存不可用，请关闭无痕模式后重试。");
      return;
    }
    setOperation(attempt);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/local/v2/tasks/save", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          kind: "link-material",
          opId: attempt.opId,
          pageId: taskId,
          baseVersion: attempt.baseVersion,
          materialVersionId: attempt.materialVersionId,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 409) {
        localStorage.removeItem(storageKey);
        setOperation(null);
        throw Error("CONFLICT");
      }
      if (response.status === 403 || response.status === 401) {
        throw Error("AUTH");
      }
      if (response.status === 422) {
        localStorage.removeItem(storageKey);
        setOperation(null);
        throw Error("UNAVAILABLE");
      }
      if (!response.ok) throw Error();
      const result = z
        .object({
          saved: z.literal(true),
          operationId: z.string(),
          taskId: z.string(),
          materialVersionId: z.string(),
        })
        .passthrough()
        .parse(await response.json());
      if (
        result.saved !== true ||
        result.operationId !== attempt.opId ||
        result.taskId !== taskId ||
        result.materialVersionId !== attempt.materialVersionId
      )
        throw Error();
      localStorage.removeItem(storageKey);
      setOperation(null);
      setOpen(false);
      setSelected("");
      invalidatePrivateReads(accountId, ["tasks:", "learning:"]);
      onSaved();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === "CONFLICT"
          ? "任务已变化，请刷新任务后重新选择。"
          : cause instanceof Error && cause.message === "AUTH"
            ? "账号状态无法确认，请重新登录后重试确认原操作。"
            : cause instanceof Error && cause.message === "UNAVAILABLE"
              ? "资料不可用或无权关联，请重新选择。"
              : "关联结果尚未确认，请重试以确认原操作。",
      );
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" onClick={() => void load()}>
        <ControlIcon icon={Link2} />
        关联练习资料
      </button>
    );
  return (
    <section aria-label="选择练习资料">
      <h3>关联本人资料</h3>
      <p>请选与任务对应的资料；此关联由你指定，不代表系统已核对题目或页码。</p>
      {busy && <p role="status">正在处理…</p>}
      {error && <p role="alert">{error}</p>}
      {journalUnavailable && (
        <p role="alert">
          待确认关联记录无法读取。资料列表仍可查看，但暂时不能提交新关联；请先核对任务当前关联。
        </p>
      )}
      {!busy && items.length === 0 && (
        <p>
          没有可选择的本人资料。
          <button type="button" onClick={() => void load()}>
            <ControlIcon icon={RefreshCw} />
            重试读取
          </button>
        </p>
      )}
      <label>
        选择资料
        <select
          value={selected}
          disabled={busy || !!operation}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">请选择</option>
          {items.map((item) => (
            <option key={item.materialVersionId} value={item.materialVersionId}>
              {item.displayName ?? item.filename} ·{" "}
              {item.committedAt.slice(0, 10)} ·{" "}
              {item.materialVersionId.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy || !selected || journalUnavailable}
        onClick={() => void save()}
      >
        <ControlIcon icon={operation ? RefreshCw : Save} />
        {operation ? "重试确认" : "保存关联"}
      </button>
      <button
        type="button"
        disabled={busy || !!operation}
        onClick={() => {
          setOpen(false);
          setSelected("");
          setError("");
        }}
      >
        <ControlIcon icon={X} />
        取消
      </button>
    </section>
  );
}
