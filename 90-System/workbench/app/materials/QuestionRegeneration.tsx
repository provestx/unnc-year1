"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { ActionPendingLabel } from "../../components/action-control";
import { Button } from "../../components/ui/button";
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
  onReady: () => void;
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
      key={JSON.stringify([
        props.accountId,
        props.csrfToken,
        props.materialVersionId,
      ])}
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
  const readyCallback = useRef(onReady);
  useEffect(() => {
    readyCallback.current = onReady;
  }, [onReady]);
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
  const [needsOcr, setNeedsOcr] = useState(false);
  const [questions, setQuestions] = useState<
    "loading" | "empty" | "present" | "unavailable"
  >("loading");
  const [readRetry, setReadRetry] = useState(0);
  const operationKey = `question-generation:${accountId}:${materialVersionId}`;
  const confirmed = useRef(false);
  const reconcileOnly = useRef(false);
  const rememberOperation = useCallback(
    (id: string | null, persist = true) => {
      operation.current = id;
      confirmed.current = Boolean(id && persist);
      if (!id || persist) reconcileOnly.current = false;
      try {
        if (id && persist) localStorage.setItem(operationKey, id);
        else localStorage.removeItem(operationKey);
      } catch {}
      try {
        if (id && persist) sessionStorage.setItem(operationKey, id);
        else sessionStorage.removeItem(operationKey);
      } catch {}
    },
    [operationKey],
  );
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      let id: string | null = null;
      try {
        id = localStorage.getItem(operationKey);
      } catch {}
      if (!id)
        try {
          id = sessionStorage.getItem(operationKey);
        } catch {}
      if (uuid.safeParse(id).success) {
        operation.current = id;
        confirmed.current = true;
        setPending(true);
        setMessage("上次生成的结果还不确定，请点击下方按钮查看进度。");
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
    if (questions !== "empty") return;
    if (pageText === "present") {
      setNeedsOcr(false);
      return;
    }
    if (pageText === "empty") setNeedsOcr(true);
    const controller = new AbortController();
    void archivedOcrStatus({
      materialVersionId,
      csrfToken,
      signal: controller.signal,
    })
      .then(() => {
        if (!controller.signal.aborted) setNeedsOcr(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [questions, pageText, materialVersionId, csrfToken]);
  const generate = async () => {
    const controller = scope.current;
    if (!controller || running.current) return;
    if (complete) {
      onReady();
      return;
    }
    running.current = true;
    beginPending(() => {
      setBusy(true);
      setMessage("");
    });
    const checking =
      (confirmed.current || reconcileOnly.current) &&
      operation.current !== null;
    setCheckingResult(checking);
    if (!operation.current) {
      operation.current = crypto.randomUUID();
      confirmed.current = false;
    }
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
      if (status.providerRejection === "access_denied_partial") {
        setCanRecoverCaptured(false);
        setCanRetryRejected(false);
        setPending(true);
        setMessage(
          "AI 服务商拒绝了其中一批请求。已完成的批次和费用记录已保留；请联系支持核对，系统不会重复生成。",
        );
        return;
      }
      if (status.providerRejection === "access_denied") {
        setCanRecoverCaptured(false);
        setCanRetryRejected(true);
        setPending(true);
        rememberOperation(status.modelJob?.operationId ?? operation.current);
        setMessage(
          "AI 服务商拒绝了这次请求，未取得结果；费用状态仍待核对。可以主动发起新的生成，旧记录会保留。",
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
        const discarded = status.generatedQuestions?.discardedQuestionCount;
        setGenerationNotices([
          ...(discarded
            ? [`本次生成有 ${discarded} 道题未通过核对，未保留。`]
            : (status.draft?.value.warnings ?? [])),
          ...(status.generatedQuestions?.batchNotice
            ? [status.generatedQuestions.batchNotice]
            : []),
        ]);
        setPending(false);
        setComplete(true);
        setMessage(
          "生成结果已保存，正在读取回忆题。已保存资料和待办保持不变。",
        );
        onReady();
      } else if (status.modelJob?.state === "failed") {
        setCanRecoverCaptured(false);
        if (status.failureDiagnostic === "model_not_sent") {
          rememberOperation(null);
          setPending(false);
          setMessage(
            "已确认这次请求未发送给模型。条件恢复后，可重新生成练习题。",
          );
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
            ? "暂时无法确认是否已生成。查看进度不会重复生成；若多次仍未确认，请保留记录并联系支持核对。"
            : status.modelJob?.state === "queued"
              ? "生成任务已排队，可以离开页面，稍后回来查看进度。"
              : "问题还在生成中，请稍后点击下方按钮查看进度。",
        );
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        const missing =
          failure instanceof IntakeClientError && failure.code === "NOT_FOUND";
        if (missing) {
          const decision = unstoredQuestionOperation(checking);
          const retryId = decision.reuseUnconfirmedId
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
          setMessage(
            "这次生成还没有写入，可以重新生成。未入库的进度不会再卡住，也不会重复扣已有额度。",
          );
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
          setNeedsOcr(true);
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
              if (!controller.signal.aborted) setNeedsOcr(true);
            })
            .catch(() => {});
        }
        if (!sourceRejected) reconcileOnly.current = Boolean(operation.current);
        setPending(!sourceRejected);
        setMessage(
          (failure instanceof IntakeClientError && failures[failure.code]) ||
            "暂时无法读取生成进度，已保留这次操作；请稍后再查看，不会重复生成。",
        );
      }
    } finally {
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
        setMessage(
          "已接回这批结果，剩余批次将在后台继续处理；请稍后查看进度。",
        );
        return;
      }
      if (
        status.modelJob?.state !== "complete" ||
        !(
          status.draft?.value.recallQuestions?.length ||
          status.generatedQuestions?.questions.length
        )
      ) {
        setMessage("暂时无法接回结果，请保留记录并稍后核对。");
        return;
      }
      const discarded = status.generatedQuestions?.discardedQuestionCount;
      setGenerationNotices([
        ...(discarded
          ? [`本次生成有 ${discarded} 道题未通过核对，未保留。`]
          : (status.draft?.value.warnings ?? [])),
        ...(status.generatedQuestions?.batchNotice
          ? [status.generatedQuestions.batchNotice]
          : []),
      ]);
      setCanRecoverCaptured(false);
      setPending(false);
      setComplete(true);
      setMessage("已接回并保存生成结果，正在读取回忆题。");
      onReady();
    } catch {
      if (!controller.signal.aborted)
        setMessage(
          "暂时无法接回已捕获结果。请保留记录并联系支持核对；不会重复生成。",
        );
    } finally {
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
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
  if (questions === "loading")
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
  if (questions === "unavailable")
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
            重新读取资料
          </Button>
          {onMaterial && (
            <Button variant="ghost" onClick={onMaterial}>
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
      <h3>
        {busy
          ? checkingResult
            ? "正在核对这次生成"
            : "正在生成练习题"
          : pending
            ? "正在等待生成结果"
            : complete
              ? "正在读取生成的题目"
              : needsOcr
                ? "这份资料需要先补识别"
                : "为这份课件生成练习题"}
      </h3>
      {needsOcr && !pending && (
        <p className="learning-preparation-detail">
          当前没有可提取的文字，不能直接生成练习题。补识别会把页面截图交给
          AI，原件保留；识别成功后再生成题目，不会同时发出两次生成。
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
          onClick={() => void generate()}
        >
          <ActionPendingLabel pending={busy} pendingLabel="正在处理…">
            {pending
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
            尝试接回已生成结果
          </Button>
        )}
        {pending && canRetryRejected && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            title={busy ? "正在处理，请稍候" : undefined}
            onClick={() => {
              rememberOperation(null);
              setCanRetryRejected(false);
              void generate();
            }}
          >
            重新生成练习题
          </Button>
        )}
      </div>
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
