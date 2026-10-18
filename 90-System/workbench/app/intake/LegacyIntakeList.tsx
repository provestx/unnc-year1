"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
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
}: {
  client: IntakeClient;
  isBlocked: () => boolean;
  privacyAttributes: readonly string[];
  onReview?: (
    item: IntakeMetadata,
    entry: HTMLButtonElement,
    reconcile: () => void,
  ) => void;
}) {
  const [page, setPage] = useState<LegacyIntakePage | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<IntakeMetadata | null>(null);
  const [detailError, setDetailError] = useState("");
  const generation = useRef(0),
    reading = useRef(false);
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
    invalidate();
    const hide = () => {
      if (isBlocked() || document.visibilityState !== "visible") invalidate();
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
  }, [client, isBlocked, privacyAttributes]);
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
      const next = await client.legacy(
        more ? (page?.nextCursor ?? undefined) : undefined,
      );
      if (!current(token)) return;
      setPage((previous) =>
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
      if (!more) {
        setSelected(null);
        setDetail(null);
        setDetailError("");
      }
    } catch {
      if (current(token))
        setError("历史上传记录读取失败，已读取的记录仍保留。请重试。");
    } finally {
      finish(token);
    }
  };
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
    <section className="legacy-intake-history" aria-label="历史上传记录">
      <div className="legacy-intake-heading">
        <h3>历史上传记录</h3>
        <Button variant="outline" disabled={busy} onClick={() => void load()}>
          {busy ? "正在读取…" : page ? "刷新历史记录" : "查看历史上传记录"}
        </Button>
      </div>
      <p className="processing-help">
        查看较早上传的资料状态，已有草稿和归档成果会保留。
      </p>
      {error && (
        <p role="alert" className="processing-error">
          {error}
        </p>
      )}
      {page && page.items.length === 0 && (
        <p role="status">没有历史上传记录。</p>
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
              <Button
                variant="outline"
                disabled={busy}
                aria-expanded={selected === item.intakeId}
                onClick={() => void inspect(item.intakeId)}
              >
                {selected === item.intakeId ? "刷新这条状态" : "查看状态"}
              </Button>
              {onReview &&
                ((item.hasDraft &&
                  !item.hasMaterial &&
                  item.state === "awaiting_confirmation") ||
                  ["unknown", "running"].includes(item.modelState ?? "")) && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    aria-haspopup="dialog"
                    onClick={(event) =>
                      onReview(
                        item,
                        event.currentTarget,
                        () => void inspect(item.intakeId),
                      )
                    }
                  >
                    {["unknown", "running", "queued"].includes(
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
          读取更早的记录
        </Button>
      )}
    </section>
  );
}
