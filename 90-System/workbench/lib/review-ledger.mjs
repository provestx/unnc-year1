// Publication time is unrelated to whether a learning event is in Git. Read
// the actual answer ledger, covering only the question IDs in each section.
export function answerLedger(text) {
  const coverage = {},
    events = {};
  for (const section of text.split(/(?=^##\s)/m)) {
    const heading = section.split("\n", 1)[0];
    const stamp = heading.match(/^##\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/);
    const parsed = stamp ? new Date(`${stamp[1]}T${stamp[2]}:00+08:00`) : null;
    const at =
      parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : "";
    const ids = [
      ...section.matchAll(/^###\s+([A-Z0-9]+-W\d+-RQ\d+)(?=[\s（(]|$)/gm),
    ].map((m) => m[1]);
    const sessionId = heading.match(
      /练习\s*ID\s*[:：]?\s*([a-f0-9-]{36})/i,
    )?.[1];
    if (sessionId)
      coverage[sessionId] = { questionIds: [...new Set(ids)], recordedAt: at };
    for (const id of ids)
      if (!/补练|引导/.test(heading) && at && (!events[id] || at > events[id]))
        events[id] = at;
  }
  return { coverage, events };
}

export function reviewMayOverlay(snapshot, row, item, question) {
  if (!item.verdict || item.guidedPractice || !row.graded_at) return false;
  const covered = snapshot.reviewCoverage?.[row.session_id];
  if (covered?.questionIds?.includes(item.id)) return false;
  // A remote imported flag alone does not prove this snapshot includes it.
  // Unknown legacy coverage remains eligible until a newer formal event is known.
  const formal = snapshot.formalEvents?.[item.id];
  if (formal && Date.parse(formal) >= Date.parse(row.graded_at)) return false;
  if (question.last && item.last && question.last > item.last) return false;
  return true;
}

export function validAnswered(item) {
  return (
    item?.state === "answered" &&
    typeof item.answer === "string" &&
    !!item.answer.trim()
  );
}

/** @param {import('./workbench-types').Review | null} review */
export function sessionSummary(payload, row, review = null) {
  const items = Array.isArray(payload.items)
    ? payload.items.filter(
        (i) => i && typeof i === "object" && !Array.isArray(i),
      )
    : [];
  const answered = items.filter(validAnswered).length;
  const historyStatus =
    row.status === "draft"
      ? "draft"
      : !answered
        ? "no-answer"
        : review?.status === "graded"
          ? review.importedAt
            ? "imported"
            : "unimported"
          : review?.status === "grading"
            ? "grading"
            : review?.status === "failed"
              ? "failed"
              : "pending";
  return {
    id: row.id,
    historyStatus,
    label: typeof payload.label === "string" ? payload.label : "练习记录",
    mode: payload.mode === "mastery" ? "recall" : payload.mode,
    index: Number.isInteger(payload.index) ? payload.index : 0,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: null,
    archiveVersion: row.archive_version || "",
    summaryOnly: true,
    itemCount: items.length,
    questionCount: new Set(items.map((i) => i.id || i.question)).size,
    answeredCount: answered,
    items: items.map((i) => ({
      id: i.id,
      course: i.course,
      week: i.week,
      question: i.question,
      state: i.state,
      answer: "",
      subIndex: i.subIndex,
      subTotal: i.subTotal,
    })),
    review: review
      ? {
          ...review,
          error: review.error ? "批改暂时失败，请打开本轮查看。" : null,
          items: [],
        }
      : null,
    hasValidAnswer: answered > 0,
  };
}
