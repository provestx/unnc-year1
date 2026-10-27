"use client";
import { useEffect, useRef, useState } from "react";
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
  } = props;
  const operation = useRef<string | null>(null);
  const running = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [message, setMessage] = useState("");
  const [questions, setQuestions] = useState<
    "loading" | "empty" | "present" | "unavailable"
  >("loading");
  const [readRetry, setReadRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const request = initialQuestionReader
      ? initialQuestionReader(materialVersionId, controller.signal)
      : createLearningClient({
          accountId,
          csrfToken,
          signal: controller.signal,
        }).initial(materialVersionId);
    void request
      .then((initial) => {
        if (!controller.signal.aborted)
          setQuestions(initial?.questions.length ? "present" : "empty");
      })
      .catch(() => {
        if (!controller.signal.aborted) setQuestions("unavailable");
      });
    return () => controller.abort();
  }, [
    accountId,
    csrfToken,
    materialVersionId,
    initialRevision,
    initialQuestionReader,
    readRetry,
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
    operation.current ??= crypto.randomUUID();
    try {
      const input = {
        accountId,
        csrfToken,
        materialVersionId,
        operationId: operation.current,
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
        operation.current = status.modelJob.operationId;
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
  if (questions === "loading" || questions === "present") return null;
  if (questions === "unavailable")
    return (
      <section
        aria-label="补充回忆题"
        data-question-preparation={materialVersionId}
      >
        <p role="status">暂时无法核对已有回忆题，请先重新读取。</p>
        <button
          ref={onControl}
          type="button"
          onClick={() => {
            setQuestions("loading");
            setReadRetry((value) => value + 1);
          }}
        >
          核对已有回忆题
        </button>
      </section>
    );
  return (
    <section
      className="stage2-card"
      aria-label="补充回忆题"
      data-question-preparation={materialVersionId}
    >
      <h3>回忆题</h3>
      <p>尚无回忆题，可用这份资料生成。</p>
      <button
        ref={onControl}
        data-first-practice="generate-questions"
        type="button"
        disabled={busy}
        onClick={() => void generate()}
      >
        {busy
          ? "正在核对…"
          : pending
            ? "核对这次生成"
            : complete
              ? "重新读取回忆题"
              : "重新生成回忆题"}
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
