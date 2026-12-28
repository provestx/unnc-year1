import type { Batch } from "../../lib/exams/contract";
import { currentStep } from "./quality";

export function Checkpoint({ batch }: { batch: Batch }) {
  const unit = currentStep(batch);
  return (
    <>
      {unit && batch.input.mode === "mock" && !batch.translating && (
        <p>
          第 {unit.book} 套 ·{" "}
          {unit.pending?.length === 0
            ? "公式表"
            : unit.type +
              " · 第 " +
              (
                unit.pending ??
                Array.from({ length: unit.size }, (_, i) => i + unit.first)
              ).join("、") +
              " 题"}
          {unit.saved > 0 && " · 本套已保留 " + unit.saved + " 题"}
        </p>
      )}
      {batch.state === "uncertain" && (
        <small className="exam-source-text">
          参考编号 {batch.id.slice(0, 8)}
        </small>
      )}
    </>
  );
}
