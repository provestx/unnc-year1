import { drillPassed } from "./recall.mjs";

// Guided retries preserve the original independent mastery schedule and every answer.
export function guidedReviewItems(session, questions) {
  return [...new Set(session.items.map((i) => i.id))].map((id) => {
    const parts = session.items.filter((i) => i.id === id),
      first = parts[0],
      prev = questions.find((q) => q.id === id);
    const attempts = parts.flatMap((i) => i.drillAttempts || []),
      pending = parts.filter((i) => !drillPassed(i));
    return {
      id,
      originalQuestion: first.originalQuestion,
      question: parts
        .map((i) => `小问 ${i.subIndex}：${i.question}`)
        .join("\n"),
      answer: parts
        .map(
          (i) =>
            `小问 ${i.subIndex}（${i.question}）：\n${i.drillAttempts?.length ? i.drillAttempts.map((a, n) => `第 ${n + 1} 次回答（${a.verdict}）：\n${a.answer}`).join("\n\n") + (i.answer !== i.drillAttempts.at(-1).answer ? `\n\n尚未检查的草稿：\n${i.answer}` : "") : i.answer || "（未回答）"}`,
        )
        .join("\n\n"),
      state: attempts.length ? "answered" : "pending",
      verdict: !attempts.length ? null : !pending.length ? "正确" : "部分正确",
      coreError: false,
      substantive: false,
      gaps: pending.length
        ? `待补要点：${pending.map((i) => `小问 ${i.subIndex}（${i.question}）`).join("、")}`
        : "",
      misconceptions: "",
      keyPoints: [
        ...new Set(
          parts.flatMap((i) => i.drillAttempts?.at(-1)?.keyPoints || []),
        ),
      ],
      knowledgePoint: "",
      basis: "本轮逐项反馈与补答；引导补练不改变独立掌握检测记录",
      uncertain: "",
      nextStem: "",
      masteryBefore: prev?.mastery || "",
      mastery: prev?.mastery || "",
      streak: prev?.streak || 0,
      last: prev?.last || "",
      next: prev?.next || "",
      guidedPractice: true,
      drillCompleted: !pending.length,
      subItems: parts.map((i) => ({
        subIndex: i.subIndex,
        subTotal: i.subTotal,
        question: i.question,
        answer: i.answer,
        state: i.state,
        drillAttempts: i.drillAttempts,
      })),
    };
  });
}
