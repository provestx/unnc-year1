"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { uuid } from "../../lib/stage2-contracts";
import {
  regenerateQuestions,
  reconcileQuestionGeneration,
} from "../../lib/materials/question-client";
import { IntakeClientError } from "../../lib/intake/client";
import { createLearningClient } from "../../lib/learning/client";
import type { InitialQuestionReader } from "../../lib/materials/initial-question-read";

const failures: Record<string, string> = {
  USAGE_LIMIT: "本次生成未开始：AI 额度已用完，请在次日或下月再试。",
  MODEL_DISABLED: "本次生成未开始：AI 暂未开放，请稍后再试。",
  UNSAFE_OUTPUT: "本次没有生成可用的回忆题。",
  RECLAIMED: "此资料已撤回或暂不可用，请返回资料列表核对。",
  REVISION_CONFLICT:
    "此资料的确认状态暂不支持补题。已保存资料和待办保留，请返回资料列表核对。",
  SOURCE_UNAVAILABLE:
    "原件当前不可用于补题。已保存资料和待办保留，请返回资料列表核对。",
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
  const [questions, setQuestions] = useState<
    "loading" | "empty" | "present" | "unavailable"
  >("loading");
  const [readRetry, setReadRetry] = useState(0);
  const operationKey = `question-generation:${accountId}:${materialVersionId}`;
  const rememberOperation = useCallback(
    (id: string | null) => {
      operation.current = id;
      try {
        if (id) sessionStorage.setItem(operationKey, id);
        else sessionStorage.removeItem(operationKey);
      } catch {}
    },
    [operationKey],
  );
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const id = sessionStorage.getItem(operationKey);
        if (uuid.safeParse(id).success) {
          operation.current = id;
          setPending(true);
          setMessage("上次生成结果待确认，请核对同一次生成。");
        }
      } catch {}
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
  const generate = async () => {
    const controller = scope.current;
    if (!controller || running.current) return;
    if (complete) {
      onReady();
      return;
    }
    running.current = true;
    setBusy(true);
    setMessage("");
    const checking = operation.current !== null;
    setCheckingResult(checking);
    if (!operation.current) rememberOperation(crypto.randomUUID());
    try {
      const input = {
        accountId,
        csrfToken,
        materialVersionId,
        operationId: operation.current!,
        signal: controller.signal,
      };
      const status = checking
        ? await reconcileQuestionGeneration(input)
        : await regenerateQuestions(input).catch(async (failure) => {
            if (controller.signal.aborted) throw failure;
            setPending(true);
            setMessage(
              "发送等待已结束，正在只读核对同一次生成；不会再次发送。",
            );
            try {
              return await reconcileQuestionGeneration(input);
            } catch {
              throw failure;
            }
          });
      if (controller.signal.aborted) return;
      if (status.modelJob?.intent === "recall_questions")
        rememberOperation(status.modelJob.operationId);
      if (
        status.draft?.value.recallQuestions?.length &&
        (!status.modelJob || status.modelJob.state === "complete")
      ) {
        setPending(false);
        setComplete(true);
        setMessage(
          "生成结果已保存，正在读取回忆题。已保存资料和待办保持不变。",
        );
        onReady();
      } else if (status.modelJob?.state === "failed") {
        // Failure alone does not prove that sending never happened.
        setPending(true);
        setMessage(
          (failures[status.failure?.code ?? ""] ??
            "本次没有生成可用的回忆题，已保存资料和待办保留。") +
            "本次操作已保留，仅可核对状态，不会重新发送。",
        );
      } else {
        setPending(true);
        setMessage(
          status.modelJob?.state === "unknown"
            ? "本次发送结果不确定。仅可核对这次生成，请勿重复发起；已保存资料和待办保留。"
            : "这次生成尚未完成，可稍后核对同一次生成。已保存资料和待办保留。",
        );
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setPending(true);
        setMessage(
          (failure instanceof IntakeClientError && failures[failure.code]) ||
            "尚未核对本次生成结果。请核对这次生成，已保存资料和待办保留。",
        );
      }
    } finally {
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  if (questions === "present") return null;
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
            ? "生成结果待确认"
            : complete
              ? "正在读取生成的题目"
              : "资料已就绪，先生成练习题"}
      </h3>
      {!busy && !pending && !complete && <p>资料已归档，无需重新上传。</p>}
      <Button
        ref={onControl}
        data-first-practice="generate-questions"
        type="button"
        disabled={busy}
        onClick={() => void generate()}
      >
        {busy
          ? "正在处理…"
          : pending
            ? "核对这次生成"
            : complete
              ? "重新读取练习题"
              : "生成练习题"}
      </Button>
      {message && (
        <p className="learning-preparation-detail" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
