import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import type { Batch, Inputs, Plan } from "../../lib/exams/contract";
import type { OwnedMaterial } from "../../lib/materials/display";

export type Source = Inputs["sources"][number];
export type Goal = "quick" | "reference" | "custom";
export type Draft = Inputs & { goal: Goal };

// A draft may be mid-edit (no required role yet, or an inverted range).
// The wire contract remains stricter. Never restore OCR consent, source text,
// names, answers or a provider response from browser storage.
const selection = z.object({
  goal: z.enum(["quick", "reference", "custom"]),
  sources: z
    .array(
      z.object({
        versionId: uuid,
        role: z.enum(["course", "mock", "syllabus"]),
        from: z.number().finite().optional(),
        to: z.number().finite().optional(),
        allPages: z.literal(true).optional(),
      }),
    )
    .max(12),
});

export function examDrafts(owner: string) {
  const memory = new Map<string, string>();
  function get(key: string) {
    try {
      return (
        memory.get(key) ?? sessionStorage.getItem("exam:" + owner + ":" + key)
      );
    } catch {
      return memory.get(key);
    }
  }
  function put(key: string, value: string) {
    memory.set(key, value);
    try {
      sessionStorage.setItem("exam:" + owner + ":" + key, value);
    } catch {
      // Safari private browsing or full storage. Switching mode still works.
    }
  }
  return {
    recent: () => get("recent"),
    save({ courseId, mode, goal, sources }: Draft) {
      if (!courseId) return;
      put("recent", courseId);
      put(courseId, mode);
      put(
        courseId + ":" + mode,
        JSON.stringify({
          goal,
          sources: sources.map(({ role, versionId, from, to, allPages }) => ({
            role,
            versionId,
            from,
            to,
            allPages,
          })),
        }),
      );
    },
    restore(
      courseId: string,
      materials: OwnedMaterial[] | undefined,
      mode: Inputs["mode"] = get(courseId) === "notes" ? "notes" : "mock",
    ): Draft {
      try {
        const saved = selection.parse(
          JSON.parse(get(courseId + ":" + mode) ?? "{}"),
        );
        if (!materials)
          return { courseId, mode, sources: saved.sources, goal: saved.goal };
        const available = new Set(
          materials
            .filter((m) => m.courseId === courseId)
            .map((m) => m.materialVersionId),
        );
        const sources = saved.sources.filter((s) =>
          available.delete(s.versionId),
        );
        return { courseId, mode, sources, goal: saved.goal };
      } catch {
        return { courseId, mode, sources: [], goal: "reference" };
      }
    },
  };
}

export function selectionKey({ courseId, mode, sources }: Inputs) {
  return JSON.stringify([
    courseId,
    mode,
    sources.map((s) => [
      s.versionId,
      s.role,
      s.from,
      s.to,
      s.allPages,
      s.readableOnly,
    ]),
  ]);
}

export function pageIssue(s: Source, total?: number) {
  const { from = 1, to = total || 2000 } = s;
  if (![from, to].every((n) => Number.isInteger(n) && n > 0))
    return "页码请填写从 1 开始的整数。";
  if (total && (from > total || to > total))
    return (
      "这份资料仅有 " +
      total +
      " 页，请修改" +
      (from > total ? "起始页" : "末页") +
      "。"
    );
  if (from > 2000 || to > 2000) return "页码不能超过 2000。";
  if (from > to) return "起始页不能大于末页。";
  if (s.allPages && (from !== 1 || !s.to || (total && total !== to)))
    return "页数已变化，请重新全选。";
  return "";
}

export type EditedPlan = {
  id: string;
  key: string;
  original: Plan;
  plan: Plan;
  count: number;
  topics: string[];
  topic: string;
  goal: Goal;
};

export function suggestedPlan(plan: Plan, goal: Goal): Plan {
  if (goal !== "quick") return plan;
  return {
    ...plan,
    minutes: 15,
    rules: [],
    sections: [
      {
        type: plan.sections.find((s) => s.choice)?.type || "单选题",
        level: plan.sections.find((s) => s.choice)?.level ?? "standard",
        choice: true,
        count: 2,
        marks: 2,
        instructions: "",
        optionCount: plan.sections.find((s) => s.choice)?.optionCount,
      },
    ],
  };
}

export function startPlan(
  batch: Batch,
  goal: Goal,
  previous?: EditedPlan,
): EditedPlan {
  const original = batch.plan!;
  const suggested = suggestedPlan(original, goal);
  if (previous?.id === batch.id && previous.goal === goal) return previous;
  // Carry edits only for the same ordered page selection. Preserve the
  // selected topics even if the new suggestion no longer mentions one.
  const plan = previous
    ? { ...previous.plan, unknown: original.unknown }
    : suggested;
  return {
    id: batch.id,
    key: selectionKey(batch.input),
    original,
    goal,
    plan,
    count: previous?.count ?? 1,
    topic: previous?.topic ?? "",
    topics: [...new Set([...(previous?.topics ?? []), ...original.topics])],
  };
}
