"use client";
import { useEffect, useRef, useState } from "react";
import { createLearningClient } from "../../lib/learning/client";
import type { GradingReport } from "../../lib/learning/report";
import type { Answer } from "../../lib/learning/domain";
import { hasConfirmedGrade } from "../../lib/learning/completion";
import { StudyText } from "../../components/StudyText";

function Attempt({ title, answer }: { title: string; answer: Answer }) {
  const grade = hasConfirmedGrade(answer) ? answer.grade : null;
  const gap = grade?.report?.missingPoints?.[0];
  const label =
    answer.kind === "dont_know"
      ? "不会"
      : !grade
        ? "反馈待核对"
        : grade.verdict === "incorrect"
          ? "需要修正"
          : grade.verdict === "partial"
            ? "有遗漏"
            : answer.condition === "hinted"
              ? "提示后答对"
              : answer.condition === "independent"
                ? "独立答对"
                : "答对";
  return (
    <section>
      <h4>
        {title} · {label}
      </h4>
      {answer.text.trim() && (
        <p>
          <StudyText>{answer.text}</StudyText>
        </p>
      )}
      {gap ? (
        <p>
          <strong>遗漏要点</strong> <StudyText>{gap}</StudyText>
        </p>
      ) : (
        grade?.feedback && (
          <p>
            <StudyText>{grade.feedback}</StudyText>
          </p>
        )
      )}
    </section>
  );
}

// Load on explicit disclosure. Never join by file name, question position,
// or a newer answer for the same question.
export function ReviewComparison({
  accountId,
  csrfToken,
  material,
  origin,
  question,
  answer,
}: {
  accountId: string;
  csrfToken: string;
  material: string;
  origin: NonNullable<GradingReport["reviewOrigin"]>;
  question: GradingReport["questions"][number];
  answer: Answer;
}) {
  const [prior, setPrior] = useState<Answer>();
  const [state, setState] = useState<"loading" | "unavailable" | "ready">(
    "loading",
  );
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => active.current?.abort(),
    [accountId, csrfToken, material, origin.sessionId, origin.answerId],
  );
  async function load() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPrior(undefined);
    setState("loading");
    try {
      const session = await createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      }).session(origin.sessionId);
      if (controller.signal.aborted) return;
      const ref = session.source.selection;
      const old = session.answers.find(
        (a) =>
          a.answerId === origin.answerId &&
          a.questionId === question.questionId,
      );
      if (
        session.ownerId !== accountId ||
        session.readOnly ||
        session.state !== "active" ||
        ref.materialVersionId !== material ||
        ref.setId !== origin.setId ||
        ref.setRevision !== origin.setRevision ||
        !old ||
        !session.source.questions.some(
          (q) =>
            q.questionId === question.questionId &&
            q.prompt === question.prompt,
        )
      )
        throw Error();
      setPrior(old);
      setState("ready");
    } catch {
      if (!controller.signal.aborted) setState("unavailable");
    }
  }
  return (
    <details
      className="review-comparison"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
        else {
          active.current?.abort();
          setPrior(undefined);
          setState("loading");
        }
      }}
    >
      <summary>对照上次与本次作答</summary>
      {state === "loading" ? (
        <p role="status">正在核对原题与作答…</p>
      ) : state === "unavailable" ? (
        <p role="status">
          原记录暂不可用或题目版本已变化。{" "}
          <button type="button" onClick={() => void load()}>
            重新核对
          </button>
        </p>
      ) : (
        prior && (
          <div>
            <Attempt title="上次" answer={prior} />
            <Attempt title="这次" answer={answer} />
          </div>
        )
      )}
    </details>
  );
}
