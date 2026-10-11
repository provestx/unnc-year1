import type { DrillAttempt } from "@/lib/workbench-types";

export function DrillFeedback({
  attempt,
  changed = false,
}: {
  attempt: DrillAttempt;
  changed?: boolean;
}) {
  return (
    <div
      className="review-detail drill-feedback"
      role="status"
      aria-live="polite"
    >
      <p>
        <strong className={"verdict verdict-" + attempt.verdict}>
          {attempt.verdict}
        </strong>{" "}
        ·{" "}
        {changed
          ? "已修改回答，请重新检查"
          : attempt.verdict === "正确"
            ? "这个要点已答对，可以进入下一问"
            : "请根据要点补答，答对后进入下一问"}
      </p>
      {attempt.gaps && (
        <p>
          <strong>缺漏：</strong>
          {attempt.gaps}
        </p>
      )}
      {attempt.misconceptions && (
        <p>
          <strong>误解：</strong>
          {attempt.misconceptions}
        </p>
      )}
      <strong>对应要点</strong>
      <ul>
        {attempt.keyPoints.map((point, n) => (
          <li key={n}>{point}</li>
        ))}
      </ul>
      {attempt.uncertain && (
        <p className="muted">【待核实】{attempt.uncertain}</p>
      )}
    </div>
  );
}
export function DrillAttempts({ attempts }: { attempts?: DrillAttempt[] }) {
  if (!attempts?.length) return null;
  return (
    <details className="drill-attempts">
      <summary>查看 {attempts.length} 次原答与补答</summary>
      {attempts.map((a, n) => (
        <div key={n}>
          <strong>
            第 {n + 1} 次回答 · {a.verdict}
          </strong>
          <p className="drill-sub-answer">{a.answer}</p>
          <strong>对应要点</strong>
          <ul>
            {a.keyPoints.map((p, k) => (
              <li key={k}>{p}</li>
            ))}
          </ul>
          {a.gaps && <p>缺漏：{a.gaps}</p>}
          {a.misconceptions && <p>误解：{a.misconceptions}</p>}
        </div>
      ))}
    </details>
  );
}
