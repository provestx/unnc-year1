"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { ActionPendingLabel } from "../../components/action-control";
import { ArrowLeft, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogFooter,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { uuid } from "../../lib/stage2-contracts";
import {
  regenerateQuestions,
  reconcileQuestionGeneration,
  recoverCapturedQuestions,
  unstoredQuestionOperation,
} from "../../lib/materials/question-client";
import { IntakeClientError } from "../../lib/intake/client";
import { createLearningClient } from "../../lib/learning/client";
import type { InitialQuestionReader } from "../../lib/materials/initial-question-read";
import { ArchivedOcrControl } from "./ArchivedOcrControl";
import { archivedOcrStatus } from "../../lib/materials/archived-ocr-client";

// POST wait is 120s; keep the unconfirmed id at least that long so a late
// commit is retried as the same operation instead of a second paid attempt.
const SUBMIT_GRACE_MS = 130_000;
const POLL_ERROR_LIMIT = 3;

const failures: Record<string, string> = {
  USAGE_LIMIT: "本次生成未开始：AI 服务当前无法受理请求，请稍后查看状态。",
  MODEL_DISABLED: "本次生成未开始：AI 暂未开放，请稍后再试。",
  UNSAFE_OUTPUT: "本次没有生成可用的回忆题。",
  RECLAIMED: "此资料已撤回或暂不可用，请返回资料列表核对。",
  REVISION_CONFLICT:
    "此资料的确认状态暂不支持补题。已保存资料和待办保留，请返回资料列表核对。",
  SOURCE_UNAVAILABLE:
    "原件当前不可用于补题。已保存资料和待办保留，请返回资料列表核对。",
  NO_PAGE_TEXT:
    "这份资料没有可提取的文字，不能直接生成练习题。可以补识别：页面截图会交给 AI，原件会保留。",
};

type Props = {
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
  onReady: (count?: number, notices?: string[]) => void;
  onQuestionsRead?: (count: number) => void;
  onControl?: (button: HTMLButtonElement | null) => void;
  onMaterial?: () => void;
  initialRevision?: number;
  initialQuestionReader?: InitialQuestionReader;
  pageText?: "present" | "empty";
  alwaysVisible?: boolean;
};
export function QuestionRegeneration(props: Props) {
  return (
    <BoundQuestionRegeneration
      key={JSON.stringify([props.accountId, props.materialVersionId])}
      {...props}
    />
  );
}
function BoundQuestionRegeneration(props: Props) {
  const {
    accountId,
    csrfToken,
    materialVersionId,
    initialRevision,
    initialQuestionReader,
    onControl,
    onReady,
    onMaterial,
    pageText,
    alwaysVisible,
  } = props;
  const operation = useRef<string | null>(null);
  const readCallback = useRef(props.onQuestionsRead);
  const readyCallback = useRef(onReady);
  useEffect(() => {
    readyCallback.current = onReady;
    readCallback.current = props.onQuestionsRead;
  }, [onReady, props.onQuestionsRead]);
  const running = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingResult, setCheckingResult] = useState(false);
  const notifiedRead = useRef(0);
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [message, setMessage] = useState("");
  const [generationNotices, setGenerationNotices] = useState<string[]>([]);
  const [canRecoverCaptured, setCanRecoverCaptured] = useState(false);
  const [canRetryRejected, setCanRetryRejected] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [emptySettled, setEmptySettled] = useState(false);
  const showEmptySettled = useCallback(() => {
    setCanRecoverCaptured(false);
    setCanRetryRejected(false);
    setEmptySettled(true);
    setPending(true);
    setMessage(
      "上次出题已计费，但没有生成题目。原件已保存，无需重新上传。再次生成会产生新费用。",
    );
  }, []);
  const ocrKey = JSON.stringify([accountId, materialVersionId, pageText]);
  const [ocrFor, setOcrFor] = useState<string | null>(null);
  const needsOcr = pageText === "empty" || ocrFor === ocrKey;
  const [questions, setQuestions] = useState<
    "loading" | "empty" | "present" | "unavailable"
  >("loading");
  const [readRetry, setReadRetry] = useState(0);
  const operationKey = `question-generation:${accountId}:${materialVersionId}`;
  const confirmed = useRef(false);
  const reconcileOnly = useRef(false);
  const restoredPending = useRef(false);
  const rememberOperation = useCallback(
    (id: string | null, persist = true, serverConfirmed = persist) => {
      operation.current = id;
      confirmed.current = Boolean(id && serverConfirmed);
      if (!id || persist) reconcileOnly.current = false;
      const write = (store: Storage) => {
        if (id && persist) {
          store.setItem(operationKey, id);
          store.setItem(`${operationKey}:at`, String(Date.now()));
          if (serverConfirmed) store.setItem(`${operationKey}:ok`, "1");
          else store.removeItem(`${operationKey}:ok`);
        } else if (!id) {
          store.removeItem(operationKey);
          store.removeItem(`${operationKey}:at`);
          store.removeItem(`${operationKey}:ok`);
        }
      };
      try {
        write(localStorage);
      } catch {}
      try {
        write(sessionStorage);
      } catch {}
    },
    [operationKey],
  );
  const submittedRecently = useCallback(() => {
    for (const store of [sessionStorage, localStorage]) {
      try {
        const at = Number(store.getItem(`${operationKey}:at`) || "");
        if (Number.isFinite(at) && Date.now() - at < SUBMIT_GRACE_MS)
          return true;
      } catch {}
    }
    return false;
  }, [operationKey]);
  const releaseUnstored = useCallback(
    (checking: boolean) => {
      const retryId = unstoredQuestionOperation(checking).reuseUnconfirmedId
        ? operation.current
        : null;
      rememberOperation(null, false);
      if (retryId) {
        operation.current = retryId;
        confirmed.current = false;
      }
      reconcileOnly.current = false;
      setPending(false);
      setCheckingResult(false);
      setMessage("这次生成还没有写入，可以重新生成。");
    },
    [rememberOperation],
  );
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      let id: string | null = null;
      let serverConfirmed = false;
      try {
        id = localStorage.getItem(operationKey);
        serverConfirmed = localStorage.getItem(`${operationKey}:ok`) === "1";
      } catch {}
      if (!id)
        try {
          id = sessionStorage.getItem(operationKey);
          serverConfirmed =
            sessionStorage.getItem(`${operationKey}:ok`) === "1";
        } catch {}
      if (uuid.safeParse(id).success) {
        operation.current = id;
        confirmed.current = serverConfirmed;
        // A reload restores a status check, never consent to send again.
        reconcileOnly.current = true;
        restoredPending.current = true;
        setPending(true);
        setCheckingResult(true);
        setMessage("正在核对这次生成");
      }
    });
    return () => {
      active = false;
    };
  }, [operationKey]);
  useFirstPracticeEvidence(accountId, "generation", {
    materialId: materialVersionId,
    state:
      questions === "present"
        ? "ready"
        : busy
          ? checkingResult
            ? "pending"
            : "generating"
          : pending
            ? "pending"
            : questions === "unavailable"
              ? "failed"
              : questions === "loading"
                ? "loading"
                : "empty",
  });
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void Promise.resolve().then(() => {
      if (active) setQuestions("loading");
    });
    const timeout = window.setTimeout(() => {
      if (active) setQuestions("unavailable");
      controller.abort();
    }, 15000);
    const request = initialQuestionReader
      ? initialQuestionReader(materialVersionId, controller.signal)
      : createLearningClient({
          accountId,
          csrfToken,
          signal: controller.signal,
        }).initial(materialVersionId);
    void request
      .then((initial) => {
        if (active && !controller.signal.aborted) {
          const present = Boolean(initial?.questions.length);
          if (readRetry > notifiedRead.current) {
            notifiedRead.current = readRetry;
            readyCallback.current();
          }
          setQuestions(present ? "present" : "empty");
          if (present) {
            readCallback.current?.(initial!.questions.length);
            setPending(false);
            setComplete(false);
            rememberOperation(null);
          }
        }
      })
      .catch(() => {
        if (active) setQuestions("unavailable");
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [
    accountId,
    csrfToken,
    materialVersionId,
    initialRevision,
    initialQuestionReader,
    readRetry,
    rememberOperation,
  ]);
  useEffect(() => {
    if (questions !== "empty" || pageText === "present") return;
    const controller = new AbortController();
    void archivedOcrStatus({
      materialVersionId,
      csrfToken,
      signal: controller.signal,
    })
      .then(() => {
        if (!controller.signal.aborted) setOcrFor(ocrKey);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [questions, pageText, materialVersionId, csrfToken, ocrKey]);
  const reportSaved = useCallback(
    (status: Awaited<ReturnType<typeof regenerateQuestions>>) => {
      const count =
        status.generatedQuestions?.questions.length ||
        status.draft?.value.recallQuestions?.length;
      if (!count) return;
      const discarded = status.generatedQuestions?.discardedQuestionCount;
      const notices = [
        ...(discarded
          ? [`本次生成有 ${discarded} 道题未通过核对，未保留。`]
          : []),
        ...(status.draft?.value.warnings ?? []),
        ...(status.generatedQuestions?.batchNotice
          ? [status.generatedQuestions.batchNotice]
          : []),
      ];
      const uniqueNotices = [...new Set(notices)];
      setGenerationNotices(uniqueNotices);
      setCanRecoverCaptured(false);
      setPending(false);
      setComplete(true);
      setMessage(`已生成 ${count} 题，正在读取练习题。`);
      readyCallback.current(count, uniqueNotices);
    },
    [],
  );
  const generate = async () => {
    const parent = scope.current;
    if (!parent || parent.signal.aborted || running.current) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
    parent.signal.addEventListener("abort", stop, { once: true });
    if (complete) {
      parent.signal.removeEventListener("abort", stop);
      onReady();
      return;
    }
    running.current = true;
    const checking =
      (confirmed.current || reconcileOnly.current) &&
      operation.current !== null;
    if (!operation.current) operation.current = crypto.randomUUID();
    if (!checking) {
      rememberOperation(operation.current, true, false);
      reconcileOnly.current = true;
    }
    beginPending(() => {
      setBusy(true);
      setCheckingResult(checking);
      setPending(true);
      setMessage(checking ? "正在核对这次生成" : "已提交，正在后台生成");
    });
    try {
      const input = {
        accountId,
        csrfToken,
        materialVersionId,
        operationId: operation.current!,
        signal: controller.signal,
      };
      let status = checking
        ? await reconcileQuestionGeneration(input)
        : await regenerateQuestions(input).catch(async (failure) => {
            if (controller.signal.aborted) throw failure;
            // This response is produced by the new-operation source checks
            // before the service creates a job or dispatches the model.
            if (
              failure instanceof IntakeClientError &&
              (failure.code === "SOURCE_UNAVAILABLE" ||
                failure.code === "NO_PAGE_TEXT")
            )
              throw failure;
            setPending(true);
            setMessage(
              "等待时间已结束，正在查看这次生成的结果，不会重复发送。",
            );
            try {
              return await reconcileQuestionGeneration(input);
            } catch (reconcileFailure) {
              if (
                reconcileFailure instanceof IntakeClientError &&
                reconcileFailure.code === "NOT_FOUND"
              )
                throw reconcileFailure;
              throw failure;
            }
          });
      if (controller.signal.aborted) return;
      if (status.failureDiagnostic === "recall_empty_settled")
        return showEmptySettled();
      if (status.providerRejection === "access_denied_partial") {
        setCanRecoverCaptured(false);
        setCanRetryRejected(false);
        setPending(true);
        setMessage(
          "AI 未能继续出题。已有结果已保留，请联系支持核对，不会重复生成。",
        );
        return;
      }
      if (status.providerRejection === "access_denied") {
        setCanRecoverCaptured(false);
        setCanRetryRejected(true);
        setPending(true);
        rememberOperation(status.modelJob?.operationId ?? operation.current);
        setMessage(
          "AI 服务商拒绝了这次请求，费用状态仍待核对。再次生成可能产生新费用。",
        );
        return;
      }
      setCanRetryRejected(false);
      // Checking a previously unknown operation can also reconnect an already
      // captured response. This endpoint is capture-only and uses the same
      // operation; it never dispatches another model request. Keep the
      // unknown state when the capture or its proof is unavailable.
      if (checking && status.modelJob?.state === "unknown") {
        try {
          status = await recoverCapturedQuestions(input);
        } catch {
          // The explicit recovery control remains available below.
        }
      }
      if (controller.signal.aborted) return;
      if (status.modelJob?.intent === "recall_questions")
        rememberOperation(status.modelJob.operationId);
      if (
        (status.draft?.value.recallQuestions?.length ||
          status.generatedQuestions?.questions.length) &&
        (!status.modelJob || status.modelJob.state === "complete")
      ) {
        setCanRecoverCaptured(false);
        reportSaved(status);
      } else if (status.modelJob?.state === "failed") {
        setCanRecoverCaptured(false);
        if (status.failureDiagnostic === "model_not_sent") {
          rememberOperation(null);
          setPending(false);
          setMessage("已确认这次请求未发送给模型。请稍后再试。");
          return;
        }
        // Failure alone does not prove that sending never happened.
        setPending(true);
        setMessage(
          (failures[status.failure?.code ?? ""] ??
            "本次没有生成可用的回忆题，已保存资料和待办保留。") +
            "这次操作已保留，请查看结果；不会重复发送。",
        );
      } else {
        setCanRecoverCaptured(status.modelJob?.state === "unknown");
        setPending(true);
        setMessage(
          status.modelJob?.state === "unknown"
            ? "暂时无法确认是否已生成。查看进度不会重复生成。"
            : status.modelJob?.state === "queued"
              ? "已提交，正在后台生成"
              : status.modelJob?.state === "running"
                ? "已提交，正在后台生成"
                : "已提交，正在后台生成",
        );
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        const missing =
          failure instanceof IntakeClientError && failure.code === "NOT_FOUND";
        if (missing) {
          if (submittedRecently()) {
            setPending(true);
            setMessage("已提交，正在后台生成");
            return;
          }
          releaseUnstored(checking);
          return;
        }
        const sourceRejected =
          !checking &&
          failure instanceof IntakeClientError &&
          (failure.code === "SOURCE_UNAVAILABLE" ||
            failure.code === "NO_PAGE_TEXT");
        if (sourceRejected) rememberOperation(null);
        if (
          failure instanceof IntakeClientError &&
          failure.code === "NO_PAGE_TEXT"
        )
          setOcrFor(ocrKey);
        else if (
          !checking &&
          failure instanceof IntakeClientError &&
          failure.code === "SOURCE_UNAVAILABLE"
        ) {
          void archivedOcrStatus({
            materialVersionId,
            csrfToken,
            signal: controller.signal,
          })
            .then(() => {
              if (!controller.signal.aborted) setOcrFor(ocrKey);
            })
            .catch(() => {});
        }
        if (!sourceRejected) reconcileOnly.current = Boolean(operation.current);
        setPending(!sourceRejected);
        setMessage(
          (failure instanceof IntakeClientError && failures[failure.code]) ||
            "暂时无法读取生成进度，请稍后再查看。不会重复生成。",
        );
      }
    } finally {
      parent.signal.removeEventListener("abort", stop);
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const recover = async () => {
    const controller = scope.current;
    if (!controller || running.current || !operation.current) return;
    running.current = true;
    beginPending(() => {
      setBusy(true);
      setMessage("");
    });
    try {
      const status = await recoverCapturedQuestions({
        accountId,
        csrfToken,
        materialVersionId,
        operationId: operation.current,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (status.modelJob?.state === "queued") {
        setCanRecoverCaptured(false);
        setPending(true);
        setMessage("已找回已有题目，其他内容仍在处理中。");
        return;
      }
      if (
        status.modelJob?.state !== "complete" ||
        !(
          status.draft?.value.recallQuestions?.length ||
          status.generatedQuestions?.questions.length
        )
      ) {
        setMessage("暂时未找到题目，请稍后查看进度。");
        return;
      }
      reportSaved(status);
    } catch {
      if (!controller.signal.aborted)
        setMessage("暂时无法找回题目，请稍后查看进度。不会重复生成。");
    } finally {
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  useEffect(() => {
    if (
      !pending ||
      busy ||
      complete ||
      emptySettled ||
      confirming ||
      !operation.current
    )
      return;
    const controller = new AbortController();
    let timer = 0;
    let alive = true;
    let pollErrors = 0;
    const schedule = (delay: number) => {
      if (!alive || controller.signal.aborted) return;
      timer = window.setTimeout(tick, delay);
    };
    const tick = async () => {
      if (!alive || controller.signal.aborted) return;
      if (running.current) {
        schedule(2000);
        return;
      }
      try {
        const status = await reconcileQuestionGeneration({
          accountId,
          csrfToken,
          materialVersionId,
          operationId: operation.current!,
          signal: controller.signal,
        });
        if (!alive || controller.signal.aborted) return;
        pollErrors = 0;
        if (status.failureDiagnostic === "recall_empty_settled")
          return showEmptySettled();
        if (status.providerRejection === "access_denied_partial") {
          setCanRecoverCaptured(false);
          setCanRetryRejected(false);
          setMessage(
            "AI 未能继续出题。已有结果已保留，请联系支持核对，不会重复生成。",
          );
          return;
        }
        if (status.providerRejection === "access_denied") {
          setCanRecoverCaptured(false);
          setCanRetryRejected(true);
          rememberOperation(status.modelJob?.operationId ?? operation.current);
          setMessage(
            "AI 服务商拒绝了这次请求，费用状态仍待核对。再次生成可能产生新费用。",
          );
          return;
        }
        setCanRetryRejected(false);
        if (status.modelJob?.intent === "recall_questions")
          rememberOperation(status.modelJob.operationId);
        if (
          (status.draft?.value.recallQuestions?.length ||
            status.generatedQuestions?.questions.length) &&
          (!status.modelJob || status.modelJob.state === "complete")
        ) {
          reportSaved(status);
          return;
        }
        if (status.modelJob?.state === "failed") {
          setCanRecoverCaptured(false);
          if (status.failureDiagnostic === "model_not_sent") {
            rememberOperation(null);
            setPending(false);
            setMessage("已确认这次请求未发送给模型。请稍后再试。");
            return;
          }
          setMessage(
            (failures[status.failure?.code ?? ""] ??
              "本次没有生成可用的回忆题，已保存资料和待办保留。") +
              "这次操作已保留，请查看结果；不会重复发送。",
          );
          return;
        }
        setCanRecoverCaptured(status.modelJob?.state === "unknown");
        setCheckingResult(status.modelJob?.state === "unknown");
        setMessage(
          status.modelJob?.state === "unknown"
            ? "暂时无法确认是否已生成。查看进度不会重复生成。"
            : "已提交，正在后台生成",
        );
        if (
          status.modelJob?.state === "queued" ||
          status.modelJob?.state === "running" ||
          status.modelJob?.state === "unknown"
        )
          schedule(status.modelJob.state === "unknown" ? 8000 : 2000);
      } catch (failure) {
        if (!alive || controller.signal.aborted) return;
        if (
          failure instanceof IntakeClientError &&
          failure.code === "NOT_FOUND" &&
          submittedRecently()
        ) {
          schedule(2000);
          return;
        }
        if (
          failure instanceof IntakeClientError &&
          failure.code === "NOT_FOUND"
        ) {
          releaseUnstored(confirmed.current || reconcileOnly.current);
          return;
        }
        pollErrors += 1;
        if (pollErrors >= POLL_ERROR_LIMIT) {
          setMessage("暂时无法读取生成进度，请稍后再查看。不会重复生成。");
          return;
        }
        schedule(4000);
      }
    };
    schedule(restoredPending.current ? 0 : 2000);
    restoredPending.current = false;
    return () => {
      alive = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    pending,
    busy,
    confirming,
    emptySettled,
    showEmptySettled,
    complete,
    accountId,
    csrfToken,
    materialVersionId,
    rememberOperation,
    releaseUnstored,
    submittedRecently,
    reportSaved,
  ]);
  const showProgress = pending || busy || complete;
  if (questions === "present")
    return generationNotices.length ? (
      <div className="learning-preparation-notice" role="status">
        {generationNotices.map((notice, index) => (
          <p key={index}>{notice}</p>
        ))}
      </div>
    ) : alwaysVisible ? (
      <p className="learning-preparation-ready" role="status">
        这份资料已有练习题，可以直接开始作答。
      </p>
    ) : null;
  if (questions === "loading" && !showProgress)
    return (
      <section
        className="learning-preparation-state"
        aria-label="练习准备状态"
        role="status"
      >
        <h3>正在读取资料</h3>
        <p>正在核对可用题目。</p>
      </section>
    );
  if (questions === "unavailable" && !showProgress)
    return (
      <section
        className="learning-preparation-state"
        aria-label="练习准备状态"
        data-question-preparation={materialVersionId}
      >
        <h3>资料尚未就绪</h3>
        <p role="alert">题目读取未完成，暂不能判断是否有题。</p>
        <div className="learning-preparation-actions">
          <Button
            ref={onControl}
            type="button"
            data-first-practice="prepare-retry"
            onClick={() => setReadRetry((value) => value + 1)}
          >
            <ControlIcon icon={RefreshCw} />
            重新读取资料
          </Button>
          {onMaterial && (
            <Button variant="ghost" onClick={onMaterial}>
              <ControlIcon icon={ArrowLeft} />
              返回这份资料
            </Button>
          )}
        </div>
      </section>
    );
  return (
    <section
      className="learning-preparation-state"
      aria-label="练习准备状态"
      data-question-preparation={materialVersionId}
    >
      {(showProgress || needsOcr || !alwaysVisible) && !message && (
        <h3>
          {busy
            ? checkingResult
              ? "正在核对这次生成"
              : "正在生成练习题"
            : pending
              ? "已提交，正在后台生成"
              : complete
                ? "正在读取生成的题目"
                : needsOcr
                  ? "这份资料需要先补识别"
                  : "生成练习题"}
        </h3>
      )}
      {!showProgress && !needsOcr && (
        <small className="learning-preparation-detail">
          生成练习题会调用模型并产生费用，查看进度不重复计费。
        </small>
      )}
      {needsOcr && !pending && (
        <p className="learning-preparation-detail">
          当前没有可提取的文字，不能直接生成练习题。补识别会把页面截图交给
          AI，原件会保留。
        </p>
      )}
      <div className="learning-preparation-actions">
        <Button
          ref={onControl}
          data-first-practice="generate-questions"
          type="button"
          variant={needsOcr && !pending && !complete ? "outline" : "default"}
          disabled={busy || (needsOcr && !pending && !complete)}
          {...actionPendingProps(busy)}
          title={
            busy
              ? "正在处理，请稍候"
              : needsOcr && !pending && !complete
                ? "需要先补识别，才能生成练习题"
                : undefined
          }
          onClick={() => {
            if (emptySettled) setConfirming(true);
            else void generate();
          }}
        >
          <ControlIcon icon={pending || complete ? RefreshCw : Sparkles} />
          <ActionPendingLabel
            pending={busy}
            pendingLabel={checkingResult ? "正在核对…" : "正在生成…"}
          >
            {emptySettled
              ? "重新生成练习题"
              : pending
                ? "查看生成进度"
                : complete
                  ? "重新读取练习题"
                  : needsOcr
                    ? "需要先补识别"
                    : "生成练习题"}
          </ActionPendingLabel>
        </Button>
        {pending && canRecoverCaptured && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            title={busy ? "正在处理，请稍候" : undefined}
            onClick={() => void recover()}
          >
            <ControlIcon icon={RotateCcw} />
            找回已有题目
          </Button>
        )}
        {pending && canRetryRejected && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            title={busy ? "正在处理，请稍候" : undefined}
            onClick={() => setConfirming(true)}
          >
            <ControlIcon icon={Sparkles} />
            重新生成练习题
          </Button>
        )}
      </div>
      {(emptySettled || canRetryRejected) && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogTitle>重新生成练习题？</AlertDialogTitle>
            <AlertDialogDescription>
              {emptySettled
                ? "上次生成已计费，但没有生成题目。"
                : "上次请求被拒绝，费用状态仍待核对。"}
              确认后会再次将资料交给 AI，可能产生新的费用。取消不会发送。
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                onClick={() => {
                  if (running.current) return;
                  rememberOperation(null);
                  setCanRetryRejected(false);
                  setEmptySettled(false);
                  void generate();
                }}
              >
                确认重新生成
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {needsOcr && !pending && (
        <ArchivedOcrControl
          accountId={accountId}
          csrfToken={csrfToken}
          materialVersionId={materialVersionId}
          onReady={onReady}
        />
      )}
      {message && (
        <p className="learning-preparation-detail" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
