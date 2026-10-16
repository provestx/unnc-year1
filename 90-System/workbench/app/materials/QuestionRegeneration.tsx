"use client";
import { useEffect, useRef, useState } from "react";
import { regenerateQuestions } from "../../lib/materials/question-client";
import { IntakeClientError } from "../../lib/intake/client";
import { createLearningClient } from "../../lib/learning/client";

const failures: Record<string, string> = {
  USAGE_LIMIT: "本次生成未开始：AI 额度已用完，请在次日或下月再试。",
  MODEL_DISABLED: "本次生成未开始：AI 暂未开放，请稍后再试。",
  UNSAFE_OUTPUT: "本次没有生成可用的回忆题，可稍后重新生成。",
  RECLAIMED: "此资料已撤回或暂不可用，请返回资料列表核对。",
  REVISION_CONFLICT:
    "此资料的确认状态暂不支持补题。已保存资料和待办保留，请返回资料列表核对。",
  SOURCE_UNAVAILABLE:
    "原件当前不可用于补题。已保存资料和待办保留，请返回资料列表核对。",
};

export function QuestionRegeneration(props: {
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
  onReady: () => void;
  initialRevision?: number;
}) {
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
    void createLearningClient({
      accountId: props.accountId,
      csrfToken: props.csrfToken,
      signal: controller.signal,
    })
      .initial(props.materialVersionId)
      .then((initial) => {
        if (!controller.signal.aborted)
          setQuestions(initial?.questions.length ? "present" : "empty");
      })
      .catch(() => {
        if (!controller.signal.aborted) setQuestions("unavailable");
      });
    return () => controller.abort();
  }, [
    props.accountId,
    props.csrfToken,
    props.materialVersionId,
    props.initialRevision,
    readRetry,
  ]);
  const generate = async () => {
    const controller = scope.current;
    if (!controller || running.current) return;
    if (complete) {
      props.onReady();
      return;
    }
    running.current = true;
    setBusy(true);
    setMessage("");
    operation.current ??= crypto.randomUUID();
    try {
      const status = await regenerateQuestions({
        ...props,
        operationId: operation.current,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (status.modelJob?.intent === "recall_questions")
        operation.current = status.modelJob.operationId;
      if (status.draft?.value.recallQuestions?.length) {
        setPending(false);
        setComplete(true);
        setMessage(
          "生成结果已保存，正在读取回忆题。已保存资料和待办保持不变。",
        );
        props.onReady();
      } else if (status.modelJob?.state === "failed") {
        operation.current = null;
        setPending(false);
        setMessage(
          failures[status.failure?.code ?? ""] ??
            "本次生成失败，已保存资料和待办保留，可稍后重新生成。",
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
      <section aria-label="补充回忆题">
        <p role="status">暂时无法核对已有回忆题，请先重新读取。</p>
        <button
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
    <section className="stage2-card" aria-label="补充回忆题">
      <h3>回忆题</h3>
      <p>
        此资料没有回忆题时，可重新生成。已有题目会保留，无需删除或重新上传资料。
      </p>
      <button type="button" disabled={busy} onClick={() => void generate()}>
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
