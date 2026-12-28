// Shared pure recall logic. Keep filesystem/database initialization out of Workers.
export function splitNumberedSubquestions(text) {
  if (typeof text !== "string") return [];
  const clean = text.trim();
  const pattern =
    /(^|[\s；;。?!？！])(?:[(（]([1-9]\d?)[)）]|([1-9]\d?)[.、:：)）](?!\d))\s*/g;
  const matches = [...clean.matchAll(pattern)];
  if (!matches.length || clean.slice(0, matches[0].index).trim()) return [];
  if (
    matches.length > 10 ||
    matches.some((m, i) => Number(m[2] || m[3]) !== i + 1)
  )
    return [];
  const parts = matches.map((m, i) => {
    const next = matches[i + 1];
    return clean
      .slice(
        m.index + m[0].length,
        next ? next.index + next[1].length : clean.length,
      )
      .trim()
      .replace(/[；;]+$/, "")
      .trim();
  });
  return validSubquestions(parts) ? parts : [];
}
export function validSubquestions(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 10 &&
    value.every(
      (s) => typeof s === "string" && s.trim().length > 1 && s.length <= 600,
    ) &&
    new Set(value.map((s) => s.trim())).size === value.length
  );
}
export function parseRevisionForQuestion(text, id) {
  const result = {
    originalQuestion: null,
    latestRevision: null,
    revisionBasis: null,
    revisionDate: null,
  };
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = new RegExp(
    `^\\s*(?:[-*]|\\d+[.)])\\s+(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*[：:]\\s*(.*)$`,
  );
  let inRecall = false,
    level = 0,
    found = false,
    fence = null;
  const original = [];
  for (const line of (text || "").split(/\r?\n/)) {
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      if (!fence) fence = fm[1][0];
      else if (fm[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^(#{1,6})\s+(.*)/);
    if (heading) {
      if (found && heading[1].length <= level) break;
      if (inRecall && heading[1].length <= level) inRecall = false;
      if (/^Active recall\b/i.test(heading[2])) {
        inRecall = true;
        level = heading[1].length;
      }
      if (found) continue;
    }
    if (!inRecall) continue;
    const match = line.match(start);
    if (match && !found) {
      found = true;
      original.push(match[1]);
      continue;
    }
    if (!found) continue;
    if (/^\s*(?:[-*]|\d+[.)])\s+(?:\*\*)?[A-Z0-9]+-W\d+-RQ\d+\b/.test(line))
      break;
    if (/修订[：:]/.test(line)) {
      // Remove only the final outer delimiter; inner （1） and formula parentheses survive.
      const revision = line.match(
        /(?:([0-9]{4}-[0-9]{2}-[0-9]{2})\s+)?修订[：:]\s*(.*)/,
      );
      if (revision) {
        const wrapped = /[（(](?:\d{4}-\d{2}-\d{2}\s+)?修订/.test(line);
        const body = wrapped
          ? revision[2].trim().replace(/[）)]\s*$/, "")
          : revision[2].trim();
        const marker = body.lastIndexOf("；依据：");
        const alt = body.lastIndexOf("；依据:");
        const at = Math.max(marker, alt);
        result.latestRevision = (at >= 0 ? body.slice(0, at) : body).trim();
        result.revisionBasis = at >= 0 ? body.slice(at + 4).trim() : null;
        result.revisionDate = revision[1] || null;
      }
    } else if (line.trim() && /^\s+/.test(line) && !result.latestRevision) {
      original.push(line.trim());
    } else if (line.trim() && !/^\s+/.test(line)) break;
  }
  result.originalQuestion =
    original
      .join("\n")
      .replace(/\*\*|`/g, "")
      .trim() || null;
  return result;
}
export function followupKey(q) {
  return JSON.stringify([
    q.id,
    q.last,
    q.revisedQuestion || "",
    q.revisionBasis || "",
    q.drillEvidence || null,
  ]);
}
export function effectiveSubquestions(item) {
  if (!["部分正确", "错误"].includes(item.verdict)) return [];
  // An old structured array is not authoritative after a stem correction.
  if (
    validSubquestions(item.nextQuestions) &&
    (!item.correctionNote || item.nextQuestionsSource === item.nextStem)
  )
    return item.nextQuestions.map((s) => s.trim());
  return splitNumberedSubquestions(item.nextStem);
}
export function canonicalSession(payload, questions, previous = null) {
  // Saved pre-retirement rounds stay readable; new callers use recall.
  if (previous?.mode === "mastery") previous = { ...previous, mode: "recall" };

  if (
    !payload ||
    !Array.isArray(payload.items) ||
    payload.items.length < 1 ||
    payload.items.length > 60
  )
    throw new Error("练习题目无效");
  if (
    payload.mode !== undefined &&
    payload.mode !== null &&
    !["recall", "drill"].includes(payload.mode)
  )
    throw new Error("练习模式无效");
  const mode = payload.mode ?? undefined;
  if (
    payload.drillFlow !== undefined &&
    (mode !== "drill" || payload.drillFlow !== "guided-v1")
  )
    throw new Error("追问流程无效");
  const drillFlow = previous?.drillFlow || payload.drillFlow;
  const answerOf = (item) => {
    if (
      !item ||
      typeof item.answer !== "string" ||
      item.answer.length > 10000 ||
      !["pending", "answered", "skipped"].includes(item.state) ||
      (item.state === "answered" && !item.answer.trim())
    )
      throw new Error("回答格式无效：请填写回答或选择不会");
    return { answer: item.answer, state: item.state };
  };
  let items;
  if (previous) {
    if ((previous.mode ?? null) !== (mode ?? null))
      throw new Error("已保存练习的模式不能修改");
    if (previous.items.length !== payload.items.length)
      throw new Error("已保存练习的题目不能替换");
    items = previous.items.map((old, i) => {
      const item = payload.items[i];
      if (
        !item ||
        item.id !== old.id ||
        (item.subIndex ?? 0) !== (old.subIndex ?? 0) ||
        (item.subTotal ?? 0) !== (old.subTotal ?? 0)
      )
        throw new Error("已保存练习的题目不能替换");
      return { ...old, ...answerOf(item) };
    });
  } else {
    const known = new Map(
      questions.filter((q) => q.active).map((q) => [q.id, q]),
    );
    const seen = new Map();
    items = payload.items.map((item) => {
      const answers = answerOf(item),
        q = known.get(item.id);
      if (!q) throw new Error("题目不存在或已停用");
      if (
        (item.course !== undefined && item.course !== q.course) ||
        (item.week !== undefined && item.week !== q.week)
      )
        throw new Error("题目课程或来源周不匹配");
      const n = (seen.get(q.id) || 0) + 1;
      seen.set(q.id, n);
      if (mode === "drill") {
        if (!validSubquestions(q.drillQuestions))
          throw new Error("题目不满足错题追问条件：" + q.id);
        if (
          item.subIndex !== n ||
          item.subTotal !== q.drillQuestions.length ||
          n > q.drillQuestions.length
        )
          throw new Error("小问数量或序号不匹配");
        return {
          id: q.id,
          course: q.course,
          week: q.week,
          question: q.drillQuestions[n - 1],
          ...(n === 1
            ? { originalQuestion: q.originalQuestion || q.question }
            : {}),
          subIndex: n,
          subTotal: q.drillQuestions.length,
          ...answers,
        };
      }
      if (n !== 1) throw new Error("题目不存在或重复");
      if (mode === "recall" && (!q.hasReliableOriginal || !q.originalQuestion))
        throw new Error("题目缺少可靠完整题干：" + q.id);
      return {
        id: q.id,
        course: q.course,
        week: q.week,
        question: mode === "recall" ? q.originalQuestion : q.question,
        ...answers,
      };
    });
    if (mode && seen.size > 6) throw new Error("每轮最多 6 道原题");
    if (mode === "drill")
      for (const [id, n] of seen)
        if (n !== known.get(id).drillQuestions.length)
          throw new Error("小问数量不匹配");
  }
  let version = 2166136261;
  for (const char of JSON.stringify(
    items.map((i) => [i.id, i.question, i.subIndex]),
  ))
    version = Math.imul(version ^ char.charCodeAt(0), 16777619) >>> 0;
  return {
    workspace: "personal",
    mode,
    ...(drillFlow ? { drillFlow } : {}),
    stemVersion: previous?.stemVersion || "stems-" + version.toString(16),
    items,
    index: Math.max(
      0,
      Math.min(Math.trunc(Number(payload.index)) || 0, items.length),
    ),
    label:
      previous?.label ||
      (typeof payload.label === "string"
        ? payload.label.slice(0, 100)
        : mode === "drill"
          ? "错题追问"
          : "回忆练习"),
  };
}

export function drillPassed(item) {
  const latest = item?.drillAttempts?.at(-1);
  return (
    latest?.verdict === "正确" &&
    latest.answer === item.answer &&
    latest.keyPoints?.length > 0
  );
}
// Only server-stored checks may unlock progression. Client attempts are never copied by canonicalSession.
export function validateDrillProgress(input, next, previous = null) {
  if (next.drillFlow !== "guided-v1") return;
  const index = previous?.index || 0;
  if (previous)
    for (let n = 0; n < index; n++)
      if (
        next.items[n].answer !== previous.items[n].answer ||
        next.items[n].state !== previous.items[n].state
      )
        throw new Error("已完成小问的原答不能修改");
  if (next.index === index) return;
  if (
    !previous ||
    !input.advanceDrill ||
    next.index !== index + 1 ||
    !drillPassed(next.items[index])
  )
    throw new Error("当前要点答对后才能进入下一问");
}
