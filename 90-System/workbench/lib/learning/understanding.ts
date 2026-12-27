import { z } from "zod";
import type { LearningSession } from "./domain";

// This context is persisted with the learning session and bound into every
// model hash/egress check. It can never be supplied as an independent grade.
export const understandingRequestSchema = z
  .object({
    question: z.string().trim().min(1).max(2000),
    excerpt: z.string().trim().min(1).max(4000).optional(),
    // Legacy records omit these. The server re-resolves the original page
    // and reconstructs a linked follow-up from the owner's saved answer.
    citationPage: z.number().int().min(1).max(2000).optional(),
    parentSessionId: z.string().uuid().optional(),
  })
  .strict();
export const understandingContextSchema = understandingRequestSchema
  .extend({
    threadId: z.string().uuid().optional(),
    checkPrompt: z.string().trim().min(1).max(600).optional(),
  })
  .strict();
export type UnderstandingContext = z.infer<typeof understandingContextSchema>;
export const understandingExplanationSchema = z
  .object({
    explanation: z.string().trim().min(1).max(1800),
    example: z.string().trim().max(800).optional(),
    limitation: z.string().trim().min(1).max(500),
    support: z.enum(["direct", "boundary", "missing"]).optional(),
  })
  .strict();
export const normalizeUnderstandingWhitespace = (value: string) =>
  value.replace(/\s+/gu, " ").trim();

// One round of the understanding conversation: the question asked, the
// explanation the model gave for it, and any check answers the learner wrote
// against that explanation. A follow-up session carries the whole thread so
// far inside its question, so every round can be reconstructed from the
// latest envelope without extra reads.
export type UnderstandingThreadRound = {
  question: string;
  explanation: string;
  checks: string[];
};
export type UnderstandingFollowupContext = {
  question: string;
  previousQuestion: string;
  previousExplanation: string;
  thread: UnderstandingThreadRound[];
  summarizedRounds: number;
  omittedRounds: number;
};

// The question field is capped at 2000 characters by
// understandingRequestSchema. Keep the built envelope below that cap with
// margin, so a follow-up is never rejected for length.
export const UNDERSTANDING_FOLLOWUP_MAX_QUESTION_LENGTH = 1950;
// Oldest rounds are summarized before newer ones, in stages, so a long
// thread degrades gracefully instead of losing the most recent context.
const SUMMARY_LEVELS = [600, 300, 120];
const SUMMARY_MARKER = "……（已摘要，仅保留开头）";
const ROUND_QUESTION_CAP = 200;
const CHECK_CAP = 100;
const withoutSummaryMarker = (value: string) =>
  value.endsWith(SUMMARY_MARKER)
    ? value.slice(0, value.length - SUMMARY_MARKER.length)
    : value;
const truncate = (value: string, cap: number) =>
  value.length > cap ? value.slice(0, cap) : value;

type FittedRound = {
  number: number;
  question: string;
  explanation: string;
  explanationLevel: number;
  checks: string[];
  dropped: boolean;
};
const renderFollowupQuestion = (
  question: string,
  rounds: readonly FittedRound[],
  omittedRounds: number,
) => {
  const kept = rounds.filter((round) => !round.dropped);
  const header =
    `针对上次讲解继续追问（长度${question.length}）：${question}` +
    `\n对话记录（共${kept.length}轮` +
    (omittedRounds > 0 ? `，另有${omittedRounds}轮最早问答已省略` : "") +
    `，仅供上下文）：`;
  return (
    header +
    kept
      .map(
        (round) =>
          `\n【第${round.number}轮】问（长度${round.question.length}）：${round.question}` +
          `\n答（长度${round.explanation.length}）：${round.explanation}` +
          round.checks
            .map((check) => `\n检查（长度${check.length}）：${check}`)
            .join(""),
      )
      .join("")
  );
};

// Pack the new follow-up question plus the full thread of earlier rounds.
// The current question is always kept verbatim; when the envelope would
// exceed the budget, the oldest rounds are summarized first (their
// explanations collapse to the opening, checks dropped), and only when every
// round is already summarized is the oldest round omitted entirely.
export function buildUnderstandingFollowupQuestion(input: {
  question: string;
  thread: readonly UnderstandingThreadRound[];
  maxLength?: number;
}): {
  question: string;
  includedRounds: number;
  summarizedRounds: number;
  omittedRounds: number;
} {
  const maxLength =
    input.maxLength ?? UNDERSTANDING_FOLLOWUP_MAX_QUESTION_LENGTH;
  const rounds: FittedRound[] = input.thread
    .map((round, index) => ({
      number: index + 1,
      question: truncate(round.question, ROUND_QUESTION_CAP),
      explanation: round.explanation,
      explanationLevel: 0,
      // The request schema trims the whole envelope. Compute the length
      // after trimming the excerpt's tail, even when the cap cuts on a space.
      checks: round.checks
        .slice(0, 1)
        .map((check) => truncate(check, CHECK_CAP).trimEnd()),
      dropped: false,
    }))
    .filter((round) => round.question || round.explanation);
  let omittedRounds = 0;
  // Degrade the oldest round one step at a time until the envelope fits.
  // Every step strictly shrinks the text or drops a round, so this ends.
  while (
    renderFollowupQuestion(input.question, rounds, omittedRounds).length >
      maxLength &&
    rounds.some((round) => !round.dropped)
  ) {
    const target = rounds.find((round) => {
      if (round.dropped) return false;
      if (
        round.explanationLevel < SUMMARY_LEVELS.length &&
        withoutSummaryMarker(round.explanation).length >
          SUMMARY_LEVELS[round.explanationLevel]
      )
        return true;
      return round.checks.length > 0;
    });
    if (target) {
      if (
        target.explanationLevel < SUMMARY_LEVELS.length &&
        withoutSummaryMarker(target.explanation).length >
          SUMMARY_LEVELS[target.explanationLevel]
      ) {
        const cap = SUMMARY_LEVELS[target.explanationLevel];
        target.explanation =
          truncate(withoutSummaryMarker(target.explanation), cap) +
          SUMMARY_MARKER;
        target.explanationLevel += 1;
        target.checks = [];
      } else {
        target.checks = [];
      }
      continue;
    }
    const oldest = rounds.find((round) => !round.dropped);
    if (!oldest) break;
    oldest.dropped = true;
    omittedRounds += 1;
  }
  let question = renderFollowupQuestion(input.question, rounds, omittedRounds);
  if (question.length > maxLength) {
    // Only reachable when the follow-up itself is near the cap: keep the
    // request sendable instead of failing validation server-side.
    question = renderFollowupQuestion(
      truncate(input.question, Math.max(0, maxLength - 60)),
      [],
      0,
    );
    return {
      question,
      includedRounds: 0,
      summarizedRounds: 0,
      omittedRounds: rounds.length,
    };
  }
  const kept = rounds.filter((round) => !round.dropped);
  return {
    question,
    includedRounds: kept.length,
    summarizedRounds: kept.filter((round) => round.explanationLevel > 0).length,
    omittedRounds,
  };
}

// Existing follow-ups store their limited context in the question. Only unpack
// an unambiguous envelope; otherwise display the original text unchanged.
export function unpackUnderstandingFollowup(
  raw: string,
): UnderstandingFollowupContext | null {
  const header = /^针对上次讲解继续追问（长度(\d+)）：/u.exec(raw);
  if (header) {
    const start = header[0].length;
    const end = start + Number(header[1]);
    if (end > raw.length) return null;
    const question = raw.slice(start, end);
    const rest = raw.slice(end);
    const threadHeader =
      /^\n对话记录（共(\d+)轮(?:，另有(\d+)轮最早问答已省略)?，仅供上下文）：/u.exec(
        rest,
      );
    if (threadHeader) {
      let cursor = threadHeader[0].length;
      const count = Number(threadHeader[1]);
      const omittedRounds = Number(threadHeader[2] ?? 0);
      const thread: UnderstandingThreadRound[] = [];
      for (let index = 0; index < count; index += 1) {
        const roundHeader = /^\n【第(\d+)轮】问（长度(\d+)）：/u.exec(
          rest.slice(cursor),
        );
        if (!roundHeader) return null;
        cursor += roundHeader[0].length;
        const questionLength = Number(roundHeader[2]);
        const roundQuestion = rest.slice(cursor, cursor + questionLength);
        if (roundQuestion.length !== questionLength) return null;
        cursor += questionLength;
        const answerHeader = /^\n答（长度(\d+)）：/u.exec(rest.slice(cursor));
        if (!answerHeader) return null;
        cursor += answerHeader[0].length;
        const answerLength = Number(answerHeader[1]);
        const roundExplanation = rest.slice(cursor, cursor + answerLength);
        if (roundExplanation.length !== answerLength) return null;
        cursor += answerLength;
        const checks: string[] = [];
        const checkHeader = /^\n检查（长度(\d+)）：/u.exec(rest.slice(cursor));
        if (checkHeader) {
          cursor += checkHeader[0].length;
          const checkLength = Number(checkHeader[1]);
          const check = rest.slice(cursor, cursor + checkLength);
          if (check.length !== checkLength) return null;
          cursor += checkLength;
          checks.push(check);
        }
        thread.push({
          question: roundQuestion,
          explanation: roundExplanation,
          checks,
        });
      }
      if (cursor !== rest.length || thread.length === 0) return null;
      const last = thread[thread.length - 1];
      return {
        question,
        previousQuestion: last.question,
        previousExplanation: last.explanation,
        thread,
        summarizedRounds: thread.filter((round) =>
          round.explanation.endsWith(SUMMARY_MARKER),
        ).length,
        omittedRounds,
      };
    }
    const priorHeader = /^\n上次问题摘要（长度(\d+)）：/u.exec(rest);
    if (!priorHeader || end > raw.length) return null;
    const priorStart = end + priorHeader[0].length;
    const priorEnd = priorStart + Number(priorHeader[1]);
    const marker = "\n上次讲解摘要（仅供上下文）：";
    if (priorEnd > raw.length || !raw.startsWith(marker, priorEnd)) return null;
    const previousQuestion = raw.slice(priorStart, priorEnd);
    const previousExplanation = raw.slice(priorEnd + marker.length);
    return {
      question,
      previousQuestion,
      previousExplanation,
      thread: [
        {
          question: previousQuestion,
          explanation: previousExplanation,
          checks: [],
        },
      ],
      summarizedRounds: 0,
      omittedRounds: 0,
    };
  }
  const prefix = "针对上次讲解继续追问：";
  const questionMarker = "\n上次问题摘要：";
  const explanationMarker = "\n上次讲解摘要（仅供上下文）：";
  const q = raw.indexOf(questionMarker);
  const e = raw.indexOf(explanationMarker);
  if (
    !raw.startsWith(prefix) ||
    q < prefix.length ||
    e <= q ||
    q !== raw.lastIndexOf(questionMarker) ||
    e !== raw.lastIndexOf(explanationMarker)
  )
    return null;
  const previousQuestion = raw.slice(q + questionMarker.length, e);
  const previousExplanation = raw.slice(e + explanationMarker.length);
  return {
    question: raw.slice(prefix.length, q),
    previousQuestion,
    previousExplanation,
    thread: [
      {
        question: previousQuestion,
        explanation: previousExplanation,
        checks: [],
      },
    ],
    summarizedRounds: 0,
    omittedRounds: 0,
  };
}

export function understandingHasExcerpt(
  context: UnderstandingContext,
  questions: readonly {
    sourceText?: readonly { text: string; page: number; unit?: string }[];
  }[],
) {
  if (
    context.citationPage !== undefined &&
    !questions.some((q) =>
      q.sourceText?.some(
        (s) =>
          (s.unit ?? "page") === "page" &&
          s.page === context.citationPage &&
          (!context.excerpt ||
            normalizeUnderstandingWhitespace(s.text).includes(
              normalizeUnderstandingWhitespace(context.excerpt),
            )),
      ),
    )
  )
    return false;
  return (
    !context.excerpt ||
    questions.some((q) =>
      q.sourceText?.some(
        (s) =>
          s.text.includes(context.excerpt!) ||
          normalizeUnderstandingWhitespace(s.text).includes(
            normalizeUnderstandingWhitespace(context.excerpt!),
          ),
      ),
    )
  );
}

// The preview, actual submission and server validation share the same packing
// rules, including the amount of earlier context that fits this request.
export function understandingFollowup(
  session: LearningSession,
  question: string,
) {
  const raw = session.understanding?.question ?? "";
  const previous = unpackUnderstandingFollowup(raw);
  const explanation = session.answers.find((a) => a.grade?.understanding);
  return buildUnderstandingFollowupQuestion({
    question: question.trim(),
    thread: [
      ...(previous?.thread ?? []),
      {
        question: previous?.question ?? raw,
        explanation: explanation?.grade?.understanding?.explanation ?? "",
        checks: session.answers
          .filter((a) => a !== explanation)
          .map((a) => a.text),
      },
    ],
  });
}

export const understandingHistorySchema = z
  .object({
    threadId: z.string().uuid(),
    page: z.number().int().min(1).max(2000),
    unit: z.enum(["page", "slide", "document", "image"]),
    topic: z.string().max(120),
    check: z.enum(["correct", "partial", "incorrect"]).optional(),
  })
  .strict();

export type UnderstandingHistory = z.infer<typeof understandingHistorySchema>;

export function understandingSummary(
  session: LearningSession,
): UnderstandingHistory | undefined {
  const context = session.understanding;
  const sources = session.source.questions[0]?.sourceText;
  const source =
    sources?.find((s) => s.page === context?.citationPage) ?? sources?.[0];
  if (!context || !source) return;
  const check = session.answers.findLast(
    (a) => a.grade && !a.grade.understanding,
  )?.grade?.verdict;
  return {
    threadId: context.threadId ?? session.sessionId,
    page: source.page,
    unit: source.unit ?? "page",
    topic: normalizeUnderstandingWhitespace(
      context.excerpt ?? source.text,
    ).slice(0, 120),
    ...(check ? { check } : {}),
  };
}
