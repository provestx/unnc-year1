import { DisclosureSummary } from "../components/disclosure-summary";
import { StudyText } from "../components/StudyText";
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
          <StudyText>{attempt.gaps}</StudyText>
        </p>
      )}
      {attempt.misconceptions && (
        <p>
          <strong>误解：</strong>
          <StudyText>{attempt.misconceptions}</StudyText>
        </p>
      )}
      <strong>对应要点</strong>
      <ul>
        {attempt.keyPoints.map((point, n) => (
          <li key={n}>
            <StudyText>{point}</StudyText>
          </li>
        ))}
      </ul>
      {attempt.uncertain && (
        <p className="muted">
          【待核实】<StudyText>{attempt.uncertain}</StudyText>
        </p>
      )}
    </div>
  );
}
export function DrillAttempts({ attempts }: { attempts?: DrillAttempt[] }) {
  if (!attempts?.length) return null;
  return (
    <details className="drill-attempts" open>
      <DisclosureSummary>查看 {attempts.length} 次原答与补答</DisclosureSummary>
      {attempts.map((a, n) => (
        <div key={n}>
          <strong>
            第 {n + 1} 次回答 · {a.verdict}
          </strong>
          <p className="drill-sub-answer">
            <StudyText>{a.answer}</StudyText>
          </p>
          <strong>对应要点</strong>
          <ul>
            {a.keyPoints.map((p, k) => (
              <li key={k}>
                <StudyText>{p}</StudyText>
              </li>
            ))}
          </ul>
          {a.gaps && (
            <p>
              缺漏：<StudyText>{a.gaps}</StudyText>
            </p>
          )}
          {a.misconceptions && (
            <p>
              误解：<StudyText>{a.misconceptions}</StudyText>
            </p>
          )}
        </div>
      ))}
    </details>
  );
}
