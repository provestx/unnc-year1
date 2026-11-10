"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, FileText, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ActionPendingLabel } from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { useRetainedState } from "../../hooks/use-retained-state";
import { subscribeForegroundResume } from "../../lib/foreground-resume";
import type { IntakeClient } from "../../lib/intake/client";
import type {
  IntakeMetadata,
  IntakeStatus,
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

function capacityReason(item: IntakeMetadata): string {
  if (item.capacity.executing)
    return "本次执行仍有占位，可能正在处理或等待结果确认。只读刷新不会重新发送。";
  if (item.modelState === "unknown")
    return "上次识别结果尚未确认。原件引用和已发送记录仍保留，不会自动重发或退额。";
  if (item.capacity.pending)
    return "此记录仍占用上传名额。原件和已有结果按原暂存期限保留；查看记录不会取消处理或清空草稿。";
  return "当前不占上传或执行名额。原件仍按原暂存期限和服务端实际状态提供。";
}

export function LegacyIntakeList({
  client,
  isBlocked,
  privacyAttributes,
  pending = false,
  onRemove,
  onReturn,
  removals = {},
  removalErrors = {},
  refreshRevision = 0,
}: {
  client: Pick<IntakeClient, "pending" | "legacy" | "metadata" | "status">;
  isBlocked: () => boolean;
  privacyAttributes: readonly string[];
  pending?: boolean;
  onRemove?: (intakeId: string) => void;
  onReturn?: () => void;
  removals?: Record<string, boolean>;
  removalErrors?: Record<string, string>;
  refreshRevision?: number;
}) {
  const [page, setPage, beginPageRead] =
    useRetainedState<LegacyIntakePage | null>(
      pending ? "queue:pending" : "queue:legacy-readonly",
      null,
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<IntakeMetadata | null>(null);
  const [detailError, setDetailError] = useState("");
  const [record, setRecord] = useState<IntakeStatus | null>(null);
  const generation = useRef(0),
    reading = useRef(false);
  const detailEntry = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef(false);
  const [returnFocus, setReturnFocus] = useState(0);
  useLayoutEffect(() => {
    if (
      returnFocus &&
      pendingFocus.current &&
      !busy &&
      selected === null &&
      !isBlocked() &&
      document.visibilityState === "visible"
    ) {
      pendingFocus.current = false;
      const entry = detailEntry.current;
      if (
        entry?.isConnected &&
        !entry.disabled &&
        entry.getClientRects().length
      )
        entry.focus();
    }
  }, [returnFocus, busy, selected, isBlocked]);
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
      pendingFocus.current = false;
      setPage(null);
      setSelected(null);
      setDetail(null);
      setError("");
      setDetailError("");
      setBusy(false);
    };
    stop();
    const hide = () => {
      if (isBlocked()) invalidate();
      else if (document.visibilityState === "visible")
        void loadLatestRef.current?.();
    };
    const observer = new MutationObserver(hide);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [...privacyAttributes],
    });
    const stopResume = subscribeForegroundResume((event) => {
      if (event.reason === "focus" || !event.visible || isBlocked()) return;
      void loadLatestRef.current?.();
    });
    return () => {
      stop();
      observer.disconnect();
      stopResume();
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
    beginPending(() => setBusy(true));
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
        let next = await (pending ? client.pending : client.legacy)(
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
          setRecord(null);
          setDetailError("");
        }
        return;
      }
    } catch {
      if (current(token))
        setError(
          pending
            ? "占用上传名额的资料读取失败，已读取的记录仍保留。请重试。"
            : "较早上传记录读取失败，已读取的记录仍保留。请重试。",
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
    // A completed or uncertain removal supersedes any earlier list/detail GET.
    generation.current++;
    reading.current = false;
    const refresh = () => {
      if (mounted) void loadLatestRef.current?.();
    };
    const afterWrite = () => {
      void Promise.resolve().then(refresh);
    };
    void Promise.resolve().then(refresh);
    window.addEventListener("workbench-private-write", afterWrite);
    return () => {
      mounted = false;
      window.removeEventListener("workbench-private-write", afterWrite);
    };
  }, [client, pending, refreshRevision]);
  const closeDetail = () => {
    generation.current++;
    reading.current = false;
    setBusy(false);
    setSelected(null);
    setDetail(null);
    setRecord(null);
    setDetailError("");
    pendingFocus.current = true;
    setReturnFocus((value) => value + 1);
  };
  const inspect = async (id: string) => {
    const token = begin();
    if (token === null) return;
    setSelected(id);
    setDetail((previous) => (previous?.intakeId === id ? previous : null));
    setDetailError("");
    setRecord((previous) => (previous?.intakeId === id ? previous : null));
    try {
      const item = await client.metadata(id);
      if (!current(token)) return;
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
      const result = await client.status(id);
      if (current(token)) setRecord(result);
    } catch {
      if (current(token))
        setDetailError(
          "这条记录的详情未完整读取。请重试；已读取的状态和内容仍保留。",
        );
    } finally {
      finish(token);
    }
  };
  return (
    <section
      className="legacy-intake-history"
      aria-label={pending ? "占用上传名额的资料" : "较早上传记录（只读）"}
    >
      <div className="legacy-intake-heading">
        <h3>{pending ? "占用上传名额的资料" : "较早上传记录（只读）"}</h3>
        {onReturn && (
          <Button variant="outline" onClick={onReturn}>
            <ControlIcon icon={ArrowLeft} />
            返回课程资料
          </Button>
        )}
        <Button
          variant="outline"
          disabled={busy}
          {...actionPendingProps(busy)}
          onClick={() => void load()}
        >
          <ControlIcon icon={RefreshCw} />
          <ActionPendingLabel pending={busy} pendingLabel="正在读取…">
            {pending
              ? "刷新占用名额资料"
              : page
                ? "刷新上传记录"
                : "读取上传记录"}
          </ActionPendingLabel>
        </Button>
      </div>
      {onRemove && (
        <p className="processing-help">
          移除会清除未归档草稿和题目；原件及用量记录保留。
        </p>
      )}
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
          {pending
            ? "当前没有占用上传名额的资料。"
            : "当前未返回较早上传记录。"}
        </p>
      )}
      {page && page.items.length > 0 && (
        <ul className="legacy-intake-list">
          {page.items.map((item) => (
            <li
              key={item.intakeId}
              aria-busy={Boolean(removals[item.intakeId])}
            >
              <div className="legacy-intake-heading">
                <h4>{item.filename}</h4>
                <span>{states[item.state]}</span>
              </div>
              <p>{item.course?.name ?? "课程待核对"}</p>
              <p className="processing-help">上传于 {date(item.uploadedAt)}</p>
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
              <p className="processing-help">{capacityReason(item)}</p>
              {removalErrors[item.intakeId] && (
                <p role="alert">{removalErrors[item.intakeId]}</p>
              )}
              <Button
                variant="outline"
                disabled={busy}
                aria-expanded={selected === item.intakeId}
                onClick={(event) => {
                  detailEntry.current = event.currentTarget;
                  void inspect(item.intakeId);
                }}
              >
                <ControlIcon
                  icon={selected === item.intakeId ? RefreshCw : FileText}
                />
                {selected === item.intakeId ? "刷新这条状态" : "查看保留记录"}
              </Button>
              {onRemove &&
                !item.hasMaterial &&
                [
                  "staged",
                  "validating",
                  "parsing",
                  "awaiting_confirmation",
                  "failed",
                ].includes(item.state) && (
                  <Button
                    variant="outline"
                    disabled={Boolean(removals[item.intakeId])}
                    onClick={() => onRemove(item.intakeId)}
                  >
                    <ControlIcon
                      icon={
                        item.intakeId in removals && !removals[item.intakeId]
                          ? RefreshCw
                          : Trash2
                      }
                    />
                    {item.intakeId in removals
                      ? removals[item.intakeId]
                        ? "正在移除…"
                        : "核对或重试移除"
                      : "移除上传记录"}
                  </Button>
                )}
              {selected === item.intakeId && (
                <section
                  className="legacy-intake-detail"
                  aria-label={item.filename + "的状态详情"}
                >
                  <Button variant="outline" onClick={closeDetail}>
                    <ControlIcon icon={ArrowLeft} />
                    返回记录列表
                  </Button>
                  {busy && <p role="status">正在读取这条记录的状态…</p>}
                  {detailError && <p role="alert">{detailError}</p>}
                  {record?.intakeId === item.intakeId && (
                    <RetainedIntakeRecord status={record} />
                  )}
                  {detail?.intakeId === item.intakeId && (
                    <details className="legacy-intake-metadata" open>
                      <DisclosureSummary>状态、记录编号与保留期限</DisclosureSummary>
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
                        <dt>暂存保留至</dt>
                        <dd>{date(detail.retentionUntil)}</dd>
                        <dt>记录编号</dt>
                        <dd className="legacy-intake-id">{detail.intakeId}</dd>
                      </dl>
                    </details>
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
          <ControlIcon icon={RefreshCw} />
          读取更多上传记录
        </Button>
      )}
    </section>
  );
}

function RetainedIntakeRecord({ status }: { status: IntakeStatus }) {
  const receipt = status.receipt;
  const draft = status.draft?.value;
  return (
    <section
      className="legacy-intake-result"
      aria-label="保留的上传内容（只读）"
    >
      <p>以下为已有记录，只读查看不会提交待办、生成题目或继续归档。</p>
      {receipt ? (
        <>
          <p>
            {receipt.committedAt
              ? "回执已确认归档。"
              : "上传已验证，尚未确认归档。"}
          </p>
          {status.state !== "reclaimed" && (
            <a
              href={
                "/api/local/v2/materials/original?originalId=" +
                encodeURIComponent(receipt.originalId)
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              读取保留原件（新窗口）
            </a>
          )}
          <p className="processing-help">
            云端文件会按存储周期清理，重要资料建议本地留存。
          </p>
          <details className="legacy-intake-receipt" open>
            <DisclosureSummary>上传回执（只读）</DisclosureSummary>
            <dl>
              <dt>回执编号</dt>
              <dd>{receipt.receiptId}</dd>
              <dt>原件编号</dt>
              <dd>{receipt.originalId}</dd>
              <dt>接收字节数</dt>
              <dd>{receipt.byteLength}</dd>
              <dt>原件校验值（SHA-256）</dt>
              <dd>{receipt.serverSha256}</dd>
              <dt>归档时间</dt>
              <dd>
                {receipt.committedAt
                  ? date(receipt.committedAt)
                  : "尚未确认归档"}
              </dd>
              {receipt.materialVersionId && (
                <>
                  <dt>归档资料编号</dt>
                  <dd>{receipt.materialVersionId}</dd>
                </>
              )}
            </dl>
          </details>
        </>
      ) : (
        <p>当前没有返回已验证的上传回执，不代表此前没有发送文件。</p>
      )}
      {status.modelJob && <p>上次识别：{modelStates[status.modelJob.state]}</p>}
      {draft ? (
        <>
          <h5>保留的识别结果</h5>
          <p>{draft.classification.title || "未提供资料标题"}</p>
          <p>
            这是当时的识别建议；未确认内容不会在这里变成已归档资料或已提交待办。
          </p>
          {draft.warnings.length > 0 && (
            <ul>
              {draft.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          )}
          <h5>识别到的待办建议 · {draft.tasks.length} 项</h5>
          {draft.tasks.length ? (
            <ol>
              {draft.tasks.map((task) => (
                <li key={task.draftTaskId}>
                  <strong>{task.title}</strong>
                  <p>{task.body}</p>
                  <p>
                    建议截止时间：
                    {task.deadline.value ? date(task.deadline.value) : "未提供"}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p>没有保留的待办建议。</p>
          )}
          <h5>保留的练习题 · {draft.recallQuestions?.length ?? 0} 道</h5>
          {draft.recallQuestions?.length ? (
            <ol>
              {draft.recallQuestions.map((question, index) => (
                <li key={index}>{question.prompt}</li>
              ))}
            </ol>
          ) : (
            <p>此结果未返回练习题。</p>
          )}
          <details open>
            <DisclosureSummary>完整识别结果与来源（只读）</DisclosureSummary>
            <pre>{JSON.stringify(draft, null, 2)}</pre>
          </details>
        </>
      ) : (
        <p>
          本次读取没有返回已保存的识别草稿；已发送但结果待确认的记录不会自动重发。
        </p>
      )}
    </section>
  );
}
