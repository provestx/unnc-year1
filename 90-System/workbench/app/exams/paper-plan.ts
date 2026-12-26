import type { Batch, Part, Plan } from "../../lib/exams/contract";

// Older blueprints mix authoring directions and candidate instructions.
// Filter only the paper's display copy. Keep the original for editing,
// generation, mark allocation and layout validation.
function candidateText(text: string) {
  let authoring = false,
    compact = false;
  return text
    .split(/(?<=[.!?])(?=\s)|(?<=[。！？;；\n])/u)
    .filter((clause) => {
      const s = clause.trim().normalize("NFKC");
      const continuation =
        authoring &&
        /^(?:provide|include|write)\s+(?:explanations and notes|notes and explanations|worked answers)\s+in (?:English and Chinese|Chinese and English)[.;!]?$/iu.test(
          s,
        );
      authoring =
        /^(?:please\s+)?(?:write|generate|create|draft|set)\s+(?:(?:English|Chinese|bilingual)\s+questions|questions in (?:English|Chinese))[.;!]?$/iu.test(
          s,
        );
      const scenario = compact && /^no custom scenario[.;!]?$/iu.test(s);
      compact =
        /^(?:use|generate)\s+(?:the\s+|a\s+)?compact\s+[a-z]+\s+model\b.*\b(?:targets?\s*["'“\[]|integer parameters\b)/iu.test(
          s,
        );
      return !(authoring || continuation || compact || scenario);
    })
    .join("")
    .trim();
}

export function documentPlan(batch: Batch, part: Part): Plan {
  const plan = batch.plan!;
  if (part !== "paper" || batch.input.mode !== "mock") return plan;
  return {
    ...plan,
    rules: plan.rules?.map(candidateText).filter(Boolean),
    sections: plan.sections.map((section) => ({
      ...section,
      instructions: candidateText(section.instructions),
    })),
  };
}
