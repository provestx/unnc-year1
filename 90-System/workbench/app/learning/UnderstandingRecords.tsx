"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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

// A follow-up envelope contains earlier questions, but older rows have no
// thread id. Never merge two independent questions on a title match alone.
function conversations(history: LearningHistory) {
  const rows = history.map((entry) => {
    const question = entry.summary?.understandingQuestion ?? "";
    const followup = unpackUnderstandingFollowup(question);
    return { entry, question: followup?.question || question, followup };
  });
  const legacyKey = (entry: LearningHistory[number]) => {
    const info = entry.summary?.understandingHistory;
    return JSON.stringify([info?.page, info?.unit, info?.topic]);
  };
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const { entry, followup } = row;
    const original =
      followup && !followup.omittedRounds && followup.thread[0]?.question;
    const roots =
      original && entry.summary
        ? rows.filter(
            (r) =>
              !r.followup &&
              legacyKey(r.entry) === legacyKey(entry) &&
              r.entry.state === entry.state &&
              r.entry.summary?.materialVersionId ===
                entry.summary?.materialVersionId &&
              r.question === original &&
              Date.parse(r.entry.createdAt) <= Date.parse(entry.createdAt),
          )
        : [];
    const info = entry.summary?.understandingHistory;
    const key =
      info?.threadId && info.threadId !== entry.sessionId
        ? info.threadId
        : roots.length === 1
          ? roots[0].entry.sessionId
          : entry.sessionId;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return Array.from(groups, ([id, rounds]) => {
    const root = rounds.find((r) => r.entry.sessionId === id) ?? rounds.at(-1)!;
    const info = root.entry.summary?.understandingHistory;
    const location = info
      ? info.unit === "document"
        ? "文档单位 " + info.page
        : "第 " +
          info.page +
          (info.unit === "slide"
            ? " 张幻灯片"
            : info.unit === "image"
              ? " 张图片"
              : " 页")
      : "";
    const check = rounds.find(
      ({ entry }) => entry.summary?.understandingHistory?.check,
    )?.entry.summary?.understandingHistory?.check;
    const title =
      (/^请解释我选中的这段资料[。？]?$/u.test(root.question) &&
        (info?.topic || root.entry.summary?.understandingTopic)) ||
      (root.followup &&
        !root.followup.omittedRounds &&
        root.followup.thread[0]?.question) ||
      root.question ||
      "理解问题（提问摘要暂不可用）";
    const words = rounds
      .flatMap(({ entry }) => [
        entry.summary?.materialTitle,
        entry.summary?.understandingQuestion,
        entry.summary?.understandingTopic,
        entry.summary?.understandingHistory?.topic,
        location,
      ])
      .join(" ")
      .toLocaleLowerCase();
    return {
      id,
      title,
      words,
      location,
      check: check
        ? "最近检查" +
          (check === "correct"
            ? "通过"
            : check === "partial"
              ? "部分正确"
              : "未通过")
        : "",
      latest: rounds[0].entry,
      rounds: rounds.sort((a, b) =>
        a.entry.createdAt.localeCompare(b.entry.createdAt),
      ),
    };
  });
}
function understandingStatus(entry: LearningHistory[number]) {
  const summary = entry.summary;
  if (summary?.understandingCheck) {
    const assistance = summary.understandingAssistance;
    const status = {
      correct: "已通过",
      partial: "部分正确",
      incorrect: "需要修正",
      pending: "待核对",
    }[summary.understandingCheck];
    return (
      "辅助检查" +
      status +
      (assistance === "hinted"
        ? " · 有讲解或提示"
        : assistance === "independent"
          ? " · 独立作答"
          : "")
    );
  }
  return summary?.status
    ? understandingHistoryStatusLabels[summary.status]
    : "状态待核对";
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
  const [search, setSearch] = useRetainedState(
    "understanding:search:" + accountId,
    "",
  );
  const groups = useMemo(() => conversations(history), [history]);
  const matches = groups.filter((group) =>
    search
      .trim()
      .toLocaleLowerCase()
      .split(/\s+/u)
      .every((term) => group.words.includes(term)),
  );
  const openRecord = (id: string, label: string) => (
    <a
      href={"/history?hmode=understanding&hsid=" + encodeURIComponent(id)}
      onClick={(event) => {
        if (
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          onSelect(id);
        }
      }}
    >
      {label}
    </a>
  );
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
        在这里回看讲解和检查结果，下次独立回忆时再巩固一次。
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
      {!sessionId && !!history.length && (
        <>
          <label className="understanding-search">
            搜索会话
            <input
              type="search"
              value={search}
              placeholder="搜原问题、后续提问或资料名"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          {!matches.length && <p role="status">已读取的会话中没有匹配项。</p>}
          <ul className="understanding-conversations">
            {matches.map(({ id, title, latest, rounds, location, check }) => (
              <li key={id}>
                <strong>{title}</strong>
                <p>
                  {latest.summary?.materialTitle ?? "资料名称暂不可用"} ·{" "}
                  {rounds.length} 轮问答
                  {check && " · " + check}
                  {location && " · " + location}
                  {!location &&
                    latest.summary?.understandingPage &&
                    " · 第 " + latest.summary.understandingPage + " 页"}
                </p>
                <p>
                  <time dateTime={latest.updatedAt}>
                    {new Date(latest.updatedAt).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
                  </time>
                  {" · "}
                  <span className="understanding-record-status">
                    {understandingStatus(latest)}
                  </span>
                  {latest.state === "archived" && " · 已移入回收站"}
                </p>
                <div className="understanding-record-links">
                  {openRecord(latest.sessionId, "继续阅读")}
                  {latest.summary?.sourceAvailable && (
                    <button
                      type="button"
                      onClick={() =>
                        onMaterial(latest.summary!.materialVersionId)
                      }
                    >
                      看整份资料
                    </button>
                  )}
                </div>
                {(rounds.length > 1 || rounds[0].question !== title) && (
                  <details>
                    <summary>逐轮查看提问与检查</summary>
                    {rounds.map(({ entry, question }, index) => (
                      <p key={entry.sessionId}>
                        {openRecord(
                          entry.sessionId,
                          "第 " + (index + 1) + " 轮 · " + question,
                        )}
                        {entry.summary?.understandingPage &&
                          " · 第 " + entry.summary.understandingPage + " 页"}
                        {" · "}
                        {understandingStatus(entry)}
                      </p>
                    ))}
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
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
            看整份资料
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
