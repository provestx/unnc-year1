"use client";
import { reconcileRead } from "../lib/read-reconciliation";
import { StudyText } from "../components/StudyText";
import { ContentLoading } from "../components/content-loading";

import { useRetainedState } from "../hooks/use-retained-state";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { ControlIcon } from "../components/control-icon";
import {
  Archive,
  BookOpen,
  ArrowRight,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Filter,
  FilterX,
  History,
  List,
  RefreshCw,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type {
  Data,
  Session,
  Item,
  ReviewItem,
  HistoryPage,
  HistoryMeta,
  HistoryRecord,
  ArchiveCapability,
} from "@/lib/workbench-types";
import "./history.css";
import type { WorkbenchLocation } from "@/hooks/use-workbench-location";
import { DrillAttempts } from "./drill-feedback";

const modeName = (mode: string | undefined) =>
  mode === "drill"
    ? "精细追问"
    : mode === "recall"
      ? "回忆练习"
      : mode === "legacy"
        ? "早期练习"
        : "模式未标注";
const statuses: Record<string, string> = {
  "no-answer": "无有效作答 · 保持学习状态",
  draft: "草稿 · 未完成",
  pending: "待批改",
  grading: "批改中",
  failed: "批改失败",
  unimported: "已批改 · 待入账",
  imported: "已批改 · 已入账",
};
const savedTime = (time: string | undefined) =>
  time && !isNaN(Date.parse(time))
    ? new Date(time).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "时间未标注";
type Filters = {
  course: string;
  week: string;
  mode: string;
  status: string;
  q: string;
  from: string;
  to: string;
};
const emptyFilters: Filters = {
  course: "",
  week: "",
  mode: "",
  status: "",
  q: "",
  from: "",
  to: "",
};
const coursePath = (course: string) =>
  course === "未标注"
    ? "UNCLASSIFIED"
    : /^[A-Z0-9]{1,16}$/.test(course)
      ? course
      : "";
const courseLabel = (course: string) =>
  course === "UNCLASSIFIED" ? "未标注" : course;
function useResource<T>(url: string, enabled: boolean, searchKey?: string) {
  const [value, setValue, beginValueRead] = useRetainedState<{
      url: string;
      data?: T;
      error?: string;
    }>(`history:${url}`, { url: "" }),
    [retry, setRetry] = useState(0);
  const previousSearch = useRef(searchKey);
  useEffect(() => {
    const searchChanged = previousSearch.current !== searchKey;
    if (!enabled) {
      previousSearch.current = searchKey;
      return;
    }
    const controller = new AbortController();
    let current = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      previousSearch.current = searchKey;
      timeout = setTimeout(() => {
        controller.abort();
        if (current)
          setValue((previous) => ({
            ...previous,
            url,
            error: "读取记录超时，请重试。",
          }));
      }, 15000);
      void (async () => {
        try {
          await reconcileRead(
            beginValueRead,
            async () => {
              const r = await fetch(url, {
                signal: controller.signal,
                cache: "no-store",
              });
              if (r.status === 401) {
                if (current && !controller.signal.aborted)
                  window.dispatchEvent(new Event("workbench-auth-expired"));
                throw new Error("会话已失效，请重新登录");
              }
              const d = (await r.json()) as T & { error?: string };
              if (!r.ok) throw new Error(d.error || "暂时无法读取记录");
              return { url, data: d };
            },
            () => current && !controller.signal.aborted,
          );
        } catch (e) {
          if (current && !controller.signal.aborted)
            setValue((previous) => ({
              ...previous,
              url,
              error: e instanceof Error ? e.message : "暂时无法读取记录",
            }));
        } finally {
          clearTimeout(timeout);
        }
      })();
    };
    let delay: ReturnType<typeof setTimeout> | undefined;
    if (searchChanged) delay = setTimeout(start, 200);
    else start();
    return () => {
      current = false;
      clearTimeout(delay);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [url, enabled, retry, searchKey, beginValueRead, setValue]);
  return {
    data: enabled && value.url === url ? value.data : undefined,
    error: enabled && value.url === url ? value.error : undefined,
    loading: enabled && (value.url !== url || (!value.data && !value.error)),
    retry: () => {
      setRetry((n) => n + 1);
    },
  };
}
function itemMatches(i: Item, s: Session, f: Filters) {
  const r = s.review?.items.find((r) => r.id === i.id),
    query = f.q.trim().toLocaleLowerCase();
  return (
    (!f.course || (i.course || "未标注") === f.course) &&
    (!f.week || (i.week || "未标注") === f.week) &&
    (!query ||
      [
        i.id,
        i.question,
        i.originalQuestion || "",
        r?.knowledgePoint || "",
      ].some((v) => v.toLocaleLowerCase().includes(query)))
  );
}
function Evidence({ result: r }: { result: ReviewItem | undefined }) {
  if (!r || !r.verdict) return null;
  return (
    <div className="history-evidence">
      {r.gaps && (
        <p>
          <strong>缺漏：</strong>
          <StudyText>{r.gaps}</StudyText>
        </p>
      )}
      {r.misconceptions && (
        <p>
          <strong>误解：</strong>
          <StudyText>{r.misconceptions}</StudyText>
        </p>
      )}
      {Array.isArray(r.keyPoints) && r.keyPoints.length > 0 && (
        <>
          <strong>正确要点</strong>
          <ul>
            {r.keyPoints.map((point, n) => (
              <li key={n}>
                <StudyText>{point}</StudyText>
              </li>
            ))}
          </ul>
        </>
      )}
      {r.uncertain && (
        <p>
          【待核实】<StudyText>{r.uncertain}</StudyText>
        </p>
      )}
      {r.correctionNote && (
        <p>
          <StudyText>{r.correctionNote}</StudyText>
          {r.cloudOriginal
            ? `（云端原判：${r.cloudOriginal.verdict || "未判定"}）`
            : ""}
        </p>
      )}
      {r.drillCompleted === false && <p>本轮精细追问仍有未完成小问。</p>}
      {r.guidedPractice && (
        <p className="muted">引导补练，原答与补答均保留。</p>
      )}
    </div>
  );
}
function Answers({
  session: s,
  items,
  onQuestion,
}: {
  session: Session;
  items: Item[];
  onQuestion?: (id: string) => void;
}) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const parts = groups.get(item.id) ?? [];
    parts.push(item);
    groups.set(item.id, parts);
  }
  const reviews = new Map<
    string,
    NonNullable<Session["review"]>["items"][number]
  >();
  if (s.review?.status === "graded")
    for (const result of s.review.items)
      if (!reviews.has(result.id)) reviews.set(result.id, result);
  return (
    <div className="history-answers">
      {[...groups].map(([id, parts], n) => {
        const first = parts[0],
          r = reviews.get(id);
        return (
          <article className="history-answer" key={id || n}>
            <div className="history-answer-heading">
              <span>{id || "题号未标注"}</span>
              <span className={"verdict verdict-" + (r?.verdict || "未判定")}>
                {r?.verdict || "未判定"}
              </span>
            </div>
            {s.mode === "drill" && first.originalQuestion && (
              <h3>
                <StudyText>{first.originalQuestion}</StudyText>
              </h3>
            )}
            {parts.map((i, k) => (
              <div key={k}>
                <h3>
                  {s.mode === "drill"
                    ? `小问 ${i.subIndex || k + 1}/${i.subTotal || parts.length}：`
                    : ""}
                  <StudyText>{i.question || "题干未标注"}</StudyText>
                </h3>
                <p className="history-original">
                  <StudyText>
                    {i.answer ||
                      (i.state === "skipped" ? "【跳过】" : "【未作答】")}
                  </StudyText>
                </p>
                <DrillAttempts attempts={i.drillAttempts} />
              </div>
            ))}
            <Evidence result={r} />
            <div className="history-answer-footer">
              <span>
                {first.course || "未标注"} · {first.week || "未标注"}
              </span>
              {onQuestion && id && (
                <button
                  className="history-text-button"
                  onClick={() => onQuestion(id)}
                >
                  历次作答 <ArrowRight size={13} />
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
export function HistoryView({
  learningOpen = false,
  data,
  location,
  navigate,
  onPractice,
  onCourseBack,
}: {
  data: Data;
  learningOpen?: boolean;
  location: WorkbenchLocation;
  navigate: (
    patch: Partial<WorkbenchLocation>,
    replace?: boolean,
    check?: boolean,
  ) => boolean;
  onPractice: (session?: Session) => void;
  onCourseBack?: () => boolean;
}) {
  const preview = data.userRole === "preview",
    accountUser = data.userRole === "user" || data.accountPreview === true,
    canPractice = learningOpen;
  const [expanded, setExpanded] = useState(false);
  const historySearch = useRef<HTMLInputElement>(null);
  const historyTabs = useRef<HTMLDivElement>(null);
  const pendingHistoryScroll = useRef<{
    top: number;
    index: unknown;
    disconnect?: () => void;
  } | null>(null);
  const courseRoute = location.hroute;
  useLayoutEffect(() => {
    const top = window.history.state?.workbenchScrollY;
    const max = Math.max(
      0,
      document.documentElement.scrollHeight - innerHeight,
    );
    pendingHistoryScroll.current =
      !window.history.state?.workbenchScrollRestoreCancelled &&
      typeof top === "number" &&
      Number.isFinite(top) &&
      top > max + 1
        ? { top, index: window.history.state?.workbenchIndex }
        : null;
    const cancel = () => {
      pendingHistoryScroll.current?.disconnect?.();
      pendingHistoryScroll.current = null;
    };
    const interactions = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const name of interactions)
      window.addEventListener(name, cancel, { capture: true, passive: true });
    return () => {
      cancel();
      for (const name of interactions)
        window.removeEventListener(name, cancel, true);
    };
  }, [location]);
  const sourceTrash =
    typeof window !== "undefined" &&
    window.history.state?.workbenchHistorySource?.location?.trash === true;
  const filters: Filters = {
    course: courseLabel(courseRoute || location.hcourse),
    week: location.hweek,
    mode: location.hmode,
    status: location.hstatus,
    q: location.hq,
    from: location.hfrom,
    to: location.hto,
  };
  const advancedFilters = [
    filters.week,
    filters.mode,
    filters.status,
    filters.from,
    filters.to,
  ].filter(Boolean).length;
  function resetHistoryFilters() {
    change({ ...emptyFilters, course: filters.course });
    historySearch.current?.focus();
  }
  const tab = location.htab,
    trash = location.trash,
    page = location.hpage - 1,
    sessionId = location.hsid,
    questionId = location.hquestion,
    full = location.hfull,
    timelinePage = location.htpage - 1;
  useLayoutEffect(() => {
    let mounted = true;
    const syncTabFocus = () => {
      const tabs = historyTabs.current,
        focused = document.activeElement;
      if (
        !mounted ||
        document.documentElement.hasAttribute("data-workbench-revalidating") ||
        !tabs?.isConnected ||
        !tabs.contains(focused) ||
        focused?.getAttribute("role") !== "tab"
      )
        return;
      const selected = tabs.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      );
      if (selected && selected !== focused)
        selected.focus({ preventScroll: true });
    };
    syncTabFocus();
    window.addEventListener("workbench-session-revealed", syncTabFocus);
    const observer = new MutationObserver(() => {
      if (!document.documentElement.hasAttribute("data-workbench-revalidating"))
        // The session validator restores its saved focus synchronously first.
        queueMicrotask(syncTabFocus);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-workbench-revalidating"],
    });
    return () => {
      mounted = false;
      window.removeEventListener("workbench-session-revealed", syncTabFocus);
      observer.disconnect();
    };
  }, [tab]);
  const archiveSupport = useResource<ArchiveCapability>(
    "/api/local/history/capabilities?readAt=" + encodeURIComponent(data.readAt),
    !preview && data.storageMode === "cloud",
  );
  const archiveReady =
      archiveSupport.data?.version === 1 &&
      archiveSupport.data.state === "ready",
    archiveReadable = data.storageMode === "cloud" && archiveReady;
  const archiveUnavailable = accountUser
    ? archiveSupport.loading
      ? "正在读取历史记录可用状态…"
      : archiveSupport.data?.version === 1 &&
          archiveSupport.data.state === "migration-required"
        ? "此账号历史与已归档记录暂时不可用，请稍后重试。原记录仍保留。"
        : "暂时无法确认此账号历史与已归档记录是否可用，请重新检查状态。"
    : archiveSupport.loading
      ? "正在检查已归档记录可用状态…"
      : archiveSupport.data?.version === 1 &&
          archiveSupport.data.state === "migration-required"
        ? "已归档记录尚未完成升级，暂时无法读取已归档记录。历史记录与学习证据仍保留。"
        : "暂时无法确认已归档记录是否可用，请重试读取状态。历史记录仍可阅读。";
  const activeTrash = trash,
    readable = !preview && ((!accountUser && !trash) || archiveReadable);
  const meta = useResource<HistoryMeta>(
    "/api/local/history/meta?" +
      new URLSearchParams({
        ...filters,
        course: "",
        trash: trash ? "1" : "0",
        readAt: data.readAt,
      }),
    readable,
    filters.q,
  );
  const params = new URLSearchParams({
    ...filters,
    kind: tab,
    pageNumber: String(page + 1),
    trash: activeTrash ? "1" : "0",
    readAt: data.readAt,
  });
  const list = useResource<HistoryPage>(
    "/api/local/history?" + params,
    readable,
    filters.q,
  );
  useEffect(() => {
    if (!list.data || list.loading || !pendingHistoryScroll.current) return;
    let frame = 0;
    const restore = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const pending = pendingHistoryScroll.current;
        if (!pending) return;
        if (window.history.state?.workbenchIndex !== pending.index) {
          pending.disconnect?.();
          pendingHistoryScroll.current = null;
          return;
        }
        const max = Math.max(
          0,
          document.documentElement.scrollHeight - innerHeight,
        );
        if (max + 1 < pending.top) return;
        pending.disconnect?.();
        pendingHistoryScroll.current = null;
        if (Math.abs(window.scrollY - pending.top) > 1)
          window.scrollTo({ top: pending.top, behavior: "instant" });
      });
    };
    const observer = new ResizeObserver(restore);
    observer.observe(document.body);
    pendingHistoryScroll.current.disconnect = () => observer.disconnect();
    restore();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [list.data, list.loading, location]);
  const detail = useResource<{ session: Session }>(
    "/api/local/history/session?id=" +
      encodeURIComponent(sessionId) +
      "&readAt=" +
      encodeURIComponent(data.readAt),
    readable && !!sessionId,
  );
  const timeline = useResource<HistoryPage>(
    "/api/local/history/question?" +
      new URLSearchParams({
        ...filters,
        question: questionId,
        trash: activeTrash ? "1" : "0",
        pageNumber: String(timelinePage + 1),
        readAt: data.readAt,
      }),
    readable && !!questionId && !sessionId,
    filters.q,
  );
  function change(next: Partial<Filters>) {
    const keys = {
      course: "hcourse",
      week: "hweek",
      mode: "hmode",
      status: "hstatus",
      q: "hq",
      from: "hfrom",
      to: "hto",
    };
    const patch = Object.fromEntries(
      Object.entries(next).map(([key, value]) => [
        keys[key as keyof Filters],
        value,
      ]),
    );
    navigate({ ...patch, hpage: 1 }, "q" in next, false);
  }
  function openQuestion(id: string) {
    navigate({ hsid: "", hquestion: id, htpage: 1 });
  }
  function openSession(id: string, complete = false) {
    navigate({ hsid: id, hfull: complete });
  }
  function close() {
    navigate({ hquestion: "", hsid: "", hfull: false, htpage: 1 });
  }
  function openCourse(id: string) {
    const route = coursePath(id);
    if (route)
      navigate({
        hroute: route,
        hcourse: route,
        hpage: 1,
        hsid: "",
        hquestion: "",
        hfull: false,
        htpage: 1,
      });
  }
  function courseBack() {
    if (onCourseBack) onCourseBack();
    else
      navigate({
        hroute: "",
        hcourse: "",
        hpage: 1,
        hsid: "",
        hquestion: "",
        hfull: false,
        htpage: 1,
      });
  }
  useEffect(() => {
    if (list.data?.pageNumber && list.data.pageNumber !== location.hpage)
      navigate({ hpage: list.data.pageNumber }, true, false);
  }, [list.data, location.hpage, navigate]);
  useEffect(() => {
    if (
      timeline.data?.pageNumber &&
      timeline.data.pageNumber !== location.htpage
    )
      navigate({ htpage: timeline.data.pageNumber }, true, false);
  }, [timeline.data, location.htpage, navigate]);
  const courseIds = [
    ...new Set([
      ...data.courses.map((c) => c.id),
      ...(meta.data?.courses.map((c) => c.course) || []),
    ]),
  ];
  const weeks = [
    ...new Set(
      meta.data?.weeks
        .filter((w) => !filters.course || w.course === filters.course)
        .map((w) => w.week) || [],
    ),
  ].sort();
  const currentSession = detail.data?.session,
    visibleItems = currentSession
      ? full
        ? currentSession.items
        : currentSession.items.filter((i) =>
            itemMatches(i, currentSession, filters),
          )
      : [];
  const records = list.data?.records || [],
    questions = list.data?.questions || [];
  function nextPage() {
    if (list.data?.nextCursor) navigate({ hpage: page + 2 });
  }
  function row(r: HistoryRecord) {
    const cs = [...new Set(r.items.map((i) => i.course))].join(" / "),
      ws = [...new Set(r.items.map((i) => i.week))].join(" / ");
    return (
      <button
        className="history-record"
        key={r.id}
        onClick={() => openSession(r.id)}
      >
        <span className="history-date">{savedTime(r.updatedAt)}</span>
        <span className="history-record-title">
          <strong>
            {cs || r.label || "未标注课程"}
            {r.courses.length > 1 && <small>跨课程</small>}
          </strong>
          <span>
            {ws}
            {r.itemCount < r.totalItemCount ? " · 匹配题目" : ""}
          </span>
        </span>
        <span className={"session-mode-tag session-mode-" + r.mode}>
          {modeName(r.mode)}
        </span>
        <span className="history-count">
          {r.questionCount} 题
          {r.mode === "drill" && <small> · {r.itemCount} 小问</small>}
        </span>
        <span className={"history-status history-status-" + r.status}>
          {statuses[r.status] || "未标注状态"}
        </span>
        <ArrowRight size={14} />
      </button>
    );
  }
  if (preview)
    return (
      <section className="history-panel">
        <div className="empty-state">
          <History />
          <h3>预览模式不保存历史练习</h3>
          <p>历史记录需要登录本人账号查看；当前预览不会保存或恢复作答。</p>
          <Button
            variant="outline"
            disabled={!canPractice}
            onClick={() => onPractice()}
          >
            <BookOpen size={16} aria-hidden="true" />
            前往当前练习
          </Button>
        </div>
      </section>
    );
  return (
    <div
      className={"history-view" + (courseRoute ? " history-course-view" : "")}
    >
      {courseRoute && (
        <div className="history-course-back">
          <Button variant="outline" onClick={courseBack}>
            <ArrowLeft size={15} />
            返回{sourceTrash ? "已归档记录" : "练习历史"}
          </Button>
          <span>
            {filters.course} ·{" "}
            {data.courses.find((c) => c.id === courseRoute)?.name ||
              "历史记录中的课程"}
          </span>
        </div>
      )}
      <div className="history-intro">
        <p>
          {courseRoute
            ? `回看 ${filters.course} 的${trash ? "归档记录" : "练习记录"}，或追踪同一道题的历次作答。`
            : "按课程回看记录，或追踪同一道题的历次作答。"}
          {" 历史记录仅供阅读；这里不再续写、批改或变更归档状态。"}
        </p>
        <Button
          variant="outline"
          disabled={!canPractice}
          title={!canPractice ? "此账号暂未开放练习提交" : undefined}
          onClick={() => onPractice()}
        >
          <BookOpen size={16} aria-hidden="true" />
          {canPractice ? "前往当前练习" : "登录后进入当前练习"}{" "}
          <ArrowRight size={15} />
        </Button>
      </div>
      {data.storageMode === "cloud" && (
        <div className="history-trash-toggle">
          <Button
            variant={activeTrash ? "outline" : "default"}
            onClick={() => {
              navigate({ trash: false, hpage: 1, hsid: "", hquestion: "" });
            }}
          >
            <List size={16} aria-hidden="true" />
            练习历史
          </Button>
          <Button
            variant={activeTrash ? "default" : "outline"}
            disabled={!archiveReady}
            aria-describedby="history-archive-availability"
            onClick={() => {
              navigate({
                trash: true,
                htab: "rounds",
                hpage: 1,
                hsid: "",
                hquestion: "",
              });
            }}
          >
            <Archive size={16} aria-hidden="true" />
            已归档记录
          </Button>
          <span>
            {trash
              ? "这里只读查看已归档记录；原答、反馈与学习证据保留。"
              : "这里只读查看较早保存的作答；归档状态与原答、反馈均按原记录保留。"}
          </span>
        </div>
      )}
      {data.storageMode === "cloud" && (
        <div
          id="history-archive-availability"
          className={!archiveReady ? "history-archive-warning" : undefined}
          role="status"
        >
          {!archiveReady && (
            <>
              <span>{archiveUnavailable}</span>
              {!archiveSupport.loading && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={archiveSupport.retry}
                >
                  <ControlIcon icon={RefreshCw} />
                  重新检查已归档记录
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {!courseRoute && (
        <div className="history-courses">
          {courseIds.map((id) => (
            <button
              className={
                "history-course" + (filters.course === id ? " selected" : "")
              }
              key={id}
              aria-label={`查看 ${id} ${trash ? "已归档记录" : "练习记录"}`}
              onClick={() => openCourse(id)}
              disabled={!readable || !coursePath(id)}
              title={
                !coursePath(id)
                  ? "课程标记格式异常，暂不能打开；原记录仍保留。"
                  : undefined
              }
            >
              <div>
                <strong>{id}</strong>
                <BookOpen size={19} />
              </div>
              <span>
                {data.courses.find((c) => c.id === id)?.name ||
                  "历史记录中的课程"}
              </span>
              <small>
                {meta.loading
                  ? "读取中…"
                  : `${meta.data?.courses.find((c) => c.course === id)?.count || 0} 轮练习${coursePath(id) ? " →" : " · 标记异常"}`}
              </small>
            </button>
          ))}
        </div>
      )}
      {meta.error && (
        <div className="error-box" role="alert">
          分类读取失败：{meta.error}
          <Button variant="outline" onClick={meta.retry}>
            <RefreshCw size={16} aria-hidden="true" />
            重试
          </Button>
        </div>
      )}
      {!!meta.data?.unreadable && (
        <p className="history-warning">
          有 {meta.data.unreadable}{" "}
          条记录格式异常或没有可读题目，未展示；请交给学习助手检查，原记录仍保留。
        </p>
      )}
      <section className="history-panel">
        <div className="history-panel-heading">
          <div>
            <h2>
              {filters.course
                ? filters.course + (trash ? " · 已归档记录" : " · 练习记录")
                : trash
                  ? "全部归档记录"
                  : "全部练习记录"}
            </h2>
            <p>周次对应题目来源，日期按保存时间查询。</p>
          </div>
          {!courseRoute && (
            <button
              className="history-text-button"
              onClick={() => change({ course: "", week: "" })}
            >
              <ControlIcon icon={BookOpen} />
              查看全部课程
            </button>
          )}
        </div>
        <div
          ref={historyTabs}
          className="history-tabs"
          role="tablist"
          aria-label="记录查看方式"
        >
          {(["rounds", "questions"] as const).map((t) => (
            <button
              key={t}
              id={"history-tab-" + t}
              role="tab"
              aria-selected={tab === t}
              aria-controls={"history-panel-" + t}
              tabIndex={tab === t ? 0 : -1}
              className={tab === t ? "active" : ""}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "rounds"
                    : event.key === "End"
                      ? "questions"
                      : t === "rounds"
                        ? "questions"
                        : "rounds";
                if (navigate({ htab: next, hpage: 1, hsid: "", hquestion: "" }))
                  document.getElementById("history-tab-" + next)?.focus();
              }}
              onClick={() => {
                navigate({ htab: t, hpage: 1, hsid: "", hquestion: "" });
              }}
            >
              <ControlIcon icon={t === "rounds" ? History : List} />
              {t === "rounds" ? "按练习回看" : "按题目回看"}
            </button>
          ))}
        </div>
        <div className={"history-filters" + (expanded ? " expanded" : "")}>
          <label className="history-search">
            搜索记录
            <div>
              <Search size={15} />
              <input
                type="search"
                ref={historySearch}
                placeholder="搜索题号、题干、知识点"
                value={filters.q}
                maxLength={160}
                onChange={(e) => change({ q: e.target.value })}
              />
            </div>
          </label>
          <label>
            资料周次
            <select
              value={filters.week}
              onChange={(e) => change({ week: e.target.value })}
            >
              <option value="">全部资料周次</option>
              {weeks.map((w) => (
                <option value={w} key={w}>
                  {w === "未标注" ? w : "官方 " + w}
                </option>
              ))}
            </select>
          </label>
          <label>
            练习模式
            <select
              value={filters.mode}
              onChange={(e) => change({ mode: e.target.value })}
            >
              <option value="">全部模式</option>
              {["recall", "drill", "legacy"].map((m) => (
                <option key={m} value={m}>
                  {modeName(m)}
                </option>
              ))}
            </select>
          </label>
          <label>
            记录状态
            <select
              value={filters.status}
              onChange={(e) => change({ status: e.target.value })}
            >
              <option value="">全部状态</option>
              {Object.entries(statuses).map(([s, label]) => (
                <option key={s} value={s}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="history-filter-toggle history-text-button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <ControlIcon icon={Filter} />
            {expanded
              ? "收起筛选"
              : advancedFilters
                ? `展开筛选 · 已选 ${advancedFilters} 项`
                : "展开筛选 · 周次 / 模式 / 状态 / 日期"}
          </button>
          <div className="history-date-filters">
            <span>保存日期</span>
            <input
              type="date"
              aria-label="保存开始日期"
              value={filters.from}
              onChange={(e) => change({ from: e.target.value })}
            />
            <span>至</span>
            <input
              type="date"
              aria-label="保存结束日期"
              value={filters.to}
              onChange={(e) => change({ to: e.target.value })}
            />
            <button
              className="history-text-button"
              onClick={resetHistoryFilters}
            >
              <ControlIcon icon={FilterX} />
              清除筛选
            </button>
          </div>
        </div>
        <div
          id={"history-panel-" + (tab === "rounds" ? "questions" : "rounds")}
          role="tabpanel"
          aria-labelledby={
            "history-tab-" + (tab === "rounds" ? "questions" : "rounds")
          }
          hidden
        />
        <div
          className="history-list"
          id={"history-panel-" + tab}
          role="tabpanel"
          aria-labelledby={"history-tab-" + tab}
          tabIndex={0}
          aria-live="polite"
          aria-busy={list.loading}
        >
          {!readable ? (
            <p className="history-loading" role="status">
              {archiveUnavailable}
              {trash
                ? "当前已归档记录页面未读取普通历史。"
                : "当前页未读取练习内容，请先重新检查状态。"}
            </p>
          ) : list.loading ? (
            <ContentLoading label="正在读取练习记录" layout="table" />
          ) : list.error ? (
            <div className="history-error" role="alert">
              {list.error}
              <Button variant="outline" onClick={list.retry}>
                <RefreshCw size={16} aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : (
            <>
              <div className="history-list-meta" role="status">
                <span>
                  找到 {list.data?.total || 0}{" "}
                  {tab === "rounds" ? "轮练习" : "道题"}
                </span>
                <span>最近保存记录在前</span>
              </div>
              {tab === "rounds" && records.length > 0 && (
                <div className="history-table-heading">
                  <span>保存时间</span>
                  <span>课程 / 资料周次</span>
                  <span>模式</span>
                  <span>题数</span>
                  <span>状态</span>
                  <span />
                </div>
              )}
              {tab === "rounds"
                ? records.map(row)
                : questions.map((q) => (
                    <button
                      className="history-question"
                      key={q.id}
                      onClick={() => openQuestion(q.id)}
                    >
                      <div>
                        <strong>
                          <StudyText>
                            {q.originalQuestion || q.question || "题干未标注"}
                          </StudyText>
                        </strong>
                        <small>
                          {q.id} · {q.week}
                          {q.knowledgePoint ? " · " + q.knowledgePoint : ""}
                        </small>
                      </div>
                      <span>{q.attempts} 次记录</span>
                      <ArrowRight size={14} />
                    </button>
                  ))}
              {!(records.length || questions.length) && (
                <div className="empty-state">
                  <History />
                  <h3>
                    {activeTrash ? "已归档记录为空" : "没有匹配的练习记录"}
                  </h3>
                  <p>
                    {activeTrash
                      ? "已归档的记录会显示在这里。若已设置筛选，也可清除筛选重查。"
                      : "试试其他课程、周次，或清除筛选。"}
                  </p>
                  {(filters.q || advancedFilters > 0) && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={resetHistoryFilters}
                    >
                      清除筛选条件
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <div className="history-pagination">
          <span>
            {list.data?.total
              ? `${page * 12 + 1}–${page * 12 + (tab === "rounds" ? records.length : questions.length)} / ${list.data.total}`
              : "0 条记录"}
          </span>
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={!page || list.loading}
              onClick={() => navigate({ hpage: page })}
            >
              <ControlIcon icon={ChevronLeft} />
              上一页
            </Button>
            <span>第 {page + 1} 页</span>
            <Button
              variant="outline"
              size="sm"
              disabled={!list.data?.nextCursor || list.loading}
              onClick={nextPage}
            >
              <ControlIcon icon={ChevronRight} />
              下一页
            </Button>
          </div>
        </div>
      </section>
      <p className="history-footnote">
        跨课程练习在对应课程下都能找到，每轮仍只保留一份。刷新可查看刚保存或更新的记录。
      </p>
      <Dialog
        open={!!sessionId || !!questionId}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="history-dialog">
          <DialogHeader>
            <DialogTitle>
              {sessionId
                ? currentSession?.label || "练习详情"
                : questionId + " · 历次作答"}
            </DialogTitle>
            <DialogDescription>
              {sessionId
                ? `保存时间：${savedTime(currentSession?.updatedAt)}`
                : "保留每次题干、原始回答和当时的判定；按保存时间排列。"}
            </DialogDescription>
          </DialogHeader>
          <div className="history-dialog-body">
            {!readable ? (
              <p role="status">{archiveUnavailable}</p>
            ) : sessionId ? (
              detail.loading ? (
                <ContentLoading label="正在读取本轮记录" rows={1} />
              ) : detail.error ? (
                <div role="alert">
                  {detail.error}
                  <Button onClick={detail.retry}>
                    <RefreshCw size={16} aria-hidden="true" />
                    重试
                  </Button>
                </div>
              ) : (
                currentSession && (
                  <>
                    {questionId && (
                      <button
                        className="history-text-button"
                        onClick={() => navigate({ hsid: "", hfull: false })}
                      >
                        <ArrowLeft size={14} />
                        返回历次作答
                      </button>
                    )}
                    <div className="history-detail-actions">
                      <span>
                        {modeName(currentSession.mode)} · 本轮{" "}
                        {
                          new Set(
                            currentSession.items.map((i) => i.id || i.question),
                          ).size
                        }{" "}
                        题
                        {currentSession.mode === "drill"
                          ? ` / ${currentSession.items.length} 小问`
                          : ""}
                      </span>
                    </div>
                    <p className="history-readonly-note">
                      这份早期记录仅供查看，原答和已保存的反馈保留。继续学习请从当前课程资料开始。
                    </p>
                    {visibleItems.length < currentSession.items.length && (
                      <div className="history-scope">
                        当前显示匹配的{" "}
                        {new Set(visibleItems.map((i) => i.id)).size} 道题。
                        <button
                          className="history-text-button"
                          onClick={() => navigate({ hfull: true })}
                        >
                          查看完整轮次 <ArrowRight size={13} />
                        </button>
                      </div>
                    )}
                    <Answers
                      session={currentSession}
                      items={visibleItems}
                      onQuestion={openQuestion}
                    />
                  </>
                )
              )
            ) : timeline.loading ? (
              <ContentLoading label="正在读取历次作答" rows={1} />
            ) : timeline.error ? (
              <div role="alert">
                {timeline.error}
                <Button onClick={timeline.retry}>
                  <RefreshCw size={16} aria-hidden="true" />
                  重试
                </Button>
              </div>
            ) : (
              <>
                <p className="muted">共 {timeline.data?.total || 0} 次记录</p>
                <div className="history-timeline">
                  {timeline.data?.attempts?.map((s) => (
                    <article key={s.id}>
                      <div className="history-timeline-time">
                        {savedTime(s.updatedAt)} · {modeName(s.mode)}
                        {s.status === "draft" ? " · 草稿" : ""}
                      </div>
                      <Answers session={s} items={s.items} />
                      <button
                        className="history-text-button"
                        onClick={() => openSession(s.id!, true)}
                      >
                        打开所属完整轮次 <ArrowRight size={13} />
                      </button>
                    </article>
                  ))}
                </div>
                <div className="history-pagination">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!timelinePage}
                    onClick={() => navigate({ htpage: timelinePage })}
                  >
                    <ControlIcon icon={ChevronLeft} />
                    较新记录
                  </Button>
                  <span>第 {timelinePage + 1} 页</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!timeline.data?.nextCursor}
                    onClick={() => {
                      if (timeline.data?.nextCursor)
                        navigate({ htpage: timelinePage + 2 });
                    }}
                  >
                    <ControlIcon icon={ChevronRight} />
                    更早记录
                  </Button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
