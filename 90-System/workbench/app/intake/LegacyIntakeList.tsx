"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useRetainedState } from "../../hooks/use-retained-state";
import {
  canContinueLegacyIntake,
  canCancelLegacyIntake,
  legacyCapacityReason,
} from "../../lib/intake/legacy-actions";
import type { IntakeClient } from "../../lib/intake/client";
import type {
  IntakeMetadata,
  LegacyIntakePage,
} from "../../lib/stage2-contracts";

const states: Record<IntakeMetadata["state"], string> = {
  staged: "等待读取",
  validating: "校验中",
  parsing: "读取中",
  awaiting_confirmation: "待核对",
  committed: "已归档",
  failed: "处理失败",
  cancelled: "已取消",
  reclaim_pending: "等待回收",
  reclaimed: "已回收",
};
const modelStates = {
  queued: "等待识别",
  running: "识别中",
  complete: "识别完成",
  failed: "识别失败",
  unknown: "识别结果待确认",
  cancelled: "识别已取消",
};
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

export function LegacyIntakeList({
  client,
  isBlocked,
  privacyAttributes,
  onReview,
  pending = false,
  onCancel,
  cancelling = false,
  pendingCancelId,
}: {
  client: IntakeClient;
  isBlocked: () => boolean;
  privacyAttributes: readonly string[];
  pending?: boolean;
  onCancel?: (id: string, onChanged: () => void) => void;
  cancelling?: boolean;
  pendingCancelId?: string;
  onReview?: (
    item: IntakeMetadata,
    entry: HTMLButtonElement,
    reconcile: () => void,
  ) => void;
}) {
  const [page, setPage, beginPageRead] =
    useRetainedState<LegacyIntakePage | null>(
      pending ? "queue:pending" : "queue:review",
      null,
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<IntakeMetadata | null>(null);
  const [detailError, setDetailError] = useState("");
  const generation = useRef(0),
    reading = useRef(false);
  const loadLatestRef = useRef<((more?: boolean) => Promise<void>) | null>(
    null,
  );
  useEffect(() => {
    const stop = () => {
      generation.current++;
      reading.current = false;
    };
    const invalidate = () => {
      stop();
      setPage(null);
      setSelected(null);
      setDetail(null);
      setError("");
      setDetailError("");
      setBusy(false);
    };
    stop();
    const hide = () => {
      if (isBlocked() || document.visibilityState !== "visible") invalidate();
      else void loadLatestRef.current?.();
    };
    const observer = new MutationObserver(hide);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...privacyAttributes],
    });
    document.addEventListener("visibilitychange", hide);
    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", hide);
    };
  }, [client, isBlocked, privacyAttributes, setPage, pending]);
  const begin = () => {
    if (
      reading.current ||
      isBlocked() ||
      document.visibilityState !== "visible"
    )
      return null;
    reading.current = true;
    setBusy(true);
    return ++generation.current;
  };
  const current = (token: number) =>
    token === generation.current &&
    !isBlocked() &&
    document.visibilityState === "visible";
  const finish = (token: number) => {
    if (token === generation.current) {
      reading.current = false;
      setBusy(false);
    }
  };
  const load = async (more = false) => {
    const token = begin();
    if (token === null) return;
    setError("");
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const confirmPage = beginPageRead();
        let next = await (pending ? client.pending : client.review)(
          more ? (page?.nextCursor ?? undefined) : undefined,
        );
        if (!current(token)) return;
        const oldest = pending && !more ? page?.items.at(-1)?.intakeId : null;
        const cursors = new Set<string>();
        let pages = 1;
        while (
          oldest &&
          next.nextCursor &&
          !next.items.some((item) => item.intakeId === oldest)
        ) {
          if (
            pages >= Math.ceil((page?.items.length ?? 0) / 20) + 4 ||
            cursors.has(next.nextCursor)
          )
            throw new Error("Pending window changed during refresh");
          cursors.add(next.nextCursor);
          const older = await client.pending(next.nextCursor);
          if (!current(token)) return;
          next = {
            ...older,
            items: [
              ...new Map(
                [...next.items, ...older.items].map((item) => [
                  item.intakeId,
                  item,
                ]),
              ).values(),
            ],
          };
          pages++;
        }
        const accepted = confirmPage((previous) =>
          more && previous
            ? {
                ...next,
                items: [
                  ...new Map(
                    [...previous.items, ...next.items].map((item) => [
                      item.intakeId,
                      item,
                    ]),
                  ).values(),
                ],
              }
            : next,
        );
        if (!accepted) {
          if (attempt === 2)
            throw new Error("Read superseded; verification paused");
          continue;
        }
        if (!more) {
          setSelected(null);
          setDetail(null);
          setDetailError("");
        }
        return;
      }
    } catch {
      if (current(token))
        setError(
          pending
            ? "占用上传名额的资料读取失败，已读取的记录仍保留。请重试。"
            : "待核对资料读取失败，已读取的记录仍保留。请重试。",
        );
    } finally {
      finish(token);
    }
  };
  useEffect(() => {
    loadLatestRef.current = load;
  });
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      if (mounted) void loadLatestRef.current?.();
    };
    const afterWrite = () => {
      void Promise.resolve().then(refresh);
    };
    void Promise.resolve().then(refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("workbench-private-write", afterWrite);
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("workbench-private-write", afterWrite);
    };
  }, [client, pending]);
  const inspect = async (id: string) => {
    const token = begin();
    if (token === null) return;
    setSelected(id);
    setDetail((previous) => (previous?.intakeId === id ? previous : null));
    setDetailError("");
    try {
      const item = await client.metadata(id);
      if (current(token)) {
        setDetail(item);
        setPage((previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.map((value) =>
                  value.intakeId === id ? item : value,
                ),
              }
            : previous,
        );
      }
    } catch {
      if (current(token))
        setDetailError("这条记录的状态读取失败。请重试；已读取的状态仍保留。");
    } finally {
      finish(token);
    }
  };
  return (
    <section
      className="legacy-intake-history"
      aria-label={pending ? "占用上传名额的资料" : "待核对资料"}
    >
      <div className="legacy-intake-heading">
        <h3>{pending ? "占用上传名额的资料" : "待核对资料"}</h3>
        <Button variant="outline" disabled={busy} onClick={() => void load()}>
          {busy
            ? "正在读取…"
            : pending
              ? "刷新占用名额资料"
              : page
                ? "刷新待核对资料"
                : "查看待核对资料"}
        </Button>
      </div>
      <p className="processing-help">
        {pending
          ? "这里列出实际占用上传名额的资料，包括较早的手动上传，不受课程和下方队列筛选影响。"
          : "只列出仍需核对的资料，已有草稿与识别结果保留。"}
      </p>
      <p className="processing-help">
        上传名额与执行名额分别计算，以下标识来自服务器本次读取；归档、处理结束或暂存到期后，可刷新核对。
      </p>
      {pending && !page && busy && (
        <p role="status">正在读取占用上传名额的资料…</p>
      )}
      {pending && page && (
        <p>
          已列出 {page.items.length} 份
          {page.nextCursor ? "，还有更多待查看" : ""}。
        </p>
      )}
      {error && (
        <p role="alert" className="processing-error">
          {error}
        </p>
      )}
      {page && page.items.length === 0 && (
        <p role="status">
          {pending ? "当前没有占用上传名额的资料。" : "没有待核对资料。"}
        </p>
      )}
      {page && page.items.length > 0 && (
        <ul className="legacy-intake-list">
          {page.items.map((item) => (
            <li key={item.intakeId}>
              <div className="legacy-intake-heading">
                <h4>{item.filename}</h4>
                <span>{states[item.state]}</span>
              </div>
              <p>{item.course?.name ?? "课程待核对"}</p>
              <p className="processing-help">
                上传于 {date(item.uploadedAt)}（北京时间）
              </p>
              {item.hasDraft && <p>有已保存草稿</p>}
              {item.hasMaterial && <p>有已归档成果</p>}
              {item.modelState && <p>{modelStates[item.modelState]}</p>}
              <div className="legacy-intake-capacity" aria-label="名额占用状态">
                <span>
                  上传名额：{item.capacity.pending ? "占用" : "不占用"}
                </span>
                <span>
                  执行名额：{item.capacity.executing ? "占用" : "不占用"}
                </span>
              </div>
              <p className="processing-help">{legacyCapacityReason(item)}</p>
              <Button
                variant="outline"
                disabled={busy}
                aria-expanded={selected === item.intakeId}
                onClick={() => void inspect(item.intakeId)}
              >
                {selected === item.intakeId ? "刷新这条状态" : "查看状态"}
              </Button>
              {onReview &&
                (canContinueLegacyIntake(item) ||
                  (item.hasDraft &&
                    !item.hasMaterial &&
                    item.state === "awaiting_confirmation") ||
                  ["unknown", "running"].includes(item.modelState ?? "")) && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    aria-haspopup="dialog"
                    onClick={(event) =>
                      onReview(item, event.currentTarget, () => void load())
                    }
                  >
                    {canContinueLegacyIntake(item)
                      ? "继续处理已有资料"
                      : ["unknown", "running", "queued"].includes(
                            item.modelState ?? "",
                          )
                        ? "核对上次识别结果"
                        : "继续核对并归档"}
                  </Button>
                )}
              {selected === item.intakeId && (
                <section
                  className="legacy-intake-detail"
                  aria-label={item.filename + "的状态详情"}
                >
                  {busy && <p role="status">正在读取这条记录的状态…</p>}
                  {detailError && <p role="alert">{detailError}</p>}
                  {detail?.intakeId === item.intakeId && (
                    <dl>
                      <dt>当前状态</dt>
                      <dd>{states[detail.state]}</dd>
                      <dt>课程</dt>
                      <dd>{detail.course?.name ?? "课程待核对"}</dd>
                      <dt>已保存草稿</dt>
                      <dd>{detail.hasDraft ? "有，仍保留" : "无"}</dd>
                      <dt>归档成果</dt>
                      <dd>{detail.hasMaterial ? "有，仍保留" : "暂无"}</dd>
                      {detail.modelState && (
                        <>
                          <dt>识别状态</dt>
                          <dd>{modelStates[detail.modelState]}</dd>
                        </>
                      )}
                      {detail.failureCode && (
                        <>
                          <dt>状态编号</dt>
                          <dd>{detail.failureCode}</dd>
                        </>
                      )}
                      <dt>最近更新</dt>
                      <dd>{date(detail.updatedAt)}（北京时间）</dd>
                      <dt>暂存保留至</dt>
                      <dd>{date(detail.retentionUntil)}（北京时间）</dd>
                      <dt>记录编号</dt>
                      <dd className="legacy-intake-id">{detail.intakeId}</dd>
                    </dl>
                  )}
                </section>
              )}
              {onCancel &&
                (canCancelLegacyIntake(item) ||
                  pendingCancelId === item.intakeId) && (
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      cancelling ||
                      Boolean(
                        pendingCancelId && pendingCancelId !== item.intakeId,
                      )
                    }
                    onClick={() => onCancel(item.intakeId, () => void load())}
                  >
                    {pendingCancelId === item.intakeId
                      ? "核对取消操作"
                      : "取消并清除草稿和未归档题"}
                  </Button>
                )}
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void load(true)}
        >
          读取更多待处理资料
        </Button>
      )}
    </section>
  );
}
