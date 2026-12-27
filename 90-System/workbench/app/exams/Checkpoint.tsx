import { useState } from "react";
import { type Batch, type ExamProblem } from "../../lib/exams/contract";
import { type Client, unitName, errorText } from "./client";
import { currentStep } from "./quality";

export function Original({
  client,
  batch,
  problem,
}: {
  client: Client;
  batch: Batch;
  problem: ExamProblem;
}) {
  const [original, set] = useState<{ text: string; unit: string }>();
  const [error, fail] = useState("");
  const { source, page, line, span } = problem;
  if (!source || !page) return null;
  const material = batch.input.sources[source - 1];
  if (!material) return null;
  async function open() {
    try {
      const { preview } = await client.get({
        courseId: batch.input.courseId,
        preview: material.versionId,
        page: page!,
      });
      set({
        unit: preview.unit,
        text: preview.text.trim().replace(/\s+/g, " "),
      });
    } catch (e) {
      fail(errorText(e));
    }
  }
  return (
    <details
      className="exam-citations"
      onToggle={(e) => {
        if (e.currentTarget.open && !original) void open();
      }}
    >
      <summary>
        核对原文 · {batch.sources[source - 1].title} ·{" "}
        {unitName(original?.unit ?? "page", page)}
        {line && " · 引用片段 " + line}
      </summary>
      {original ? (
        <blockquote className="exam-source-text">
          {span ? (
            <>
              {original.text.slice(Math.max(0, span[0] - 160), span[0])}
              <mark>{original.text.slice(...span)}</mark>
              {original.text.slice(span[1], span[1] + 160)}
            </>
          ) : (
            <>
              未能定位到原句，请核对本页内容。<p>{original.text}</p>
            </>
          )}
        </blockquote>
      ) : (
        <p role="status">{error || "读取中…"}</p>
      )}
    </details>
  );
}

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
        <small className="exam-source-text">记录编号 {batch.id}</small>
      )}
    </>
  );
}
