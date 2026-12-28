"use client";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { RefreshCw, RotateCcw, Save, Wrench } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { ActionPendingLabel } from "@/components/action-control";
import { beginPending } from "@/hooks/use-action-pending";
import { actionPendingProps } from "@/lib/action-feedback";
import { readSharedCourseCatalog } from "@/lib/materials/course-catalog-read";
import { RangeAcceptance } from "./range-acceptance";
import { OwnerDispatchCutover } from "./owner-dispatch-cutover";

const maintenanceSchema = z.object({
  enabled: z.boolean(),
  message: z.string().max(300),
  retryAfter: z.number().int().min(1).max(86400),
  estimatedRestoreAt: z.string().min(1).max(100).default("稍后"),
});
type Maintenance = z.infer<typeof maintenanceSchema>;
export function SiteMaintenance({
  canManage,
  courses,
  courseScope,
  canBypass,
  recovery = false,
  csrfToken,
  showControls,
  onBlocked,
}: {
  courseScope?: { accountId: string; grantRevision: string };
  canManage: boolean;
  courses?: readonly { courseId: string; name: string }[];
  canBypass: boolean;
  recovery?: boolean;
  csrfToken: string;
  showControls: boolean;
  onBlocked: (blocked: boolean) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const [catalog, setCatalog] = useState<
    readonly { name: string; courseId: string }[]
  >([]);
  const accountId = courseScope?.accountId,
    grantRevision = courseScope?.grantRevision;
  useEffect(() => {
    if (
      !canManage ||
      !showControls ||
      !advanced ||
      !accountId ||
      !grantRevision ||
      !csrfToken ||
      courses?.length
    )
      return;
    const controller = new AbortController();
    void readSharedCourseCatalog(
      { accountId, grantRevision, csrfToken },
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((value) => {
        if (!controller.signal.aborted)
          setCatalog(
            z
              .object({
                courses: z.array(
                  z.object({ courseId: z.string().uuid(), name: z.string() }),
                ),
              })
              .parse(value).courses,
          );
      })
      .catch(() => {
        /* Manual course ID remains available. */
      });
    return () => controller.abort();
  }, [
    canManage,
    showControls,
    advanced,
    accountId,
    grantRevision,
    csrfToken,
    courses?.length,
  ]);
  const [value, setValue] = useState<Maintenance | null>(null);
  const [message, setMessage] = useState("");
  const [estimatedRestoreAt, setEstimatedRestoreAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  const read = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch("/api/public/maintenance", {
      cache: "no-store",
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("暂时无法读取维护状态，请重试。");
    return maintenanceSchema.parse(await response.json());
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const accept = (current: Maintenance) => {
      setValue(current);
      setMessage(current.message);
      setEstimatedRestoreAt(current.estimatedRestoreAt);
    };
    void read(controller.signal)
      .then(accept)
      .catch(() => {});
    const received = () => {
      // The API header already confirms maintenance. Keep drafts mounted even
      // if the follow-up public status request is temporarily unavailable.
      setValue((current) => ({
        enabled: true,
        message: current?.message ?? "",
        retryAfter: current?.retryAfter ?? 60,
        estimatedRestoreAt: current?.estimatedRestoreAt ?? "稍后",
      }));
      void read(controller.signal)
        .then(setValue)
        .catch(() => {});
    };
    window.addEventListener("workbench-maintenance", received);
    return () => {
      controller.abort();
      window.removeEventListener("workbench-maintenance", received);
    };
  }, [read]);
  const blocked = value?.enabled === true && !canBypass;
  useEffect(() => {
    if (blocked) document.documentElement.dataset.workbenchMaintenance = "true";
    else delete document.documentElement.dataset.workbenchMaintenance;
    onBlocked(blocked);
    return () => {
      delete document.documentElement.dataset.workbenchMaintenance;
      onBlocked(false);
    };
  }, [blocked, onBlocked]);
  useEffect(() => {
    if (!blocked || busy) return;
    let timer = 0;
    const controller = new AbortController();
    const poll = async () => {
      clearTimeout(timer);
      if (document.hidden || controller.signal.aborted) return;
      try {
        const result = await read(
          AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        );
        if (!controller.signal.aborted) {
          setValue(result);
          setError("");
        }
      } catch {}
      if (!controller.signal.aborted) schedule();
    };
    function schedule() {
      clearTimeout(timer);
      timer = window.setTimeout(
        () => void poll(),
        (value?.retryAfter ?? 60) * 1000,
      );
    }
    schedule();
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [blocked, busy, read, value?.retryAfter]);
  useLayoutEffect(() => {
    const node = showControls
      ? document.getElementById("admin-maintenance-host")
      : null;
    if (node === controlsHost) return;
    let active = true;
    queueMicrotask(() => {
      if (active) setControlsHost(node);
    });
    return () => {
      active = false;
    };
  });
  async function refresh() {
    beginPending(() => setBusy(true));
    try {
      const current = await read();
      setValue(current);
      setMessage(current.message);
      setEstimatedRestoreAt(current.estimatedRestoreAt);
      setError("");
    } catch {
      setError("暂时无法读取维护状态，请重试。");
    } finally {
      setBusy(false);
    }
  }
  async function update(enabled: boolean) {
    if (!value || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/local/v2/admin/maintenance", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          enabled,
          message: message.trim(),
          retryAfter: value.retryAfter,
          estimatedRestoreAt: estimatedRestoreAt.trim() || "稍后",
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("维护设置未确认，请刷新状态后重试。");
      const current = maintenanceSchema.parse(await response.json());
      if (
        current.enabled !== enabled ||
        current.retryAfter !== value.retryAfter ||
        current.message !== message.trim() ||
        current.estimatedRestoreAt !== (estimatedRestoreAt.trim() || "稍后")
      )
        throw new Error("维护设置未确认，请刷新状态后重试。");
      setValue(current);
      setMessage(current.message);
      setEstimatedRestoreAt(current.estimatedRestoreAt);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "维护设置未确认，请刷新状态后重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  if (blocked)
    return createPortal(
      <div
        id="workbench-maintenance"
        className="pointer-events-auto fixed inset-0 z-[200] flex items-center justify-center bg-background p-6"
        role="alert"
        aria-label="网站维护中"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <style>{`body > :not(#workbench-maintenance), body > :not(#workbench-maintenance) * { visibility: hidden !important; pointer-events: none !important; }`}</style>
        <section className="max-w-lg space-y-4">
          <h1>网站正在升级，预计{value.estimatedRestoreAt}恢复</h1>
          {value.message && <p>{value.message}</p>}
          <p>
            未保存的内容保留在当前页面。请不要刷新或关闭页面；页面会自动检查恢复状态。
          </p>
          {error && <p>{error}</p>}
          <Button disabled={busy} onClick={() => void refresh()}>
            <ControlIcon icon={RefreshCw} />
            {busy ? "正在检查…" : "检查是否恢复"}
          </Button>
        </section>
      </div>,
      document.body,
    );
  if (!canManage || !showControls) return null;
  const form = (
    <section className="settings-card" aria-label="维护设置">
      <h2>网站维护</h2>
      {!recovery && (
        <details onToggle={(event) => setAdvanced(event.currentTarget.open)}>
          <summary>高级发布工具</summary>
          {value?.enabled && <OwnerDispatchCutover csrfToken={csrfToken} />}
          <RangeAcceptance courses={courses?.length ? courses : catalog} />
        </details>
      )}
      {recovery && (
        <p>恢复管理：此入口用于故障恢复，日常学习请登录本人账号。</p>
      )}
      <p>网站维护模式（仅管理员可访问）。关闭后对所有用户开放。</p>
      <p role="status">
        {value
          ? value.enabled
            ? "维护已开启"
            : "网站正常开放"
          : "维护状态待确认"}
      </p>
      <label className="block">
        预计恢复时间
        <input
          className="settings-field"
          maxLength={100}
          value={estimatedRestoreAt}
          placeholder="例如：今晚 22:00 或稍后"
          disabled={!value || busy}
          onChange={(event) => setEstimatedRestoreAt(event.target.value)}
        />
      </label>
      <label className="block">
        维护说明（可选）
        <textarea
          className="settings-field"
          rows={3}
          maxLength={300}
          value={message}
          disabled={!value || busy}
          onChange={(event) => setMessage(event.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!value || busy}
          onClick={() => value && void update(!value.enabled)}
        >
          <ControlIcon icon={value?.enabled ? RotateCcw : Wrench} />
          {busy
            ? "正在确认…"
            : value?.enabled
              ? "结束维护，恢复使用"
              : "开启维护"}
        </Button>
        <Button
          variant="outline"
          disabled={!value || busy}
          onClick={() => value && void update(value.enabled)}
        >
          <ControlIcon icon={Save} />
          保存维护说明
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          {...actionPendingProps(busy)}
          onClick={() => void refresh()}
        >
          <ControlIcon icon={RefreshCw} />
          <ActionPendingLabel pending={busy} pendingLabel="正在刷新…">
            刷新维护状态
          </ActionPendingLabel>
        </Button>
      </div>
    </section>
  );
  return controlsHost ? createPortal(form, controlsHost) : null;
}
