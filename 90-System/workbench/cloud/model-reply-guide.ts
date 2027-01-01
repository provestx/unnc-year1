// Server-authored reminders sit beside the source in the signed request.
// Keep the original template and historical request bytes available for replay.
const jsonEnd =
  "Return one complete JSON object. Escape quotes, backslashes and line breaks in strings. Close each array and object once. Stop immediately after the final closing brace. No Markdown fences, explanations outside JSON or second object.";

const checks = {
  image:
    "Transcribe legible text in reading order. Leave unreadable text empty. Use one visualPages entry with page 1 and unit image. Quote only that text. Put classification and tasks inside draft. For uncertain classification use null courseId and low confidence. Omit unsupported tasks.",
  pages:
    "Keep visualPages and draft as siblings. Keep each original page number once, in order, including blank pages. Cite only text from that page.",
  scan: "Return visualPages only. Use each supplied page number exactly once, in order. Leave unreadable text empty. No draft.",
  material:
    "Return the draft itself. Use only supplied course IDs. Match page numbers and units exactly. Use empty tasks when none are supported. Omit unsupported questions.",
  materialOnly:
    "Return only the material draft. Omit recallQuestions. Use null for unknown courseId and [] for unsupported tasks. Copy page numbers, units and excerpts exactly.",
  questions:
    "Return only schemaVersion and recallQuestions. Each question needs a literal source on its own page. Return fewer questions or [] if evidence runs out. No answers.",
  grade:
    "One item per answer in input order. Copy each answerId and its questionId exactly once. Grade only that answer against its matching question. Keep required fields before optional detail. Omit sources.",
  guided:
    "Return one item for this step with the original IDs. Include keyPoints and nextPrompt. Follow gradingRule when supplied. Only include guidedPoints when the rule requests it.",
  explain:
    "Explain the current question using only the supplied passage. Put explanation, limitation and support inside the item's understanding object. If unsupported use missing and set nextPrompt to NEEDS_SOURCE.",
  check:
    "Assess the student's answer to checkPrompt only. Preserve both IDs. Omit the understanding object. End with one short related question in nextPrompt.",
  "exam-plan-v1":
    "Return plan and evidence only. Match each topic to one numbered reference, starting at topic 1. Keep unsupported coverage in unknown. Do not generate questions yet.",
  "exam-unit-v1":
    "Generate only this unit. Respect repair restrictions. For mock papers count complete questions against unit.size and verify each mark total. Use only supplied line references.",
  "exam-notes-v2":
    "Cover unit.topic only. Return questions and chapter unless repair.only requests just one. Check citations and numerical results. Do not repeat the plan.",
  "exam-language-v1":
    "Return translations only. Match snippet count and order exactly. Keep all placeholders unchanged and in order. No extra commentary.",
};

export function replyGuide(task: keyof typeof checks | "plain") {
  if (task === "plain")
    return "Start with the first supplied marker. Use each marker exactly once on its own line, in order. Blank pages still need a marker. Stop after the last page. No JSON or commentary.";
  return checks[task] + " " + jsonEnd;
}

// The source is a server-serialized JSON object. Keep volatile intake IDs last
// without parsing and reserializing large course documents or changing their prefix.
export function guidedSource(source: string, guide: string, maxBytes = 256000) {
  if (!source.startsWith("{") || !source.endsWith("}") || source === "{}")
    throw new Error("Invalid model source");
  const index = source.startsWith('{"domain":"unnc-intake-model-v1",')
    ? source.indexOf(",")
    : source.length - 1;
  const text =
    source.slice(0, index) +
    ',"replyChecklist":' +
    JSON.stringify(guide) +
    source.slice(index);
  return new TextEncoder().encode(text).length <= maxBytes ? text : source;
}

export function appendVisualGuide(source: string, guide: string) {
  const text = source + "\n" + guide;
  return new TextEncoder().encode(text).length <= 256_000 ? text : source;
}
