"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FolderOpen, History, RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import { ActionPendingLabel } from "../../components/action-control";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { MaterialUnderstanding } from "../materials/MaterialUnderstanding";
import { useRetainedState } from "../../hooks/use-retained-state";
import {
  canUsePrivateLearning,
  createLearningClient,
  type LearningHistory,
} from "../../lib/learning/client";
import type { LearningSession } from "../../lib/learning/domain";
import { learningHistoryStatusLabels } from "../../lib/learning/history-status";

const understandingHistoryStatusLabels: Record<string, string> = {
  ...learningHistoryStatusLabels,
  graded: "已生成讲解",
  failed: "讲解失败",
};
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import "./understanding-records.css";
import { unpackUnderstandingFollowup } from "../../lib/learning/understanding";

type HistoryRow = LearningHistory[number];
function conversationGroups(history: LearningHistory) {
  // New rounds carry a server-derived thread ID. For older unlinked records
  // only join a uniquely identifiable initial question on the same source.
  const roots = new Map<string, string | null>();
  const legacyKey = (entry: HistoryRow, question: string) => {
    const { materialVersionId, understandingHistory: info } =
      entry.summary ?? {};
    return JSON.stringify([
      materialVersionId,
      info?.page,
      info?.unit,
      info?.topic,
      question,
    ]);
  };
  for (const entry of history) {
    const question = entry.summary?.understandingQuestion;
    if (
      !question ||
      !entry.summary?.understandingHistory ||
      unpackUnderstandingFollowup(question)
    )
      continue;
    const key = legacyKey(entry, question.slice(0, 200));
    roots.set(key, roots.has(key) ? null : entry.sessionId);
  }
  const groups = new Map<string, HistoryRow[]>();
  for (const entry of history) {
    const info = entry.summary?.understandingHistory;
    const previous = unpackUnderstandingFollowup(
      entry.summary?.understandingQuestion ?? "",
    );
    const legacy =
      previous && !previous.omittedRounds && info?.threadId === entry.sessionId
        ? roots.get(legacyKey(entry, previous.thread[0].question))
        : null;
    const id = legacy ?? info?.threadId ?? entry.sessionId;
    const group = groups.get(id) ?? [];
    group.push(entry);
    groups.set(id, group);
  }
  return [...groups].map(([id, rounds]) => {
    const first = rounds.find((r) => r.sessionId === id);
    const latest = rounds[0];
    const info = (first ?? latest).summary?.understandingHistory;
    const raw = (first ?? latest).summary?.understandingQuestion;
    const thread = unpackUnderstandingFollowup(raw ?? "");
    const question =
      (!thread?.omittedRounds && thread?.thread[0]?.question) ||
      thread?.question ||
      raw;
    const check = rounds.find((r) => r.summary?.understandingHistory?.check)
      ?.summary?.understandingHistory?.check;
    return {
      id,
      latest,
      rounds,
      topic:
        !question || question === "请解释我选中的这段资料。"
          ? info?.topic || question
          : question,
      location: info
        ? info.unit === "document"
          ? "文档单位 " + info.page
          : "第 " +
            info.page +
            (info.unit === "slide"
              ? " 张幻灯片"
              : info.unit === "image"
                ? " 张图片"
                : " 页")
        : "",
      check: check
        ? "最近检查" +
          (check === "correct"
            ? "通过"
            : check === "partial"
              ? "部分正确"
              : "未通过")
        : "",
    };
  });
}

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic" | "approved_live";
  sessionId: string;
  onSelect: (sessionId: string) => void;
  onMaterial: (materialVersionId: string) => void;
  onProtectionChange: (value: boolean, content?: string) => void;
};

export function UnderstandingRecords(props: Props) {
  if (
    props.principal.kind !== "account" ||
    !canUsePrivateLearning(props.principal)
  )
    return null;
  return (
    <OwnedRecords
      key={props.principal.accountId + ":" + props.csrfToken}
      {...props}
      accountId={props.principal.accountId}
    />
  );
}

function OwnedRecords({
  accountId,
  csrfToken,
  mode,
  sessionId,
  onSelect,
  onMaterial,
  onProtectionChange,
  principal,
}: Props & { accountId: string }) {
  const [history, setHistory] = useState<LearningHistory>([]);
  const [record, setRecord] = useState<LearningSession | null>(null);
  const [olderCursor, setOlderCursor] = useState<{
    updatedAt: string;
    sessionId: string;
  } | null>(null);
  const [olderAvailable, setOlderAvailable] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState("");
  const readEpoch = useRef(0);
  const olderRequest = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const readKey = JSON.stringify([sessionId, retry]);
  const [previousReadKey, setPreviousReadKey] = useState(readKey);
  if (previousReadKey !== readKey) {
    setPreviousReadKey(readKey);
    setOlderLoading(false);
    setOlderError("");
    setOlderCursor(null);
    setOlderAvailable(false);
    setLoading(true);
    setError("");
  }
  const [selection, setSelection] = useRetainedState(
    "understanding:history-selection:" + accountId,
    () => ({ sessionId, version: 0 }),
  );
  const selectionVersion =
    selection.sessionId === sessionId
      ? selection.version
      : selection.version + 1;
  useEffect(() => {
    if (selection.sessionId !== sessionId)
      setSelection({ sessionId, version: selectionVersion });
  }, [selection.sessionId, selectionVersion, sessionId, setSelection]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    });
    let active = true;
    readEpoch.current++;
    olderRequest.current?.abort();
    void (async () => {
      try {
        if (sessionId) {
          uuid.parse(sessionId);
          const saved = await client.session(sessionId);
          if (saved.mode !== "understanding")
            throw Error("Not an understanding record");
          if (active) setRecord(saved);
        } else {
          const entries = await client.history(true);
          if (active) {
            setHistory(
              entries.filter((entry) => entry.mode === "understanding"),
            );
            setOlderAvailable(entries.length === 50);
          }
        }
      } catch {
        if (active)
          setError("理解记录读取未完成。请重试读取，不会重新生成讲解。");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
      olderRequest.current?.abort();
    };
  }, [accountId, csrfToken, sessionId, retry]);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [sessionId]);
  const loadOlder = async () => {
    if (olderLoading || !olderAvailable) return;
    const last = olderCursor ?? history.at(-1);
    if (!last) return;
    const epoch = readEpoch.current;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderLoading(true);
    setOlderError("");
    try {
      const client = createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      });
      const entries = await client.history(true, {
        updatedAt: last.updatedAt,
        sessionId: last.sessionId,
      });
      if (controller.signal.aborted || readEpoch.current !== epoch) return;
      setHistory((previous) => {
        const known = new Set(previous.map((entry) => entry.sessionId));
        return [
          ...previous,
          ...entries.filter(
            (entry) =>
              entry.mode === "understanding" && !known.has(entry.sessionId),
          ),
        ];
      });
      const tail = entries.at(-1);
      if (tail)
        setOlderCursor({
          updatedAt: tail.updatedAt,
          sessionId: tail.sessionId,
        });
      setOlderAvailable(entries.length === 50);
    } catch {
      if (!controller.signal.aborted && readEpoch.current === epoch)
        setOlderError("较早理解记录读取失败，请重试。已显示的记录仍保留。");
    } finally {
      if (!controller.signal.aborted && readEpoch.current === epoch)
        setOlderLoading(false);
    }
  };
  const selected = record?.sessionId === sessionId ? record : null;
  return (
    <section
      className="understanding-records"
      aria-label="我的理解记录"
      aria-busy={loading}
    >
      <h2 ref={heading} tabIndex={-1}>
        理解记录
      </h2>
      <p className="understanding-records-lead">
        讲解和辅助检查单独保存，不计入独立检测。
      </p>
      {sessionId ? (
        <Button type="button" variant="outline" onClick={() => onSelect("")}>
          <ControlIcon icon={ArrowLeft} />
          返回理解记录
        </Button>
      ) : (
        <p className="understanding-records-lead">按最近更新排序。</p>
      )}
      {loading && (
        <p className="understanding-records-status" role="status">
          正在读取理解记录…
        </p>
      )}
      {error && (
        <p className="understanding-records-alert" role="alert">
          {error}
        </p>
      )}
      {(!sessionId || !selected) && (
        <Button
          type="button"
          variant={error ? "default" : "outline"}
          disabled={loading}
          title={loading ? "正在读取，请稍候" : undefined}
          {...actionPendingProps(loading)}
          onClick={() => beginPending(() => setRetry((value) => value + 1))}
        >
          <ControlIcon icon={RefreshCw} />
          <ActionPendingLabel pending={loading} pendingLabel="正在刷新…">
            {error ? "重试读取理解记录" : "刷新理解记录"}
          </ActionPendingLabel>
        </Button>
      )}
      {!sessionId && !loading && !error && history.length === 0 && (
        <div className="understanding-records-empty" role="status">
          <h3>还没有理解记录</h3>
          <p>可从课程资料的「帮我理解」选一页提问。</p>
        </div>
      )}
      {!sessionId && (
        <ul>
          {conversationGroups(history).map(
            ({ id, latest: entry, rounds, topic, location, check }) => (
              <li key={id}>
                <strong>{topic ?? "理解问题（提问摘要暂不可用）"}</strong>
                <p>
                  {[location, rounds.length + " 轮问答", check]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p>{entry.summary?.materialTitle ?? "资料名称暂不可用"}</p>
                <p>
                  <time dateTime={entry.updatedAt}>
                    {new Date(entry.updatedAt).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
                  </time>{" "}
                  ·{" "}
                  <span className="understanding-record-status">
                    {entry.summary?.status
                      ? (understandingHistoryStatusLabels[
                          entry.summary.status
                        ] ?? learningHistoryStatusLabels[entry.summary.status])
                      : "状态待核对"}
                  </span>
                  {entry.state === "archived" ? " · 已归档" : ""}
                </p>
                <a
                  href={
                    "/history?hmode=understanding&hsid=" +
                    encodeURIComponent(entry.sessionId)
                  }
                  onClick={(event) => {
                    if (
                      event.button === 0 &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.shiftKey &&
                      !event.altKey
                    ) {
                      event.preventDefault();
                      onSelect(entry.sessionId);
                    }
                  }}
                >
                  查看这次理解
                </a>
                {rounds.length > 1 && (
                  <details>
                    <summary>查看各轮问题与检查</summary>
                    <ol>
                      {[...rounds]
                        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                        .map((round) => {
                          const text =
                            round.summary?.understandingQuestion ?? "";
                          return (
                            <li key={round.sessionId}>
                              <a
                                href={
                                  "/history?hmode=understanding&hsid=" +
                                  encodeURIComponent(round.sessionId)
                                }
                                onClick={(event) => {
                                  if (
                                    event.button !== 0 ||
                                    event.metaKey ||
                                    event.ctrlKey ||
                                    event.shiftKey ||
                                    event.altKey
                                  )
                                    return;
                                  event.preventDefault();
                                  onSelect(round.sessionId);
                                }}
                              >
                                {unpackUnderstandingFollowup(text)?.question ||
                                  text ||
                                  "查看这轮问答"}
                              </a>
                            </li>
                          );
                        })}
                    </ol>
                  </details>
                )}
              </li>
            ),
          )}
        </ul>
      )}
      {!sessionId && olderAvailable && (
        <Button
          type="button"
          variant="outline"
          disabled={loading || olderLoading}
          title={loading || olderLoading ? "正在读取，请稍候" : undefined}
          onClick={() => void loadOlder()}
        >
          <ControlIcon icon={History} />
          {olderLoading ? "正在读取较早理解记录…" : "加载更早理解记录"}
        </Button>
      )}
      {olderError && (
        <p className="understanding-records-alert" role="alert">
          {olderError}
        </p>
      )}
      {sessionId && selected && (
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              onMaterial(selected.source.selection.materialVersionId)
            }
          >
            <ControlIcon icon={FolderOpen} />
            回到这份课程资料
          </Button>
          <MaterialUnderstanding
            principal={principal}
            csrfToken={csrfToken}
            materialVersionId={selected.source.selection.materialVersionId}
            initialOpen
            inRecord
            initialSessionId={selected.sessionId}
            recordSelectionVersion={selectionVersion}
            onViewRecord={(id) => onSelect(id ?? "")}
            mode={mode}
            onProtectionChange={onProtectionChange}
          />
        </>
      )}
    </section>
  );
}
