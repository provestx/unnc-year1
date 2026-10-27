import type { Question } from "../lib/workbench-types";
import type { GraderEnv } from "./grader";
import { followupKey, validSubquestions } from "../lib/recall.mjs";
type Env = GraderEnv & { DB: D1Database };
async function key(q: Question) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(followupKey(q)),
      ),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export function canGenerate(q: Question) {
  return (
    q.active &&
    ["部分正确", "错误"].includes(q.drillEvidence?.verdict || "") &&
    !!q.revisedQuestion &&
    !!q.drillEvidence &&
    ["部分正确", "错误"].includes(q.drillEvidence.verdict)
  );
}
export async function loadFollowups(env: Env, questions: Question[]) {
  const rows = await env.DB.prepare(
    "SELECT basis_key,questions FROM recall_followups WHERE status=?",
  )
    .bind("ready")
    .all<{ basis_key: string; questions: string }>()
    .then(
      (r) => r.results,
      () => [],
    );
  const map = new Map(rows.map((r) => [r.basis_key, r.questions]));
  for (const q of questions) {
    if (!canGenerate(q) || q.drillQuestions?.length) continue;
    const text = map.get(await key(q));
    if (text) {
      try {
        const value = JSON.parse(text);
        if (validSubquestions(value)) {
          q.drillQuestions = value;
          q.drillReason = "";
        }
      } catch {}
    }
  }
}
