"use client";
import { PdfReader } from "../pdf-reader";
import { ModelProviderName } from "../../components/model-provider-name";
import { DisclosureSummary } from "../../components/disclosure-summary";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { StudyText } from "../../components/StudyText";
import {
  ArrowDown,
  Check,
  CircleHelp,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { NearLimitHint } from "../../components/near-limit-hint";
import { ActionPendingLabel } from "../../components/action-control";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  useRetainedState,
  useRetainedOperation,
} from "../../hooks/use-retained-state";
import {
  canUsePrivateLearning,
  createLearningClient,
  ConfirmedUnsentGrade,
  RejectedUnsentGrade,
  LearningClientError,
  LearningMutationQueue,
  type LearningMutationInput,
  type LearningRoute,
} from "../../lib/learning/client";
import type { LearningSession } from "../../lib/learning/domain";
import type {
  InitialQuestionSet,
  TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { useUnderstandingDrafts } from "../../hooks/use-understanding-drafts";
import {
  normalizeUnderstandingWhitespace,
  understandingFollowup,
  unpackUnderstandingFollowup,
} from "../../lib/learning/understanding";
import { isPrivateMaterialAccessFailure } from "../../lib/learning/access-failure";
import "./material-understanding.css";

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  materialVersionId: string;
  materialName?: string;
  originalId?: string;
  initialOpen?: boolean;
  embedded?: boolean;
  inRecord?: boolean;
  initialSessionId?: string;
  recordSelectionVersion?: number;
  onViewRecord?: (sessionId?: string) => void;
  onPrepareQuestions?: () => void;
  readerPage?: number;
  onLocatePage?: (page: number) => void;
  mode: "disabled" | "synthetic" | "approved_live";
  onProtectionChange?: (value: boolean, content?: string) => void;
};
type Draft = {
  open: boolean;
  question: string;
  excerpt: string;
  questionId: string;
  sourceSetId?: string;
  sourceSetRevision?: string;
  // Anchor of the selected fragment, captured when it is chosen: its page or
  // unit and its full source text. A regenerated set can then be matched
  // against the same passage instead of discarding the selection.
  sourcePage?: number;
  sourceUnit?: string;
  sourceText?: string;
  sessionId?: string;
  recordSelectionVersion?: number;
  newQuestion?: boolean;
  pinned?: boolean;
  reboundNote?: string;
  action?: "ask" | "check";
};
const freshDraft = (): Draft => ({
  open: false,
  question: "",
  excerpt: "",
  questionId: "",
});

// 把一段原文按句号/问号/感叹号/分号/换行切成带原文偏移的句子。点按选句时
// 用点击位置的插入点偏移定位到其中一句；过长单句再按逗号、顿号拆短，
// 避免一次选中整段长句。blockquote 里保持纯文本节点不变：现有浏览器
// 测试直接在 blockquote.firstChild 上建 Range 再触发 mouseup，包一层
// span/button 会让那个 Range 越界，所以点选只能靠插入点定位，不能改 DOM 结构。
type UnderstandingSentence = { text: string; start: number; end: number };
const splitUnderstandingSentences = (text: string): UnderstandingSentence[] => {
  const raw: UnderstandingSentence[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (
      !/[。！？!?；;…\n]/u.test(text[index]) &&
      !(text[index] === "." && /\s/u.test(text[index + 1] ?? ""))
    )
      continue;
    const end = index + 1;
    if (text.slice(start, end).trim())
      raw.push({ text: text.slice(start, end), start, end });
    start = end;
  }
  if (start < text.length && text.slice(start).trim())
    raw.push({ text: text.slice(start), start, end: text.length });
  const sentences: UnderstandingSentence[] = [];
  for (const sentence of raw) {
    if (sentence.text.length <= 240) {
      sentences.push(sentence);
      continue;
    }
    let subStart = sentence.start;
    for (let index = sentence.start; index < sentence.end; index += 1) {
      const char = text[index];
      if (
        (char === "，" || char === "、" || char === ",") &&
        index - subStart >= 80
      ) {
        const end = index + 1;
        sentences.push({
          text: text.slice(subStart, end),
          start: subStart,
          end,
        });
        subStart = end;
      }
    }
    if (subStart < sentence.end)
      sentences.push({
        text: text.slice(subStart, sentence.end),
        start: subStart,
        end: sentence.end,
      });
  }
  return sentences.filter((sentence) => sentence.text.trim());
};

// The timer remains mounted across the submit → background polling handoff.
function ProgressElapsed() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000))),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return <p>已等待约 {elapsed} 秒。</p>;
}

// Stages of one explanation chain (open → answer → grade), shown to the user
// in plain language. Raw job states (queued/running/validated/unknown and
// delivery flags) are never rendered; see progressTitle/progressPhaseKey.
type ProgressPhase =
  "submitting-question" | "generating" | "grading" | "submitting-check";

type SourceAnchor = {
  questionId: string;
  excerpt: string;
  sourcePage?: number;
  sourceUnit?: string;
  sourceText?: string;
};
// A question's full source text, normalized and capped, for overlap matching.
const questionSourceText = (
  question: InitialQuestionSet["questions"][number],
) =>
  normalizeUnderstandingWhitespace(
    (question.sourceText ?? []).map((entry) => entry.text).join("\n"),
  ).slice(0, 2000);
const questionSourceAnchor = (
  question: InitialQuestionSet["questions"][number],
) => ({
  sourcePage: question.sourceText?.[0]?.page,
  sourceUnit: question.sourceText?.[0]?.unit,
  sourceText: questionSourceText(question),
});
// Dice coefficient over character bigrams; CJK text has no word boundaries,
// so characters are the reliable unit.
const diceOverlap = (a: string, b: string) => {
  const grams = (value: string) => {
    const set = new Set<string>();
    for (let i = 0; i + 1 < value.length; i++) set.add(value.slice(i, i + 2));
    return set;
  };
  const left = grams(a);
  const right = grams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  left.forEach((gram) => {
    if (right.has(gram)) shared++;
  });
  return (2 * shared) / (left.size + right.size);
};
// Rebind a draft selection to a regenerated question set. Returns the
// question to bind to, or null when no candidate is unambiguously the same
// passage. Never guesses: a different passage is never silently substituted.
const findReboundQuestion = (
  next: InitialQuestionSet,
  anchor: SourceAnchor,
): InitialQuestionSet["questions"][number] | null => {
  const candidates = next.questions.filter((q) => q.sourceText?.length);
  if (!candidates.length) return null;
  const excerpt = normalizeUnderstandingWhitespace(anchor.excerpt);
  const oldText = normalizeUnderstandingWhitespace(anchor.sourceText ?? "");
  const scored = candidates.map((question) => {
    const text = questionSourceText(question);
    const first = question.sourceText![0];
    return {
      question,
      text,
      sameId: question.questionId === anchor.questionId,
      excerptContained: Boolean(excerpt) && text.includes(excerpt),
      sameLocation:
        anchor.sourcePage !== undefined &&
        first.page === anchor.sourcePage &&
        (first.unit ?? null) === (anchor.sourceUnit ?? null),
      overlap: oldText ? diceOverlap(oldText, text) : 0,
    };
  });
  // Same server id with the same (or near-identical) passage: a pure
  // regeneration. If the passage changed under the same id, fall through to
  // the text search below instead of trusting the id.
  const same = scored.find((entry) => entry.sameId);
  if (
    same?.sameLocation &&
    (excerpt ? same.excerptContained : same.overlap >= 0.8)
  )
    return same.question;
  if (excerpt) {
    // The selected passage survives under another id. Rebind only to a clear
    // winner: a short excerpt is weak evidence on its own, so it also needs
    // the same page/unit or a strong text overlap.
    const containing = scored.filter(
      (entry) =>
        entry.excerptContained &&
        (anchor.sourcePage === undefined || entry.sameLocation),
    );
    if (containing.length) {
      const ranked = [...containing].sort(
        (a, b) =>
          Number(b.sameLocation) - Number(a.sameLocation) ||
          b.overlap - a.overlap,
      );
      const best = ranked[0];
      const second = ranked[1];
      const clearWinner =
        !second ||
        best.sameLocation !== second.sameLocation ||
        best.overlap - second.overlap >= 0.15;
      const strongEnough =
        excerpt.length >= 6 || best.sameLocation || best.overlap >= 0.8;
      if (clearWinner && strongEnough) return best.question;
    }
    return null;
  }
  // No excerpt to anchor on: only a same-location, near-identical passage
  // counts, and only when it is unambiguously the best match.
  const located = scored.filter(
    (entry) => entry.sameLocation && entry.overlap >= 0.8,
  );
  if (!located.length) return null;
  const ranked = [...located].sort((a, b) => b.overlap - a.overlap);
  if (ranked.length > 1 && ranked[0].overlap - ranked[1].overlap < 0.1)
    return null;
  return ranked[0].question;
};
const accessFailure = (error: unknown) => isPrivateMaterialAccessFailure(error);
class UnderstandingOperation {
  controller = new AbortController();
  client: ReturnType<typeof createLearningClient>;
  queue: LearningMutationQueue;
  readonly listeners = new Set<() => void>();
  working = false;
  session: LearningSession | null = null;
  selectionVersion: number | undefined;
  constructor(
    private readonly accountId: string,
    private readonly csrfToken: string,
  ) {
    this.client = createLearningClient({
      accountId,
      csrfToken,
      signal: this.controller.signal,
    });
    this.queue = new LearningMutationQueue(this.client);
  }
  async readPending() {
    if (this.queue.hasConflict) return this.queue.recoverConflict();
    // An interrupted grade may already have incurred a charge. Only a read
    // matching this exact operation can release its pending state.
    if (this.queue.pendingRoute === "grade") {
      const session = await this.queue.confirmPendingGrade();
      if (!session) throw new LearningClientError("PENDING_OPERATION");
      return session;
    }
    return (await this.queue.retry()).session;
  }
  revive() {
    if (!this.controller.signal.aborted) return;
    const pending = this.queue.exportPending();
    this.controller = new AbortController();
    this.client = createLearningClient({
      accountId: this.accountId,
      csrfToken: this.csrfToken,
      signal: this.controller.signal,
    });
    this.queue = new LearningMutationQueue(this.client);
    this.queue.adoptPending(pending);
  }
  notify() {
    this.listeners.forEach((listener) => listener());
  }
  begin() {
    if (this.working) return false;
    this.working = true;
    this.notify();
    return true;
  }
  finish() {
    this.working = false;
    this.notify();
  }
  remember(session: LearningSession | null, selectionVersion?: number) {
    this.session = session;
    this.selectionVersion = selectionVersion;
    this.notify();
  }
}
const disposeScope = (value: { controller: AbortController }) =>
  value.controller.abort();
function isModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.key === "Enter" &&
    !event.nativeEvent.isComposing &&
    event.nativeEvent.keyCode !== 229 &&
    !event.repeat
  );
}
export function MaterialUnderstanding(props: Props) {
  if (
    props.principal.kind !== "account" ||
    !canUsePrivateLearning(props.principal)
  )
    return null;
  return (
    <BoundUnderstanding
      key={
        props.principal.accountId +
        ":" +
        props.materialVersionId +
        ":" +
        props.csrfToken +
        ":" +
        (props.initialSessionId ?? "")
      }
      {...props}
      accountId={props.principal.accountId}
    />
  );
}
function BoundUnderstanding({
  accountId,
  csrfToken,
  materialVersionId,
  materialName,
  originalId,
  initialOpen = false,
  embedded = false,
  inRecord = false,
  initialSessionId,
  recordSelectionVersion,
  onViewRecord,
  onPrepareQuestions,
  onLocatePage,
  readerPage,
  mode,
  onProtectionChange,
}: Props & { accountId: string }) {
  // Input remains in the established identity-scoped page cache through app
  // navigation. Credentials and pending mutations are never written to storage.
  const [sourceQuery, setSourceQuery] = useState("");
  const pdfPage = onLocatePage && originalId ? readerPage : undefined;
  const [pageCount, setPageCount] = useState<number>();
  const [unverified, setUnverified] = useState<number>();
  const [confirmed, setConfirmed] = useState("");
  const [pickedWhileFixed, setPickedWhileFixed] = useState(false);
  const [showChoices, setShowChoices] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const sourceSelect = useRef<HTMLSelectElement>(null);
  const readingArea = useRef<HTMLElement>(null);
  const navigate = (page: number) => {
    setPickedWhileFixed(false);
    setConfirmed("");
    setUnverified(undefined);
    onLocatePage?.(page);
  };
  const [draft, setDraft] = useRetainedState<Draft>(
    "understanding:draft:" +
      materialVersionId +
      (initialSessionId ? ":" + initialSessionId : ""),
    freshDraft,
  );
  useEffect(() => {
    if (initialOpen) setDraft((value) => ({ ...value, open: true }));
  }, [initialOpen, setDraft]);
  const [initial, setInitial] = useState<InitialQuestionSet | null>(null);
  const [initialReadState, setInitialReadState] = useState<
    "idle" | "loading" | "ready" | "failed"
  >("idle");
  const [resumeReadFailed, setResumeReadFailed] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [session, setSession] = useState<LearningSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sourceInput = useRef<HTMLInputElement>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const [pollState, setPollState] = useState<"active" | "retrying" | "paused">(
    "active",
  );
  const [progressStage, setProgressStage] = useState<ProgressPhase | null>(
    null,
  );
  const scope = useRetainedOperation(
    "understanding:operation:" +
      materialVersionId +
      ":" +
      csrfToken +
      (initialSessionId ? ":" + initialSessionId : ""),
    () => new UnderstandingOperation(accountId, csrfToken),
    disposeScope,
  );
  const checkDrafts = useUnderstandingDrafts(accountId);
  const questionKey = JSON.stringify([
    "question",
    materialVersionId,
    initialSessionId ?? "",
  ]);
  useLayoutEffect(() => {
    const retained = checkDrafts.entries.get(questionKey);
    if (!initialSessionId && retained && retained.text !== retained.saved) {
      const [
        question,
        excerpt,
        questionId,
        sourceSetId,
        sourceSetRevision,
        sourcePage,
        sourceUnit,
        sourceText,
      ] = JSON.parse(retained.text) as [
        string,
        string,
        string,
        string,
        string,
        number | null,
        string | null,
        string,
      ];
      setDraft((value) => ({
        ...value,
        question,
        excerpt,
        questionId,
        sourceSetId,
        sourceSetRevision,
        sourcePage: sourcePage ?? undefined,
        sourceUnit: sourceUnit ?? undefined,
        sourceText: sourceText || undefined,
        newQuestion: true,
      }));
    }
  }, [checkDrafts, initialSessionId, questionKey, setDraft]);
  useLayoutEffect(() => {
    if (initialSessionId && recordSelectionVersion !== undefined)
      checkDrafts.selections.set(initialSessionId, recordSelectionVersion);
  }, [checkDrafts, initialSessionId, recordSelectionVersion]);
  const selectionIsCurrent = () =>
    !initialSessionId ||
    recordSelectionVersion === undefined ||
    checkDrafts.selections.get(initialSessionId) === recordSelectionVersion;
  const clearRevokedSource = () => {
    setAccessDenied(true);
    setInitial(null);
    setSession(null);
    scope.remember(null);
    setResumeReadFailed(false);
    setInitialReadState("failed");
    setDraft((value) => ({
      ...value,
      excerpt: "",
      questionId: "",
      sourceSetId: undefined,
      sourceSetRevision: undefined,
    }));
  };
  const [, render] = useState(0);
  useEffect(() => {
    const changed = () => render((n) => n + 1);
    checkDrafts.listeners.add(changed);
    return () => {
      checkDrafts.listeners.delete(changed);
    };
  }, [checkDrafts]);
  useEffect(() => {
    const changed = () => {
      render((n) => n + 1);
      if (
        scope.session &&
        (recordSelectionVersion === undefined ||
          scope.selectionVersion === recordSelectionVersion)
      )
        setSession(scope.session);
    };
    scope.listeners.add(changed);
    return () => {
      scope.listeners.delete(changed);
    };
  }, [scope, recordSelectionVersion]);
  const pageQuestions = pdfPage
    ? (initial?.questions.filter((q) =>
        q.sourceText?.some(
          (s) => s.page === pdfPage && (s.unit ?? "page") === "page",
        ),
      ) ?? [])
    : [];
  const pageQuestion =
    pageQuestions.length === 1 ? pageQuestions[0] : undefined;
  const setField = (patch: Partial<Draft>) => {
    if (!selectionIsCurrent()) return;
    if ("question" in patch || "excerpt" in patch || "questionId" in patch) {
      const questionId =
        patch.questionId ??
        (draft.questionId ||
          (pdfPage
            ? pageQuestion
            : initial?.questions.find((q) => q.sourceText?.length)
          )?.questionId ||
          "");
      const rebinding = "questionId" in patch || !draft.questionId;
      const sourceSetId = rebinding
        ? (initial?.setId ?? "")
        : (draft.sourceSetId ?? "");
      const sourceSetRevision = rebinding
        ? (initial?.revision ?? "")
        : (draft.sourceSetRevision ?? "");
      // When a fragment is (re)bound, capture where it comes from so a later
      // regenerated set can be matched against the same passage. A
      // question-only or excerpt-only edit keeps the existing anchor.
      const boundQuestion = rebinding
        ? initial?.questions.find((q) => q.questionId === questionId)
        : undefined;
      const anchor = rebinding
        ? boundQuestion
          ? questionSourceAnchor(boundQuestion)
          : {
              sourcePage: undefined,
              sourceUnit: undefined,
              sourceText: undefined,
            }
        : {
            sourcePage: draft.sourcePage,
            sourceUnit: draft.sourceUnit,
            sourceText: draft.sourceText,
          };
      patch = {
        ...patch,
        questionId,
        sourceSetId,
        sourceSetRevision,
        ...anchor,
      };
      checkDrafts.set(
        questionKey,
        JSON.stringify([
          patch.question ?? draft.question,
          patch.excerpt ?? draft.excerpt,
          questionId,
          sourceSetId,
          sourceSetRevision,
          anchor.sourcePage ?? null,
          anchor.sourceUnit ?? null,
          anchor.sourceText ?? "",
        ]),
        JSON.stringify([
          "",
          "",
          questionId,
          sourceSetId,
          sourceSetRevision,
          anchor.sourcePage ?? null,
          anchor.sourceUnit ?? null,
          anchor.sourceText ?? "",
        ]),
      );
    }
    setDraft((value) => ({
      ...value,
      ...("questionId" in patch ? { reboundNote: undefined } : {}),
      ...patch,
    }));
  };
  const accept = (value: LearningSession) => {
    if (
      value.mode !== "understanding" ||
      value.source.selection.materialVersionId !== materialVersionId
    )
      throw new Error("Source mismatch");
    if (!selectionIsCurrent()) return value;
    setResumeReadFailed(false);
    const expectedQuestion =
      draft.question.trim() || "请解释我选中的这段资料。";
    if (
      value.understanding?.question === expectedQuestion &&
      value.source.selection.setId === draft.sourceSetId &&
      value.source.selection.setRevision === draft.sourceSetRevision &&
      value.source.selection.questionIds[0] === draft.questionId &&
      (value.understanding.excerpt ?? "") ===
        normalizeUnderstandingWhitespace(draft.excerpt)
    )
      checkDrafts.confirm(
        questionKey,
        JSON.stringify([
          draft.question,
          draft.excerpt,
          draft.questionId,
          draft.sourceSetId ?? "",
          draft.sourceSetRevision ?? "",
          draft.sourcePage ?? null,
          draft.sourceUnit ?? null,
          draft.sourceText ?? "",
        ]),
      );
    scope.remember(value, recordSelectionVersion);
    setPollState("active");
    setSession(value);
    setField({
      sessionId: value.sessionId,
      ...(value.sessionId !== draft.sessionId
        ? { action: "ask" as const }
        : {}),
      newQuestion: false,
      recordSelectionVersion,
    });
    return value;
  };
  useEffect(() => {
    if (!draft.open) return;
    const current = scope;
    if (!current) return;
    current.revive();
    let active = true;
    const readController = new AbortController();
    const readClient = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([
        current.controller.signal,
        readController.signal,
      ]),
    });
    const timeout = window.setTimeout(() => readController.abort(), 15000);
    void (async () => {
      let initialLoaded = false;
      current.revive();
      setBusy(true);
      setError("");
      setResumeReadFailed(false);
      setInitialReadState("loading");
      try {
        if (current.queue.hasPending) {
          try {
            const saved = await current.readPending();
            if (active) accept(saved);
          } catch (failure) {
            if (
              active &&
              current.queue.hasPending &&
              !(
                failure instanceof LearningClientError &&
                failure.code === "PENDING_OPERATION"
              )
            )
              setResumeReadFailed(true);
          }
        }
        const selectedAnotherRecord =
          recordSelectionVersion !== undefined &&
          draft.recordSelectionVersion !== recordSelectionVersion;
        if (initialSessionId && (!draft.newQuestion || selectedAnotherRecord)) {
          // The record can lead to a new follow-up session. On remount, resume
          // the confirmed current session rather than replacing it with the
          // original history selection.
          const saved = await readClient.session(
            selectedAnotherRecord
              ? initialSessionId
              : (draft.sessionId ??
                  scope.session?.sessionId ??
                  initialSessionId),
          );
          if (active) {
            accept(saved);
            setInitialReadState("ready");
          }
          return;
        }
        const value = await readClient.initial(
          materialVersionId,
          "understanding",
        );
        if (!active) return;
        initialLoaded = true;
        setInitial(value);
        setInitialReadState("ready");
        // Recover only a confirmed server session. Navigation never replays a
        // paid request; queued/running/unknown jobs are read-only until settled.
        const pointer = draft.sessionId ?? scope.session?.sessionId;
        const hasUncommittedLocalDraft = Boolean(
          checkDrafts.entries.get(questionKey) &&
          checkDrafts.entries.get(questionKey)!.text !==
            checkDrafts.entries.get(questionKey)!.saved,
        );
        const history =
          pointer ||
          hasUncommittedLocalDraft ||
          draft.newQuestion ||
          draft.question.trim() ||
          draft.excerpt
            ? null
            : await readClient.history(true);
        const id =
          pointer ??
          history?.find(
            (e) =>
              e.state === "active" &&
              e.summary?.materialVersionId === materialVersionId,
          )?.sessionId;
        if (id) {
          const saved = await readClient.session(id);
          if (active) {
            accept(saved);
            setInitialReadState("ready");
          }
        }
      } catch (failure) {
        if (active) {
          if (accessFailure(failure)) {
            clearRevokedSource();
            return;
          }
          setInitialReadState(initialLoaded ? "ready" : "failed");
          setResumeReadFailed(true);
          setError(
            initialLoaded
              ? "资料已读取，但讲解记录未能核对。请重新读取记录后继续。"
              : "资料或讲解记录读取未完成。输入仍保留，请重新读取。",
          );
        }
      } finally {
        window.clearTimeout(timeout);
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      readController.abort();
    };
    // Opening or changing material creates a fresh authenticated read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.open, accountId, csrfToken, materialVersionId, initialSessionId]);
  const pendingJob =
    session?.job &&
    ["queued", "running", "validated"].includes(session.job.state);
  useEffect(() => {
    const current = scope;
    if (!draft.open || !current || !session || !pendingJob) return;
    let active = true;
    let failures = 0;
    let timer: number;
    const poll = async () => {
      try {
        const value = await current.client.session(session.sessionId);
        if (active) {
          setPollState("active");
          accept(value);
        }
      } catch (failure) {
        if (!active) return;
        if (accessFailure(failure)) {
          clearRevokedSource();
          return;
        }
        failures++;
        setPollState(failures >= 3 ? "paused" : "retrying");
        // Retry reads only, serially and with a finite budget. A failed GET
        // never replays a paid request or changes an unknown job's delivery.
        if (failures < 3)
          timer = window.setTimeout(poll, 2000 * 2 ** (failures - 1));
      }
    };
    timer = window.setTimeout(poll, 2000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.open, session, pendingJob]);
  const sourceChanged = Boolean(
    !session &&
    initial &&
    draft.questionId &&
    (draft.sourceSetId !== initial.setId ||
      draft.sourceSetRevision !== initial.revision ||
      !initial.questions.some(
        (q) => q.questionId === draft.questionId && q.sourceText?.length,
      )),
  );
  const boundQuestion = initial?.questions.find(
    (q) => q.questionId === draft.questionId,
  );
  const followsPage = Boolean(pdfPage && !draft.pinned && !session);
  const pageChanged =
    followsPage && draft.questionId && !pageQuestions.includes(boundQuestion!);
  const sourceQuestion =
    session?.source.questions[0] ??
    (sourceChanged || (pdfPage && unverified === pdfPage)
      ? undefined
      : followsPage && (!draft.questionId || pageChanged)
        ? pageQuestion
        : draft.questionId
          ? boundQuestion
          : initial?.questions.find((q) => q.sourceText?.length));
  // Derive eligibility synchronously. During a page change the old excerpt
  // cannot be sent, even by a keyboard shortcut before effects run.
  useLayoutEffect(() => {
    if (!pageChanged || sourceChanged || !initial || lockedForRead()) return;
    setField({ questionId: pageQuestion?.questionId ?? "", excerpt: "" });
    function lockedForRead() {
      return busy || scope.working || initialReadState !== "ready";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pageChanged,
    sourceChanged,
    initial,
    pageQuestion,
    busy,
    scope.working,
    initialReadState,
    pdfPage,
  ]);
  // A regenerated set rebinds the draft to the same passage instead of
  // discarding it. Only an unambiguous match rebinds; anything else keeps
  // the existing "please reselect" state. Runs on the freshly loaded set,
  // using the anchor captured when the fragment was chosen.
  const rebindSource = useEffectEvent(() => {
    if (session || !initial || !draft.questionId || !sourceChanged) return;
    const matched = findReboundQuestion(initial, {
      questionId: draft.questionId,
      excerpt: draft.excerpt,
      sourcePage: draft.sourcePage,
      sourceUnit: draft.sourceUnit,
      sourceText: draft.sourceText,
    });
    if (!matched) return;
    const changedId = matched.questionId !== draft.questionId;
    const first = matched.sourceText?.[0];
    const location = first
      ? first.unit === "slide"
        ? `第 ${first.page} 张幻灯片`
        : first.unit === "document"
          ? `文档单位 ${first.page}`
          : first.unit === "image"
            ? `第 ${first.page} 张图片`
            : `第 ${first.page} 页`
      : "";
    setField({
      questionId: matched.questionId,
      reboundNote: changedId
        ? `题集已更新，已自动对应到同一段原文${location ? `（${location}）` : ""}，摘录已保留。`
        : undefined,
    });
  });
  useEffect(() => {
    rebindSource();
  }, [
    initial,
    session,
    sourceChanged,
    draft.questionId,
    draft.excerpt,
    draft.sourcePage,
    draft.sourceUnit,
    draft.sourceText,
  ]);
  const sourceMissingConfirmed =
    initialReadState === "ready" &&
    !busy &&
    !error &&
    !sourceChanged &&
    !pdfPage &&
    !sourceQuestion?.sourceText?.length;
  const readBlocked = !session && initialReadState !== "ready";
  const showQuestionControls =
    !readBlocked &&
    Boolean(
      session || !sourceMissingConfirmed || draft.question || draft.excerpt,
    );
  const explanationAnswer = session?.answers.find(
    (a) => a.grade?.understanding,
  );
  const explanation = explanationAnswer?.grade?.understanding;
  // A draft belongs to this account, material version, session, input and prompt.
  const checkKey = JSON.stringify([
    "check",
    materialVersionId,
    session?.sessionId ?? "",
    session?.source.questions[0]?.questionId ?? "",
    session?.understanding?.checkPrompt ?? "",
  ]);
  const answer = checkDrafts.entries.get(checkKey)?.text ?? "";
  const followupKey = JSON.stringify([
    "followup",
    materialVersionId,
    session?.sessionId ?? "",
    session?.source.questions[0]?.questionId ?? "",
    session?.understanding?.question ?? "",
  ]);
  const followup = checkDrafts.entries.get(followupKey)?.text ?? "";
  const checking = Boolean(
    session?.understanding?.checkPrompt && draft.action === "check",
  );
  useLayoutEffect(() => {
    if (!explanation) return;
    checkDrafts.restore(followupKey, 1000);
    if (session?.understanding?.checkPrompt)
      checkDrafts.restore(checkKey, 8000);
  }, [checkDrafts, checkKey, followupKey, explanation, session]);
  const checkAnswers =
    session?.answers.filter(
      (answer) => answer.answerId !== explanationAnswer?.answerId,
    ) ?? [];
  const protectedInput =
    scope.queue.hasPending ||
    scope.working ||
    (!session && Boolean(draft.question || draft.excerpt)) ||
    checkDrafts.dirty();
  useEffect(() => {
    onProtectionChange?.(
      protectedInput,
      JSON.stringify([
        draft.question,
        draft.excerpt,
        answer,
        followup,
        scope.queue.pendingOperationId,
      ]),
    );
  }, [
    protectedInput,
    draft.question,
    draft.excerpt,
    answer,
    followup,
    scope.queue.pendingOperationId,
    onProtectionChange,
  ]);
  useEffect(() => () => onProtectionChange?.(false), [onProtectionChange]);
  const uncertain =
    (!busy && scope.queue.pendingRoute === "grade") ||
    session?.job?.state === "unknown" ||
    (session?.job?.state === "queued" &&
      session.job.delivery === "possibly_sent") ||
    (!pendingJob && session?.job?.delivery === "possibly_sent") ||
    (session?.job?.state === "failed" && !session.job.delivery);
  const locked =
    busy ||
    resumeReadFailed ||
    scope.working ||
    !!pendingJob ||
    !!uncertain ||
    !!session?.readOnly ||
    session?.state === "archived";
  const lockReason =
    session?.state === "archived"
      ? "这次讲解已经归档，不能继续改这一条。点「问新问题」即可另开一条。"
      : resumeReadFailed
        ? "讲解记录还没核对上。先重试读取，避免再发一次请求。"
        : uncertain
          ? "结果还没确认，正在核对中。点“重新读取当前状态”查看最新结果，查看不会再扣额度。"
          : pendingJob
            ? explanation
              ? "正在核对理解检查，请稍等。"
              : "正在生成讲解，请稍等。确认前不要另开一条。"
            : session?.readOnly
              ? "当前是只读记录，不能在这里继续提问。"
              : "";
  // Progress display: one panel for the running chain and for polling.
  // It stays visible across the hand-off from the chain to polling, and the
  // elapsed time keeps counting. Titles for the queued/running/validated
  // and retrying/paused states are kept verbatim: the recovery suites
  // assert on them. data-understanding-phase carries only these UI phase
  // keys, never a raw job state.
  const progressPhaseKey =
    pollState === "paused"
      ? "paused"
      : pollState === "retrying"
        ? "rechecking"
        : progressStage === "submitting-question" ||
            progressStage === "submitting-check"
          ? "submitting"
          : progressStage === "generating"
            ? "generating"
            : progressStage === "grading"
              ? "grading"
              : session?.job?.state === "queued"
                ? "waiting"
                : session?.job?.state === "validated"
                  ? "saving"
                  : session?.job?.state === "running"
                    ? explanation
                      ? "grading"
                      : "generating"
                    : "working";
  const progressTitle =
    pollState === "paused"
      ? "自动核对已暂停"
      : pollState === "retrying"
        ? explanation
          ? "正在重新核对检查状态"
          : "正在重新核对讲解状态"
        : progressStage === "submitting-question"
          ? "正在提交问题"
          : progressStage === "submitting-check"
            ? "正在提交检查答案"
            : progressStage === "generating"
              ? "正在生成讲解"
              : progressStage === "grading"
                ? "正在批改检查"
                : session?.job?.state === "queued"
                  ? explanation
                    ? "等待检查理解"
                    : "等待生成讲解"
                  : session?.job?.state === "validated"
                    ? explanation
                      ? "正在保存检查结果"
                      : "正在保存讲解"
                    : explanation
                      ? "正在检查理解"
                      : "正在生成讲解";
  const progressDetail =
    pollState === "paused"
      ? "暂时无法读取结果。点下方按钮重新核对一次就行，不会重复提交，也不会再扣额度。"
      : pollState === "retrying"
        ? "状态读取中断，正在重试读取；不会重复调用模型。"
        : progressStage === "submitting-question"
          ? "正在保存问题和所选原文，请勿重复提交。"
          : progressStage === "submitting-check"
            ? "正在保存本次检查答案，请勿重复提交。"
            : explanation && progressStage !== "generating"
              ? "本次检查答案已保存，正在核对检查结果。"
              : "问题已保存，正在核对讲解结果。可从理解记录回到这次任务。";
  const run = async (work: (current: typeof scope) => Promise<void>) => {
    const current = scope;
    if (!current.begin()) return;
    beginPending(() => {
      setBusy(true);
      setError("");
    });
    try {
      await work(current);
    } catch (failure) {
      if (!current.controller.signal.aborted) {
        if (accessFailure(failure)) {
          clearRevokedSource();
          return;
        }
        if (failure instanceof ConfirmedUnsentGrade) accept(failure.session);
        setError(
          failure instanceof ConfirmedUnsentGrade
            ? "本次请求已确认未发送，输入已保留。请查看下方状态后再继续。"
            : failure instanceof RejectedUnsentGrade
              ? failure.code === "MODEL_DISABLED"
                ? "模型暂未启用，本次请求未发送。输入已保留，请稍后再试。"
                : "本次请求未发送，输入已保留。请核对问题与资料后再试。"
              : "操作结果未确认，输入仍保留。请在下方核对当前状态。",
        );
      }
    } finally {
      current.finish();
      if (!current.controller.signal.aborted) setBusy(false);
      setProgressStage(null);
    }
  };
  const perform = async (
    current: typeof scope,
    route: LearningRoute,
    input: LearningMutationInput,
    stillCurrent?: () => boolean,
    stage?: ProgressPhase,
  ) => {
    if (stage) setProgressStage(stage);
    const result = await current.queue.perform(
      route,
      input,
      route === "grade" ? { backgroundGrade: true } : undefined,
    );
    return stillCurrent && !stillCurrent()
      ? result.session
      : accept(result.session);
  };
  const generate = () =>
    run(async (current) => {
      if (generateBlockedReason || (!session && (!sourceQuestion || !initial)))
        return;
      let value = session;
      if (!value) {
        const question = draft.question.trim() || "请解释我选中的这段资料。";
        value = await perform(
          current,
          "open",
          {
            mode: "understanding",
            source: {
              materialVersionId,
              setId: initial!.setId,
              setRevision: initial!.revision,
              questionIds: [sourceQuestion!.questionId],
            },
            understanding: {
              question,
              ...(citationPage ? { citationPage } : {}),
              ...(draft.excerpt
                ? { excerpt: normalizeUnderstandingWhitespace(draft.excerpt) }
                : {}),
            },
          },
          undefined,
          "submitting-question",
        );
        if (!selectionIsCurrent()) return;
      }
      if (!value.answers.length)
        value = await perform(
          current,
          "answer",
          {
            sessionId: value.sessionId,
            expectedRevision: value.revision,
            questionId: value.source.questions[0].questionId,
            answer: value.understanding!.question,
          },
          undefined,
          "generating",
        );
      if (!selectionIsCurrent()) return;
      if (value.answers.at(-1)?.grade || value.job?.state === "unknown") return;
      await perform(
        current,
        "grade",
        {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
        },
        undefined,
        "generating",
      );
    });
  const submitFollowup = () =>
    run(async (current) => {
      if (
        !session ||
        !explanation ||
        !followup.trim() ||
        citationBlocked ||
        checking ||
        locked ||
        mode === "disabled" ||
        scope.queue.hasPending
      )
        return;
      const submittedFollowup = checkDrafts.entries.get(followupKey);
      if (!submittedFollowup) return;
      const followupIsCurrent = () =>
        selectionIsCurrent() &&
        checkDrafts.entries.get(followupKey)?.revision ===
          submittedFollowup.revision;
      // A follow-up is a new assisted explanation, never an answer to the check.
      // Carry the whole conversation thread: every earlier round (question,
      // explanation, check answers) plus this round, newest kept whole and
      // the oldest summarized first when the question budget runs out. The
      // thread rides inside the question, so no extra read or model call is
      // needed and the session stays a new one costing one credit.
      const question = followupPreview!.question;
      let value = await perform(
        current,
        "open",
        {
          mode: "understanding",
          source: session.source.selection,
          understanding: {
            question,
            parentSessionId: session.sessionId,
            ...(session.understanding?.citationPage
              ? { citationPage: session.understanding.citationPage }
              : {}),
            ...(session.understanding?.excerpt
              ? { excerpt: session.understanding.excerpt }
              : {}),
          },
        },
        followupIsCurrent,
        "submitting-question",
      );
      if (!followupIsCurrent()) return;
      if (!checkDrafts.clearIfRevision(followupKey, submittedFollowup.revision))
        return;
      value = await perform(
        current,
        "answer",
        {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
          questionId: value.source.questions[0].questionId,
          answer: value.understanding!.question,
        },
        undefined,
        "generating",
      );
      if (!selectionIsCurrent()) return;
      await perform(
        current,
        "grade",
        {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
        },
        undefined,
        "generating",
      );
    });
  const submitCheck = () =>
    run(async (current) => {
      if (
        !session?.understanding?.checkPrompt ||
        !answer.trim() ||
        citationBlocked ||
        !checking ||
        locked ||
        mode === "disabled" ||
        scope.queue.hasPending
      )
        return;
      let value = session;
      if (value.answers.at(-1)?.text !== answer || value.answers.at(-1)?.grade)
        value = await perform(
          current,
          "answer",
          {
            sessionId: value.sessionId,
            expectedRevision: value.revision,
            questionId: value.source.questions[0].questionId,
            answer,
          },
          undefined,
          "submitting-check",
        );
      if (value.answers.at(-1)?.text === answer)
        checkDrafts.confirm(checkKey, answer);
      if (!selectionIsCurrent()) return;
      await perform(
        current,
        "grade",
        {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
        },
        undefined,
        "grading",
      );
    });
  const refresh = () =>
    run(async (current) => {
      current.revive();
      if (current.queue.hasPending) {
        const result = await current.readPending();
        accept(result);
      } else if (
        initialSessionId &&
        recordSelectionVersion !== undefined &&
        draft.recordSelectionVersion !== recordSelectionVersion
      ) {
        accept(await current.client.session(initialSessionId));
      } else if (
        session ||
        draft.sessionId ||
        (initialSessionId && !draft.newQuestion)
      )
        accept(
          await current.client.session(
            session?.sessionId ?? draft.sessionId ?? initialSessionId!,
          ),
        );
      else {
        setInitialReadState("loading");
        setResumeReadFailed(false);
        let initialLoaded = false;
        const readController = new AbortController();
        const timeout = window.setTimeout(() => readController.abort(), 15000);
        const readClient = createLearningClient({
          accountId,
          csrfToken,
          signal: AbortSignal.any([
            current.controller.signal,
            readController.signal,
          ]),
        });
        try {
          setInitial(
            await readClient.initial(materialVersionId, "understanding"),
          );
          initialLoaded = true;
          setInitialReadState("ready");
          if (draft.newQuestion || draft.question.trim() || draft.excerpt)
            return;
          const history = await readClient.history(true);
          const found = history.find(
            (e) =>
              e.state === "active" &&
              e.summary?.materialVersionId === materialVersionId,
          );
          if (found) accept(await readClient.session(found.sessionId));
        } catch (failure) {
          if (accessFailure(failure)) {
            clearRevokedSource();
            return;
          }
          if (initialLoaded) {
            setInitialReadState("ready");
            setResumeReadFailed(true);
            setError("资料已读取，但讲解记录未能核对。请重新读取记录后继续。");
            return;
          }
          setInitialReadState("failed");
          throw failure;
        } finally {
          window.clearTimeout(timeout);
        }
      }
    });
  const startNewQuestion = (keepSource: boolean, copyFollowup = false) =>
    run(async (current) => {
      if (!session) return;
      setPickedWhileFixed(false);
      const available =
        initial ??
        (await current.client.initial(materialVersionId, "understanding"));
      if (!selectionIsCurrent()) return;
      if (!available) {
        setError("当前资料片段尚未准备好，请先准备资料片段。");
        return;
      }
      setInitial(available);
      setInitialReadState("ready");
      const retained = checkDrafts.entries.get(questionKey);
      if (retained && retained.text !== retained.saved) {
        const [
          question,
          excerpt,
          questionId,
          sourceSetId,
          sourceSetRevision,
          sourcePage,
          sourceUnit,
          sourceText,
        ] = JSON.parse(retained.text) as [
          string,
          string,
          string,
          string,
          string,
          number | null,
          string | null,
          string,
        ];
        scope.remember(null, recordSelectionVersion);
        setSession(null);
        setDraft({
          ...freshDraft(),
          open: true,
          newQuestion: true,
          recordSelectionVersion,
          question,
          excerpt,
          questionId,
          sourceSetId,
          sourceSetRevision,
          sourcePage: sourcePage ?? undefined,
          sourceUnit: sourceUnit ?? undefined,
          sourceText: sourceText || undefined,
        });
        setError("已恢复此记录下未提交的问题草稿，请核对资料片段后继续。");
        return;
      }
      setConfirmed("");
      setUnverified(undefined);
      setSourceQuery("");
      const questionId = keepSource
        ? session.source.questions[0].questionId
        : "";
      const excerpt = keepSource ? (session.understanding?.excerpt ?? "") : "";
      if (
        keepSource &&
        (available.setId !== session.source.selection.setId ||
          available.revision !== session.source.selection.setRevision ||
          !available.questions.some(
            (q) =>
              q.questionId === questionId &&
              q.sourceText?.some(
                (source) =>
                  !excerpt ||
                  normalizeUnderstandingWhitespace(source.text).includes(
                    normalizeUnderstandingWhitespace(excerpt),
                  ),
              ),
          ))
      ) {
        setError("当前资料片段已不可用，请点「问新问题」后重新选片段。");
        return;
      }
      scope.remember(null, recordSelectionVersion);
      setSession(null);
      const keepAnchor = keepSource
        ? questionSourceAnchor(session.source.questions[0])
        : {
            sourcePage: undefined,
            sourceUnit: undefined,
            sourceText: undefined,
          };
      setDraft({
        ...freshDraft(),
        open: true,
        newQuestion: true,
        recordSelectionVersion,
        question: copyFollowup ? followup : "",
        pinned: keepSource,
        questionId,
        excerpt,
        sourceSetId: keepSource ? available.setId : "",
        sourceSetRevision: keepSource ? available.revision : "",
        ...keepAnchor,
      });
      checkDrafts.set(
        questionKey,
        JSON.stringify([
          copyFollowup ? followup : "",
          excerpt,
          questionId,
          keepSource ? available.setId : "",
          keepSource ? available.revision : "",
          keepAnchor.sourcePage ?? null,
          keepAnchor.sourceUnit ?? null,
          keepAnchor.sourceText ?? "",
        ]),
        JSON.stringify([
          "",
          "",
          questionId,
          keepSource ? available.setId : "",
          keepSource ? available.revision : "",
          keepAnchor.sourcePage ?? null,
          keepAnchor.sourceUnit ?? null,
          keepAnchor.sourceText ?? "",
        ]),
      );
    });
  const query =
    normalizeUnderstandingWhitespace(sourceQuery).toLocaleLowerCase();
  const pageNumber = /^[1-9]\d{0,3}$/.test(query) ? Number(query) : null;
  // Search and navigation must agree even when a question spans multiple pages.
  const matchesSource = (source: { page: number; text: string }) =>
    !query ||
    (pageNumber
      ? source.page === pageNumber
      : normalizeUnderstandingWhitespace(source.text)
          .toLocaleLowerCase()
          .includes(query));
  const matches =
    initial?.questions.filter((q) => q.sourceText?.some(matchesSource)) ?? [];
  const selectSource = (questionId: string) => {
    const match = matches.find((q) => q.questionId === questionId);
    if (!match || locked || session) return;
    const source = match.sourceText?.find(matchesSource);
    if (source && (!source.unit || source.unit === "page"))
      navigate(source.page);
    if (questionId !== sourceQuestion?.questionId || draft.pinned || unverified)
      setField({ questionId, excerpt: "", pinned: false });
    setShowChoices(false);
    setUnverified(undefined);
    setSourceQuery("");
  };
  const rawQuestion = session?.understanding?.question ?? "";
  const followupContext = unpackUnderstandingFollowup(rawQuestion);
  const followupPreview =
    session && explanation ? understandingFollowup(session, followup) : null;
  const actualSources = session?.source.questions[0]?.sourceText ?? [];
  const excerpt = session?.understanding?.excerpt;
  const citationPages = Array.from(
    new Set(
      sourceQuestion?.sourceText
        ?.filter((s) => (s.unit ?? "page") === "page")
        .map((s) => s.page) ?? [],
    ),
  );
  const citationPage =
    citationPages.length === 1 ? citationPages[0] : undefined;
  const citationLabel = citationPages.map((n) => "第 " + n + " 页").join("、");
  const currentText = !session
    ? draft.question
    : explanation
      ? checking
        ? ""
        : followup
      : (followupContext?.question ?? rawQuestion);
  // Only literal page references prompt a choice. Quantities, equations and
  // comparative questions are never rejected on the strength of a number.
  const pagesMentioned = [
    ...currentText.matchAll(/第\s*(\d{1,4})\s*页|\bpage\s+(\d{1,4})\b/giu),
  ]
    .map((match) => Number(match[1] ?? match[2]))
    .filter((n) => n > 0);
  const otherPage = pagesMentioned.find((n) => !citationPages.includes(n));
  const conflict =
    citationPages.length > 0 &&
    Boolean(
      pickedWhileFixed ||
      (pdfPage && !citationPages.includes(pdfPage)) ||
      otherPage,
    );
  const confirmationKey = JSON.stringify([
    session?.sessionId,
    checking,
    pdfPage,
    sourceQuestion?.questionId,
    draft.excerpt,
    currentText,
  ]);
  const citationBlocked =
    (conflict && confirmed !== confirmationKey) ||
    Boolean(pdfPage && query) ||
    Boolean(pageChanged) ||
    Boolean(pdfPage && unverified === pdfPage);
  const switchToPage = (page: number) => {
    navigate(page);
    if (session) {
      void startNewQuestion(false, !checking);
      return;
    }
    const candidates =
      initial?.questions.filter((q) =>
        q.sourceText?.some(
          (s) => s.page === page && (s.unit ?? "page") === "page",
        ),
      ) ?? [];
    setField({
      questionId: candidates.length === 1 ? candidates[0].questionId : "",
      excerpt: "",
      pinned: false,
    });
    setShowChoices(candidates.length > 1);
  };
  const readerPick = (page: number, id?: string, selected?: string) => {
    if (locked) return;
    navigate(page);
    if (session || draft.pinned) {
      setPickedWhileFixed(true);
      return;
    }
    const question = initial?.questions.find((q) =>
      q.sourceText?.some(
        (s) =>
          s.page === page &&
          (s.unit ?? "page") === "page" &&
          (selected
            ? normalizeUnderstandingWhitespace(s.text).includes(selected)
            : q.questionId === id),
      ),
    );
    if (!question || (selected && selected.length > 4000)) {
      setField({ questionId: "", excerpt: "" });
      setUnverified(page);
      return;
    }
    const text = normalizeUnderstandingWhitespace(
      question.sourceText!.find((s) => s.page === page)!.text,
    );
    const sentence =
      query && !pageNumber
        ? splitUnderstandingSentences(text)
            .find((part) => part.text.toLocaleLowerCase().includes(query))
            ?.text.trim()
        : undefined;
    setField({
      questionId: question.questionId,
      excerpt: selected ?? sentence ?? text,
    });
    setShowChoices(false);
  };
  const citationNotice = (pdfPage || citationPages.length > 0) &&
    !readBlocked && (
      <div className="understanding-citation" aria-live="polite">
        <strong>
          {pdfPage && (
            <>
              正在看第 {pdfPage} 页
              {pageCount ? "（共 " + pageCount + " 页）" : ""} ·{" "}
            </>
          )}
          {citationLabel
            ? (draft.pinned || session ? "已固定 · " : "") +
              "将引用" +
              citationLabel
            : "未选择引用"}
        </strong>
        {pdfPage && !session && !sourceChanged && !sourceQuestion && (
          <>
            <p>
              {unverified === pdfPage
                ? "所选文字无法与这一页已核验的原文匹配。"
                : pageQuestions.length > 1
                  ? "本页有多个片段，请选择一段。"
                  : "第 " + pdfPage + " 页没有可用的讲解片段。"}
              你的问题已保留，尚未发送，不占额度。
            </p>
            <div className="understanding-actions">
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => {
                  readingArea.current
                    ?.querySelector<HTMLElement>(".pdf-pages")
                    ?.focus();
                  readingArea.current?.scrollIntoView({ block: "nearest" });
                }}
              >
                从第 {pdfPage} 页选原文
              </Button>
              <Button
                variant="ghost"
                disabled={locked || !initial}
                onClick={() => {
                  setShowChoices(true);
                  requestAnimationFrame(() => sourceSelect.current?.focus());
                }}
              >
                改选讲解片段
              </Button>
              <Button
                variant="ghost"
                disabled={locked}
                onClick={() => {
                  setShowChoices(false);
                  setConfirmed("");
                  questionInput.current?.focus();
                }}
              >
                取消
              </Button>
            </div>
            <small>
              在阅读器划选文字后会与已保存的本页原文核对。图片或缺失的文字需先补识别。
            </small>
            {onPrepareQuestions && !pageQuestions.length && (
              <Button variant="ghost" onClick={onPrepareQuestions}>
                去补识别或生成练习题
              </Button>
            )}
          </>
        )}
        {pdfPage && !session && sourceQuestion && (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => {
                if (draft.pinned) switchToPage(pdfPage);
                else
                  setField({
                    questionId: sourceQuestion.questionId,
                    pinned: true,
                  });
              }}
            >
              {draft.pinned ? "跟随当前页" : "固定这段原文"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              aria-expanded={showChoices}
              onClick={() => {
                setShowChoices(!showChoices);
                if (!showChoices)
                  requestAnimationFrame(() => sourceSelect.current?.focus());
              }}
            >
              {showChoices ? "收起片段列表" : "改选讲解片段"}
            </Button>
          </>
        )}
        {conflict && (
          <div>
            {otherPage && <p>问题中提到了第 {otherPage} 页。</p>}
            <p>
              {pickedWhileFixed
                ? "引用已固定，刚才的选择只定位到阅读页。要引用新文字，请切换到该页后重新选取。"
                : "引用与当前页或问题不一致。"}
              {confirmed === confirmationKey
                ? "已确认沿用固定引用。"
                : "确认前不会发送或占用额度。"}
            </p>
            <div className="understanding-actions">
              {pdfPage && (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() =>
                    switchToPage(
                      otherPage && pageCount && otherPage <= pageCount
                        ? otherPage
                        : pdfPage,
                    )
                  }
                >
                  {session
                    ? "按所选页问新问题"
                    : "改用第 " +
                      (otherPage && pageCount && otherPage <= pageCount
                        ? otherPage
                        : pdfPage) +
                      " 页"}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={locked}
                aria-pressed={confirmed === confirmationKey}
                onClick={() =>
                  setConfirmed(
                    confirmed === confirmationKey ? "" : confirmationKey,
                  )
                }
              >
                {confirmed === confirmationKey ? "已确认引用" : "确认引用"}
                {citationLabel}
              </Button>
            </div>
          </div>
        )}
        {pdfPage && query && <p>请点选搜索结果，或取消搜索后继续。</p>}
      </div>
    );
  const generateBlockedReason =
    mode === "disabled"
      ? "当前模型未启用，输入仍保留。"
      : citationBlocked
        ? "请先核对引用原文。"
        : locked
          ? lockReason || "正在处理，请稍候。"
          : !session &&
              query &&
              !matches.some((q) => q.questionId === sourceQuestion?.questionId)
            ? "请先选择匹配的片段，或清除搜索继续使用当前片段。"
            : !sourceQuestion?.sourceText?.length
              ? "还没有可讲解的文字。"
              : !session && !draft.question.trim() && !draft.excerpt
                ? "请先选一段原文，或写下你的问题。"
                : scope.queue.hasPending
                  ? "还有未完成的操作，请先核对或重试。"
                  : "";
  const progress =
    (pendingJob && !uncertain) || progressStage ? (
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="understanding-progress"
        aria-label={
          explanation && progressStage !== "submitting-question"
            ? "理解检查处理状态"
            : "讲解处理状态"
        }
        data-understanding-phase={progressPhaseKey}
      >
        <strong>{progressTitle}</strong>
        <p>{progressDetail}</p>
        <ProgressElapsed />
        {pollState === "paused" && pendingJob && !uncertain && (
          <Button disabled={busy} onClick={() => void refresh()}>
            <ControlIcon icon={RefreshCw} />
            重新核对一次
          </Button>
        )}
      </div>
    ) : null;
  const usedSource = session && (
    <details className="understanding-used-source" open>
      <DisclosureSummary>本次使用的资料原文</DisclosureSummary>
      <p>
        {materialName ?? "当前课程资料"} ·
        以下是随请求提供的资料片段，不代表整份资料。
      </p>
      {excerpt && (
        <>
          <p>你选中的文字：</p>
          <blockquote>{excerpt}</blockquote>
        </>
      )}
      {actualSources.length > 0 ? (
        actualSources.map((source, index) => (
          <div key={index}>
            <strong>
              {source.unit === "slide"
                ? `第 ${source.page} 张幻灯片`
                : source.unit === "document"
                  ? `文档单位 ${source.page}（非页码）`
                  : source.unit === "image"
                    ? `第 ${source.page} 张图片`
                    : `第 ${source.page} 页`}
            </strong>
            <blockquote>{source.text}</blockquote>
          </div>
        ))
      ) : (
        <p>来源文字暂不可用，请回到原资料核对。</p>
      )}
    </details>
  );
  const conversation = (
    <section className="material-understanding" aria-label="帮我理解当前资料">
      {(!embedded || !inRecord) && (
        <div className="understanding-toolbar">
          {!embedded && (
            <Button
              variant="outline"
              onClick={() => setField({ open: !draft.open })}
              aria-expanded={draft.open}
            >
              <ControlIcon icon={CircleHelp} />
              帮我理解
            </Button>
          )}
          {!inRecord && (
            <a
              className="understanding-record-link"
              href="/history?hmode=understanding"
              onClick={(event) => {
                if (
                  onViewRecord &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  onViewRecord();
                }
              }}
            >
              理解记录
            </a>
          )}
        </div>
      )}
      {draft.open && accessDenied && (
        <div className="understanding-read-state" role="alert">
          登录状态或资料权限已变化，已隐藏资料。请重新登录或确认权限后刷新页面。
        </div>
      )}
      {draft.open && !accessDenied && (
        <div className="understanding-content">
          {session && (
            <div className="understanding-new">
              <strong>
                {pdfPage && citationLabel
                  ? "正在看第 " + pdfPage + " 页 · 已固定" + citationLabel
                  : "本次对话"}
              </strong>
              <Button
                variant="outline"
                disabled={
                  scope.queue.hasPending ||
                  busy ||
                  scope.working ||
                  !!pendingJob ||
                  !!uncertain ||
                  resumeReadFailed
                }
                onClick={() => void startNewQuestion(false)}
              >
                <ControlIcon icon={Plus} />
                问新问题
              </Button>
              {session.state !== "archived" && (
                <Button
                  variant="ghost"
                  disabled={scope.queue.hasPending || locked}
                  onClick={() => void startNewQuestion(true)}
                >
                  沿用原文另问
                </Button>
              )}
            </div>
          )}
          <h3>{materialName ?? "帮我理解"}</h3>
          {readBlocked && (
            <div
              className="understanding-read-state"
              role={initialReadState === "failed" ? "alert" : "status"}
            >
              <h3>
                {initialReadState === "failed"
                  ? "资料尚未就绪"
                  : "正在读取资料"}
              </h3>
              <p>
                {initialReadState === "failed"
                  ? "读取未完成，当前不能开始讲解。"
                  : "正在核对可用资料片段。"}
              </p>
              {initialReadState === "failed" && (
                <Button disabled={busy} onClick={() => void refresh()}>
                  <ControlIcon icon={RefreshCw} />
                  重新读取资料
                </Button>
              )}
              {(draft.question || draft.excerpt) && (
                <details className="understanding-retained" open>
                  <DisclosureSummary>保留的输入</DisclosureSummary>
                  {draft.excerpt && <p>已选片段：{draft.excerpt}</p>}
                  <label>
                    你的问题
                    <textarea
                      aria-label="保留的资料问题"
                      value={draft.question}
                      placeholder="对选中的课件内容有疑问？在这里输入……"
                      onChange={(event) =>
                        setField({ question: event.target.value })
                      }
                    />
                  </label>
                </details>
              )}
            </div>
          )}
          {!readBlocked && resumeReadFailed && (
            <div className="understanding-read-state" role="alert">
              <p>资料已读取，但讲解记录尚未核对。为避免重复提交，请先重试。</p>
              <Button disabled={busy} onClick={() => void refresh()}>
                <ControlIcon icon={RefreshCw} />
                重试读取讲解记录
              </Button>
            </div>
          )}
          {!readBlocked && (
            <p className="understanding-muted">
              内容交给 AI 服务（
              {mode === "synthetic" ? "合成测试" : <ModelProviderName />}
              ）。讲解和检查各占用一次练习额度。
            </p>
          )}
          {lockReason && !pendingJob && (
            <div className="understanding-read-state" role="status">
              <p>{lockReason}</p>
            </div>
          )}
          {originalId && (
            <a
              className="understanding-original-link"
              href={
                "/api/local/v2/materials/original?originalId=" +
                encodeURIComponent(originalId)
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              查看原资料
            </a>
          )}
          {!readBlocked &&
            !session &&
            initial?.questions.some((q) => q.sourceText?.length) &&
            (!pdfPage || showChoices || sourceChanged) && (
              <div className="understanding-locator">
                {!pdfPage && (
                  <label>
                    定位原文
                    <input
                      type="search"
                      ref={sourceInput}
                      value={sourceQuery}
                      maxLength={120}
                      disabled={locked}
                      aria-label="输入页码或搜索原文"
                      placeholder="输入页码或搜索原文"
                      onKeyDown={(event) => {
                        if (
                          event.key !== "Enter" ||
                          event.nativeEvent.isComposing
                        )
                          return;
                        event.preventDefault();
                        if (matches.length === 1)
                          selectSource(matches[0].questionId);
                      }}
                      onChange={(event) => setSourceQuery(event.target.value)}
                    />
                  </label>
                )}
                <label>
                  当前资料片段
                  <select
                    aria-label="当前资料页或片段"
                    ref={sourceSelect}
                    value={
                      matches.some(
                        (q) => q.questionId === sourceQuestion?.questionId,
                      )
                        ? sourceQuestion?.questionId
                        : ""
                    }
                    disabled={locked || !matches.length}
                    onChange={(event) => selectSource(event.target.value)}
                  >
                    <option value="" disabled>
                      {sourceChanged
                        ? "资料已变化，请重新选择片段"
                        : matches.length
                          ? `选择匹配片段（${matches.length}）`
                          : "未找到可用片段"}
                    </option>
                    {matches.map((q) => (
                      <option key={q.questionId} value={q.questionId}>
                        {q.prompt.startsWith("第 ")
                          ? `${q.prompt}：${normalizeUnderstandingWhitespace(q.sourceText![0].text).slice(0, 80)}`
                          : `${q.sourceText![0].unit ?? "page"} ${q.sourceText![0].page}: ${normalizeUnderstandingWhitespace(q.sourceText![0].text).slice(0, 100)}`}
                      </option>
                    ))}
                  </select>
                </label>
                {!pdfPage && query && (
                  <p role="status">
                    {matches.length
                      ? `找到 ${matches.length} 个片段`
                      : "未找到匹配文字，当前片段未改变。"}
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={locked}
                      onClick={() => {
                        setSourceQuery("");
                        sourceInput.current?.focus();
                      }}
                    >
                      清除原文搜索
                    </Button>
                    {matches.length === 1 && (
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={locked}
                        onClick={() => selectSource(matches[0].questionId)}
                      >
                        定位片段
                      </Button>
                    )}
                    {pageNumber &&
                      originalId &&
                      initial.questions.some((q) =>
                        q.sourceText?.some((s) => !s.unit || s.unit === "page"),
                      ) && (
                        <a
                          target="_blank"
                          rel="noopener noreferrer"
                          href={
                            "/api/local/v2/materials/original?originalId=" +
                            encodeURIComponent(originalId) +
                            "#page=" +
                            pageNumber
                          }
                        >
                          查看原件第 {pageNumber} 页
                        </a>
                      )}
                  </p>
                )}
              </div>
            )}
          {!readBlocked &&
            !session &&
            initial?.questions.some((q) => q.sourceText?.length) && (
              <p className="understanding-muted">
                讲解仅使用所选片段，可能不覆盖整份资料。
              </p>
            )}
          {!session && draft.newQuestion && (
            <p className="understanding-muted">
              {draft.pinned ? "引用不变，不带旧对话。" : "新问题不带旧对话。"}
            </p>
          )}
          {sourceChanged && (
            <p className="understanding-alert" role="alert">
              原资料片段或题集已变化，请重新选择片段；问题草稿仍保留。
            </p>
          )}
          {draft.reboundNote && !sourceChanged && (
            <p className="understanding-muted" role="status">
              {draft.reboundNote}
            </p>
          )}
          {!pdfPage && !session && draft.excerpt && !sourceChanged && (
            <p>切换资料片段会清除当前选中的原文，问题会保留。</p>
          )}
          {!session && !readBlocked && sourceQuestion?.sourceText?.length && (
            <Button
              className="understanding-jump-question"
              variant="outline"
              onClick={() => questionInput.current?.focus()}
            >
              <ControlIcon icon={ArrowDown} />
              跳到提问输入框
            </Button>
          )}
          {!session && !readBlocked && sourceQuestion?.sourceText?.length ? (
            <div aria-label="资料原文">
              <h4>选择要讲解的原文</h4>
              <p className="understanding-muted">
                点一下句子即可选中整句，也可直接划选一段文字；已选内容会显示在下方。
              </p>
              {sourceQuestion.sourceText.map((text, index) => (
                <div key={index} className="understanding-source">
                  <strong>
                    {text.unit === "slide"
                      ? `第 ${text.page} 张幻灯片`
                      : text.unit === "document"
                        ? `文档单位 ${text.page}（非页码）`
                        : text.unit === "image"
                          ? `第 ${text.page} 张图片`
                          : `第 ${text.page} 页`}
                  </strong>
                  <blockquote
                    onClick={(event) => {
                      // 点按选句：手机上精细划选难，用点击位置的插入点定位
                      // 到所在句子，整句设为摘录。已有非空划选时交给
                      // onMouseUp/onTouchEnd 处理，避免拖选后 click 覆盖它。
                      if (session || locked) return;
                      const selection = window.getSelection();
                      if (selection && !selection.isCollapsed) return;
                      const point =
                        document.caretRangeFromPoint?.(
                          event.clientX,
                          event.clientY,
                        ) ??
                        ((
                          document as unknown as {
                            caretPositionFromPoint?: (
                              x: number,
                              y: number,
                            ) => { offsetNode: Node; offset: number } | null;
                          }
                        ).caretPositionFromPoint?.(
                          event.clientX,
                          event.clientY,
                        ) as unknown as Range | null) ??
                        null;
                      const caretNode = point
                        ? "startContainer" in point
                          ? point.startContainer
                          : (point as unknown as { offsetNode: Node })
                              .offsetNode
                        : null;
                      const caretOffset = point
                        ? "startOffset" in point
                          ? point.startOffset
                          : (point as unknown as { offset: number }).offset
                        : 0;
                      if (!caretNode) return;
                      // blockquote 内是纯文本，把插入点换算成在 text.text
                      // 里的全局偏移，再定位到所在句子。
                      const walker = document.createTreeWalker(
                        event.currentTarget,
                        NodeFilter.SHOW_TEXT,
                      );
                      let offset = -1;
                      let walked = 0;
                      let node = walker.nextNode();
                      while (node) {
                        if (node === caretNode) {
                          offset = walked + caretOffset;
                          break;
                        }
                        walked += node.textContent?.length ?? 0;
                        node = walker.nextNode();
                      }
                      if (offset < 0) return;
                      const sentences = splitUnderstandingSentences(text.text);
                      const sentence =
                        sentences.find(
                          (item) => offset >= item.start && offset < item.end,
                        ) ?? sentences[sentences.length - 1];
                      if (!sentence) return;
                      const excerpt = normalizeUnderstandingWhitespace(
                        sentence.text,
                      );
                      if (excerpt) setField({ excerpt });
                    }}
                    onTouchEnd={(event) => {
                      const target = event.currentTarget;
                      window.setTimeout(() => {
                        const selection = window.getSelection();
                        const selected = normalizeUnderstandingWhitespace(
                          selection?.toString() ?? "",
                        );
                        if (
                          !session &&
                          !locked &&
                          selected &&
                          normalizeUnderstandingWhitespace(text.text).includes(
                            selected,
                          ) &&
                          target.contains(selection?.anchorNode ?? null) &&
                          target.contains(selection?.focusNode ?? null)
                        )
                          setField({
                            excerpt: normalizeUnderstandingWhitespace(selected),
                          });
                      }, 0);
                    }}
                    onMouseUp={(event) => {
                      if (session || locked) return;
                      const selection = window.getSelection();
                      const selected = selection?.toString().trim() ?? "";
                      if (
                        selected &&
                        normalizeUnderstandingWhitespace(text.text).includes(
                          normalizeUnderstandingWhitespace(selected),
                        ) &&
                        event.currentTarget.contains(
                          selection?.anchorNode ?? null,
                        ) &&
                        event.currentTarget.contains(
                          selection?.focusNode ?? null,
                        )
                      )
                        setField({
                          excerpt: normalizeUnderstandingWhitespace(selected),
                        });
                    }}
                  >
                    {text.text}
                  </blockquote>
                  {!session && (
                    <Button
                      variant="ghost"
                      disabled={locked}
                      onClick={() => setField({ excerpt: text.text })}
                    >
                      <ControlIcon icon={Check} />
                      使用这一段
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            !session &&
            sourceMissingConfirmed && (
              <div className="understanding-empty-next" role="status">
                <h4>暂无课件原文</h4>
                <p>暂无课件原文。请先完成出题准备，即可选择对应段落提问。</p>
                {onPrepareQuestions ? (
                  <Button onClick={onPrepareQuestions}>
                    <ControlIcon icon={Sparkles} />
                    去补识别或生成练习题
                  </Button>
                ) : (
                  <p>当前没有补识别入口，请打开回忆练习或课程资料后再试。</p>
                )}
              </div>
            )
          )}
          {!session && showQuestionControls && (
            <>
              {citationNotice}
              {draft.excerpt && !pageChanged && !sourceChanged && (
                <div className="understanding-excerpt">
                  <p>已选择：{draft.excerpt}</p>
                  <Button
                    variant="ghost"
                    disabled={locked}
                    title={locked ? lockReason || "当前不能改选择" : undefined}
                    onClick={() => setField({ excerpt: "" })}
                  >
                    <ControlIcon icon={X} />
                    清除选择
                  </Button>
                </div>
              )}
              <label>
                你想理解什么？
                <textarea
                  ref={questionInput}
                  aria-label="针对当前资料的问题"
                  value={draft.question}
                  maxLength={2000}
                  disabled={locked}
                  placeholder="对选中的课件内容有疑问？在这里输入，AI 将为你解答…… (可按 ⌘Enter / Ctrl+Enter 快捷发送)"
                  onChange={(event) => {
                    setConfirmed("");
                    setField({ question: event.target.value });
                  }}
                  onKeyDown={(event) => {
                    if (!isModEnter(event)) return;
                    event.preventDefault();
                    if (generateBlockedReason) return;
                    void generate();
                  }}
                />
                <NearLimitHint value={draft.question} max={2000} />
              </label>
            </>
          )}
          {session && (
            <div className="understanding-question">
              <p>
                {followupContext ? "你的追问：" : "你的问题："}
                {followupContext?.question ?? rawQuestion}
              </p>
              {followupContext && (
                <details open={session.job?.state === "failed" || uncertain}>
                  <DisclosureSummary>
                    上次问答摘要
                    {followupContext.thread.length > 1
                      ? `（共带上 ${followupContext.thread.length} 轮问答）`
                      : ""}
                  </DisclosureSummary>
                  {followupContext.thread.map((round, index) => (
                    <div key={index}>
                      <p>上次问题摘要：{round.question}</p>
                      <p>上次讲解摘要：{round.explanation}</p>
                      {round.checks.map((text, i) => (
                        <p key={i}>理解检查 · {text}</p>
                      ))}
                    </div>
                  ))}
                  {followupContext.thread.length > 1 && (
                    <p>
                      共带上 {followupContext.thread.length} 轮问答
                      {followupContext.summarizedRounds > 0 &&
                        `，其中最早 ${followupContext.summarizedRounds} 轮已摘要`}
                      {followupContext.omittedRounds > 0 &&
                        `，最早 ${followupContext.omittedRounds} 轮已省略`}
                      。
                    </p>
                  )}
                </details>
              )}
            </div>
          )}
          {session && !explanation && (
            <>
              {citationNotice}
              {usedSource}
            </>
          )}
          {!explanation && showQuestionControls && (
            <>
              <Button
                disabled={Boolean(generateBlockedReason)}
                title={generateBlockedReason || undefined}
                onClick={() => void generate()}
                {...actionPendingProps(busy && !explanation)}
              >
                <ControlIcon
                  icon={session?.job?.state === "failed" ? RefreshCw : Sparkles}
                />
                <ActionPendingLabel
                  pending={busy && !explanation}
                  pendingLabel="正在生成讲解…"
                >
                  {mode === "synthetic"
                    ? "生成合成讲解"
                    : session?.job?.state === "failed"
                      ? "重试"
                      : session
                        ? "继续生成讲解"
                        : draft.excerpt
                          ? "解释这句话 · 1 次"
                          : "解释这段资料 · 1 次"}
                </ActionPendingLabel>
              </Button>
              {progress}
              {generateBlockedReason &&
                generateBlockedReason !== lockReason && (
                  <p className="understanding-disabled-reason">
                    {generateBlockedReason}
                  </p>
                )}
              <p className="understanding-muted">
                本次讲解占 1 次练习额度；随后做理解检查再占 1 次。每次追问另占 1
                次。
              </p>
            </>
          )}
          {explanation && (
            <>
              <div className="understanding-result" aria-label="AI解释">
                <h4>AI 解释</h4>
                <StudyText>{explanation.explanation}</StudyText>
              </div>
              {usedSource}
              {explanation.example && (
                <div className="understanding-example" aria-label="补充例子">
                  <h4>补充例子 · AI 假设情境，非资料原文</h4>
                  <details>
                    <DisclosureSummary>查看例子</DisclosureSummary>
                    <StudyText>{explanation.example}</StudyText>
                  </details>
                </div>
              )}
              <p className="understanding-limitation">
                资料可确认范围：
                <StudyText>{explanation.limitation}</StudyText>{" "}
                请对照实际来源核对。
              </p>
              <div
                className="understanding-actions"
                aria-label="讲解后的下一步"
              >
                <Button
                  type="button"
                  variant={!checking ? "default" : "outline"}
                  aria-pressed={!checking}
                  disabled={busy || !!pendingJob}
                  onClick={() => {
                    setConfirmed("");
                    setField({ action: "ask" });
                  }}
                >
                  接着问 AI
                </Button>
                {session?.understanding?.checkPrompt && (
                  <Button
                    type="button"
                    variant={checking ? "default" : "outline"}
                    aria-pressed={checking}
                    disabled={busy || !!pendingJob}
                    onClick={() => {
                      setConfirmed("");
                      setField({ action: "check" });
                    }}
                  >
                    测一下
                  </Button>
                )}
              </div>
              {!session?.understanding?.checkPrompt && (
                <p role="status">
                  原文不足以检查这次疑问，请先补选相关原文再问。
                </p>
              )}
              {citationNotice}
              <small className="understanding-muted" role="status">
                {checkDrafts.memoryOnly.has(followupKey) ||
                checkDrafts.memoryOnly.has(checkKey)
                  ? "浏览器无法保存草稿，刷新前请先复制。"
                  : "提问和检查草稿分开保留在本机此标签页，未同步。"}
              </small>
              {!checking ? (
                <>
                  <label>
                    继续追问
                    <textarea
                      aria-label="继续追问"
                      maxLength={1000}
                      disabled={locked}
                      value={followup}
                      placeholder="针对刚才的解答还有哪里不清楚？继续在此追问…… (可按 ⌘Enter / Ctrl+Enter 快捷发送)"
                      onChange={(event) => {
                        setConfirmed("");
                        checkDrafts.set(followupKey, event.target.value, "");
                      }}
                      onKeyDown={(event) => {
                        if (!isModEnter(event)) return;
                        event.preventDefault();
                        if (
                          citationBlocked ||
                          locked ||
                          mode === "disabled" ||
                          !followup.trim() ||
                          scope.queue.hasPending
                        )
                          return;
                        void submitFollowup();
                      }}
                    />
                    <small className="char-limit-hint">
                      {followup.length} / 1000
                    </small>
                  </label>
                  <Button
                    disabled={
                      citationBlocked ||
                      locked ||
                      mode === "disabled" ||
                      !followup.trim() ||
                      !!scope.queue.hasPending
                    }
                    title={
                      locked
                        ? lockReason || "当前不能追问"
                        : mode === "disabled"
                          ? "当前模型未启用，输入仍保留。"
                          : !followup.trim()
                            ? "请先写下要追问的内容。"
                            : scope.queue.hasPending
                              ? "还有未完成的操作，请先核对或重试。"
                              : undefined
                    }
                    onClick={() => void submitFollowup()}
                  >
                    <ControlIcon icon={Sparkles} />
                    生成追问讲解
                  </Button>
                  <p className="understanding-muted">
                    每次追问占 1 次练习额度，将结合当前上下文继续深入解答。
                  </p>
                  {followupPreview && (
                    <details
                      className="understanding-muted"
                      onToggle={(event) =>
                        setPreviewOpen(event.currentTarget.open)
                      }
                    >
                      <DisclosureSummary>
                        本次追问将带上之前 {followupPreview.includedRounds}{" "}
                        轮问答
                        {followupPreview.summarizedRounds
                          ? "（已摘要 " +
                            followupPreview.summarizedRounds +
                            " 轮）"
                          : ""}
                        {followupPreview.omittedRounds
                          ? "（已省略 " +
                            followupPreview.omittedRounds +
                            " 轮）"
                          : ""}
                      </DisclosureSummary>
                      {previewOpen &&
                        unpackUnderstandingFollowup(
                          followupPreview.question,
                        )?.thread.map((round, i) => (
                          <div key={i}>
                            <p>问题 · {round.question}</p>
                            <p>讲解 · {round.explanation}</p>
                            {round.checks.map((text, j) => (
                              <p key={j}>检查 · {text}</p>
                            ))}
                          </div>
                        ))}
                    </details>
                  )}
                  {mode === "disabled" && (
                    <p className="understanding-disabled-reason">
                      当前模型未启用，输入仍保留。
                    </p>
                  )}
                </>
              ) : (
                <>
                  <label>
                    <strong>理解检查 · 有讲解辅助</strong>
                    <StudyText>
                      {session?.understanding?.checkPrompt ?? ""}
                    </StudyText>
                    <textarea
                      aria-label="理解检查答案"
                      value={answer}
                      maxLength={8000}
                      disabled={locked}
                      placeholder="用自己的话写下你的理解，点击下方按钮再提交。"
                      onChange={(event) =>
                        checkDrafts.set(
                          checkKey,
                          event.target.value,
                          checkAnswers.at(-1)?.text ?? "",
                        )
                      }
                    />
                    <NearLimitHint value={answer} max={8000} />
                  </label>
                  <Button
                    variant="outline"
                    disabled={
                      citationBlocked ||
                      locked ||
                      mode === "disabled" ||
                      !answer.trim() ||
                      !!scope.queue.hasPending
                    }
                    title={
                      locked
                        ? lockReason || "当前不能提交检查"
                        : mode === "disabled"
                          ? "当前模型未启用，输入仍保留。"
                          : !answer.trim()
                            ? "请先写下你的理解。"
                            : scope.queue.hasPending
                              ? "还有未完成的操作，请先核对或重试。"
                              : undefined
                    }
                    onClick={() => void submitCheck()}
                  >
                    <ControlIcon icon={Save} />
                    <ActionPendingLabel
                      pending={
                        progressStage === "submitting-check" ||
                        progressStage === "grading" ||
                        !!pendingJob
                      }
                      pendingLabel="正在检查理解…"
                    >
                      保存并检查我的理解
                    </ActionPendingLabel>
                  </Button>
                  <p className="understanding-muted">
                    提交检查占 1 次练习额度。
                  </p>
                </>
              )}
              {progress}
              {checkAnswers.length > 0 && (
                <div aria-label="辅助检查记录">
                  <h4>辅助检查记录</h4>
                  {checkAnswers.map((checkAnswer, index) => (
                    <div key={checkAnswer.answerId}>
                      <strong>第 {index + 1} 次回答</strong>
                      <StudyText>{checkAnswer.text}</StudyText>
                      {checkAnswer.grade && (
                        <>
                          <p>
                            {checkAnswer.grade.verdict === "correct"
                              ? "辅助检查通过（有讲解辅助，不计入掌握情况的检测）。"
                              : "还可以再想一想，补答会另外保留。"}
                          </p>
                          <StudyText>{checkAnswer.grade.feedback}</StudyText>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {(uncertain || session?.job?.state === "failed") &&
            followupContext && (
              <p role="status">
                上一轮问答已保存，可在记录中查看。当前追问已保留。
              </p>
            )}
          {uncertain && (
            <p role="status">
              本次是否计费尚未确认。
              模型投递或结果仍待确认，已保留原任务与输入，不会自动重发。点“重新读取当前状态”查看最新结果，不会重复提交。
            </p>
          )}
          {session?.job?.state === "failed" &&
            session.job.delivery === "not_sent" && (
              <p role="status">
                本次未计费。
                {session.job.failureCode === "USAGE_LIMIT"
                  ? "额度不足，本次未发送。输入已保留；额度恢复后可继续原问题。"
                  : session.job.failureCode === "DAY_CHANGED"
                    ? "日期已变化，本次未发送。输入已保留；请重新核对额度后继续原问题。"
                    : "本次未发送，输入已保留；请核对状态后继续原问题。"}
              </p>
            )}
          {session?.job?.state === "failed" &&
            session.job.delivery === "returned" && (
              <p role="status">
                本次结果不可用，输入已保留。不会自动重发。
                模型已返回，实际费用请核对用量记录。主动重试可能产生新费用。
              </p>
            )}
          {error && !readBlocked && (
            <p className="understanding-alert" role="alert">
              {error}
            </p>
          )}
          {session && (
            <a
              href={
                "/history?hmode=understanding&hsid=" +
                encodeURIComponent(session.sessionId)
              }
              onClick={(event) => {
                if (
                  onViewRecord &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  onViewRecord(session.sessionId);
                }
              }}
            >
              查看这次理解记录
            </a>
          )}
          {!readBlocked && (
            <div className="understanding-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void refresh()}
              >
                <ControlIcon icon={RefreshCw} />
                {scope.queue.hasPending && scope.queue.pendingRoute !== "grade"
                  ? "核对／重试同一操作"
                  : "重新读取当前状态"}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
  if (!readerPage || !onLocatePage || !originalId)
    return embedded && !inRecord ? (
      <div className="material-understanding-conversation">{conversation}</div>
    ) : (
      conversation
    );
  return (
    <>
      {!accessDenied && (
        <section
          ref={readingArea}
          className="material-understanding-reader"
          aria-label="对照课件"
        >
          <PdfReader
            url={
              "/api/local/v2/materials/original?originalId=" +
              encodeURIComponent(originalId)
            }
            name={materialName ?? "课件"}
            page={readerPage}
            onPageChange={navigate}
            expectedOwner={accountId}
            evidence={{
              passages:
                initial?.questions.flatMap((q) =>
                  (q.sourceText ?? [])
                    .filter((s) => (s.unit ?? "page") === "page")
                    .map((s) => ({
                      page: s.page,
                      text: s.text,
                      id: q.questionId,
                    })),
                ) ?? [],
              onPick: readerPick,
              onQuery: setSourceQuery,
              onTotal: setPageCount,
            }}
          />
        </section>
      )}
      <div className="material-understanding-conversation">{conversation}</div>
    </>
  );
}
