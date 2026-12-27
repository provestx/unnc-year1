import { gapTarget, market, marketAtPrice } from "./linear";
type Question = { stem: string; parts: { ask: string }[] };

// The caller separately checks exact and number-masked equations. Here a
// formula, a page number or a stock instruction is not evidence of a shared
// scenario. Keep Han characters separate so no tokenizer or network is needed.
const filler = new Set(
  (
    "a an the and of in on to for from at by with per as or if into this that these those it its " +
    "is are was were be has have had can will would may does do use using given let consider " +
    "what which how find determine calculate compute solve show explain state following question " +
    "shown above below provided each function equation graph " +
    "zero one two three four five six seven eight nine ten eleven twelve hundred thousand " +
    "的 了 在 是 和 与 为 将 有 已 知 设 请 求 若 则 零 〇 一 二 三 四 五 六 七 八 九 十 百 千 万 两"
  ).split(" "),
);
function terms(text: string) {
  const plain = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$+[^$]*\$+/gu, " ");
  const words = plain.match(/\p{Script=Han}|[a-z]{2,}/gu) ?? [];
  return words
    .filter((word) => !filler.has(word))
    .map((word) => word.replace(/([^s])s$/u, "$1"));
}

function pairs(words: string[]) {
  return [...new Set(words.slice(1).map((w, i) => words[i] + " " + w))];
}
function substantial(words: string[], minimum: number) {
  // Han conveys more per character. A pair of repeated words never suffices.
  return (
    words.length >= 3 &&
    words.reduce(
      (n, w) => n + (w.length === 1 ? 2 : Math.min(w.length, 8)),
      0,
    ) >= minimum
  );
}

// Catch short exercises that have too little vocabulary for the passage
// check. A concrete expression and the operation must travel together:
// e.g. differentiation and integration of the same function are distinct.
const tasks = [
  [
    "differentiate",
    /\b(?:differentiate|derivatives?|differentiation)\b|求导|导数/u,
  ],
  ["integrate", /\b(?:integrate|integral|antiderivative)\b|积分/u],
  ["slope", /\b(?:slope|gradient)\b|斜率/u],
  ["intercept", /\bintercepts?\b|截距/u],
  ["maximum", /\b(?:maximum|maximi[sz]e)\b|最大/u],
  ["minimum", /\b(?:minimum|minimi[sz]e)\b|最小/u],
  ["graph", /\b(?:sketch|plot|draw|graph)\b|作图|绘制/u],
  ["factor", /\bfactor(?:ise|ize)?\b|因式分解/u],
  ["expand", /\bexpand\b|展开/u],
  ["simplify", /\bsimplify\b|化简/u],
  ["solve", /\b(?:solve|roots?|solution)\b|解方程|求解/u],
] as const;
function exercises(text: string) {
  const keys = new Set<string>();
  const plain = text
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, (s) => "^" + s)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[−－]/gu, "-")
    .replace(/\\(?:left|right)\b|\\[,;! ]|\$+/gu, " ")
    .replace(/\\(?:times|cdot)\b|[×·]/gu, "*")
    .replace(/\\div\b|÷/gu, "/")
    .replace(/\\(?:d|t)?frac\s*\{(\d+)\}\s*\{(\d+)\}/gu, "$1/$2")
    .replace(/\^\s*\{(\d+)\}/gu, "^$1");
  for (const segment of plain.split(
    /[?？;；\n]|(?:\bq(?:uestion)?\s*|(?:^|[.?!]\s+))\d{1,2}\.\s+(?=[a-z]{2,})/gu,
  )) {
    const task = tasks.find(([, pattern]) => pattern.test(segment))?.[0];
    const evaluation =
      /\b(?:calculate|compute|evaluate|find|determine|what|value)\b|求|算/u.test(
        segment,
      );
    // Keep variable relationships, signs, powers and grouping. Do not treat page
    // numbers, isolated givens, units or a generic identity as a problem.
    const pieces = segment
      .replace(/[a-z]{2,}/gu, "|")
      .replace(/\.(?!\d)/gu, "|")
      .split(/[^a-z0-9.+*/=^()\s-]+/gu);
    for (const piece of pieces) {
      const expression = piece.replace(/\s/gu, "");
      if (
        expression.length > 80 ||
        !/\d/u.test(expression) ||
        !/[a-z\d)][+\-*/^][a-z\d(]|(?:\d[a-z]|[a-z]\d).*=/u.test(expression)
      )
        continue;
      const operation =
        task ?? (expression.includes("=") ? "solve" : "evaluate");
      if (!task && !evaluation && !expression.includes("=")) continue;
      // Rename variables in first-use order. Reusing a variable must
      // remain distinct from introducing a second independent variable.
      const variables = new Map<string, number>();
      const shape = expression.replace(/[a-z]|\d+(?:\.\d+)?/gu, (s, i) => {
        if (/^[a-z]$/u.test(s)) {
          if (!variables.has(s)) variables.set(s, variables.size);
          return "@" + variables.get(s);
        }
        return expression[i - 1] === "^" ? s : "#";
      });
      keys.add(operation + ":" + shape);
    }
  }
  return keys;
}

// In short generated questions, the two schedules alone look like the
// same "solve" task. Only distinguish explicit goals in a solvable market.
// Never infer a different task for a source paper or an ambiguous prompt.
function marketGoal(text: string) {
  if (/[?？]\s*\S/u.test(text)) return;
  const target = gapTarget(text);
  if (target !== "price" && target !== "gap") return;
  const values = marketAtPrice(text);
  if (values?.clearingPrice !== undefined) return target;
}
type MarketGoal = ReturnType<typeof marketGoal>;
function distinctGoals(prior: MarketGoal, current: MarketGoal) {
  return prior !== undefined && current !== undefined && prior !== current;
}

// Each stored part is the full compiled stem + " " + ask, without model
// metadata. Match the visible numerical givens and the specific operation
// emitted by numerical.ts. A template alone is not a repeated problem.
function numericalKey(text: string): string | undefined {
  const s = text
    .replace(/²/gu, "^2")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[−－]/gu, "-")
    .replace(/\\(?:left|right|cdot|times)\b|[×*]|\$|\s/gu, "")
    .replace(/\^\{2\}/gu, "^2")
    .replace(/\\(?:leq?|geq?)(?![a-z])/gu, (op) =>
      op.startsWith("\\l") ? "≤" : "≥",
    );
  const points = /\((-?\d+),(-?\d+)\),\((-?\d+),(-?\d+)\)[.。](.+)$/u.exec(s);
  if (points) {
    const goal = points[5];
    const target = /^(?:whatisthesignedslope|有符号斜率)/u.test(goal)
      ? "slope"
      : /^(?:determinetheequationoftheline|写出直线方程)/u.test(goal)
        ? "equation"
        : undefined;
    if (target)
      return JSON.stringify([
        "line",
        points[1] + "," + points[2],
        points[3] + "," + points[4],
        target,
      ]);
  }
  const lines =
    /ay=(-?\d+x[+-]\d+),by=(-?\d+x[+-]\d+)[.。](?:findtheintersection|求a和b的交点)/u.exec(
      s,
    );
  if (lines) return JSON.stringify(["intersection", ...lines.slice(1).sort()]);
  const curves =
    /(?:demand|需求)p=(\d+-\d*q),(?:supply|供给)p=((?:\d+\+)?\d*q)[.。](.+)$/u.exec(
      s,
    );
  if (curves) {
    const goal = curves[3];
    const cap =
      /^(?:atapriceceilingof|在价格上限为)(\d+)[^?？。]{0,48}(?:shortage|短缺量)/u.exec(
        goal,
      );
    const target = cap
      ? "shortage:" + cap[1]
      : /^(?:findtheequilibriumprice|求均衡价格)/u.test(goal)
        ? "price"
        : /^(?:findtheequilibriumquantity|求均衡数量)/u.test(goal)
          ? "quantity"
          : /^(?:findthemarketequilibrium|求市场均衡点)/u.test(goal)
            ? "equilibrium"
            : undefined;
    if (target) return JSON.stringify(["market", curves[1], curves[2], target]);
  }
  const curve = /y=(-?\d+x\^2[+-]\d+x[+-]\d+)[.。](.+)$/u.exec(s);
  if (curve) {
    const goal = curve[2];
    if (
      /^(?:whichpointisthevertex|findthevertex|哪个点是顶点|求顶点)/u.test(goal)
    )
      return "vertex:" + curve[1];
    const bound =
      /^(?:findthelengthoftheintervalwhere|求满足该条件的区间长度,)y([≤≥]-?\d+)/u.exec(
        goal,
      );
    if (bound) return "span:" + curve[1] + ":" + bound[1];
  }
}

// Restrict the exception to earlier exercises with two independently
// recoverable schedules. Identical data, stock number swaps and source
// papers still go through the normal duplicate checks.
function schedules(text: string) {
  if (!/demand|supply|需求|供给/iu.test(text)) return;
  const lines = market(text, "p");
  const d = lines.get("d"),
    s = lines.get("s");
  if (d?.length === 1 && s?.length === 1 && d[0][0] < 0 && s[0][0] > 0)
    return JSON.stringify(
      [...d[0], ...s[0]].map((v) => Number(v.toPrecision(10))),
    );
}

// Compare within local passages, never a union of words from an entire paper.
// Overlapping passages also cover questions spanning a window boundary.
const span = 48;
export function originality(
  pages: { role: string; text: string }[],
  previous: string[],
) {
  const index = new Map<string, Set<string>[]>();
  const modelsByPassage = new WeakMap<
    Set<string>,
    { key: string; goal: MarketGoal }
  >();
  function remember(words: string[], schedulesKey?: string, goal?: MarketGoal) {
    for (let start = 0; start < words.length; start += span / 2) {
      const window = words.slice(start, start + span);
      const phrases = pairs(window);
      const passage = new Set(window);
      if (schedulesKey)
        modelsByPassage.set(passage, { key: schedulesKey, goal });
      for (const phrase of phrases) {
        const matches = index.get(phrase);
        if (matches) matches.push(passage);
        else index.set(phrase, [passage]);
      }
      if (start + span >= words.length) break;
    }
  }
  const knownExercises = new Map<string, MarketGoal>();
  function rememberExercise(key: string, goal: MarketGoal) {
    // Once both operations occur, any further match is a duplicate.
    if (knownExercises.has(key) && knownExercises.get(key) !== goal)
      goal = undefined;
    knownExercises.set(key, goal);
  }
  const knownModels = new Set<string>();
  function indexQuestion(text: string, previous = false) {
    const goal = previous ? marketGoal(text) : undefined;
    remember(terms(text), previous ? schedules(text) : undefined, goal);
    const model = numericalKey(text);
    if (model) knownModels.add(model);
    for (const key of exercises(text)) rememberExercise(key, goal);
  }
  for (const page of pages) if (page.role === "mock") indexQuestion(page.text);
  for (const last of previous) indexQuestion(last, true);

  function similar(
    words: string[],
    schedulesKey: string | undefined,
    goal: MarketGoal,
    context?: string[],
  ) {
    const keys = [...new Set(words)];
    if (!substantial(keys, 20)) return false;
    const phrases = pairs(words);
    // Look up adjacent pairs first, then measure distinct vocabulary. A
    // matching task alone cannot override an unrelated stem.
    const hits = new Map<Set<string>, number>();
    for (const phrase of phrases) {
      for (const passage of index.get(phrase) ?? [])
        hits.set(passage, (hits.get(passage) ?? 0) + 1);
    }
    for (const [passage, count] of hits) {
      if (count < phrases.length * 0.4) continue;
      const other = modelsByPassage.get(passage);
      // A source passage never receives model metadata, so changing the
      // requested measure cannot exempt a copy of the reference paper.
      if (
        schedulesKey &&
        other &&
        (schedulesKey !== other.key || distinctGoals(other.goal, goal))
      )
        continue;
      const shared = keys.filter((word) => passage.has(word)).length;
      if (shared < 3) continue;
      if (!context) {
        if (shared >= keys.length * 0.72) return true;
        continue;
      }
      const anchors = context.filter((word) => passage.has(word)).length;
      if (shared >= keys.length * 0.72 && anchors >= context.length * 0.6)
        return true;
      // More wording may change when the task also matches. Still require
      // several words in the stem, not just a repeated question suffix.
      if (
        count >= 3 &&
        shared >= 5 &&
        shared >= keys.length * 0.62 &&
        anchors >= Math.max(3, context.length * 0.5)
      )
        return true;
    }
    return false;
  }

  return (question: Question): boolean => {
    const models = question.parts.map(({ ask }) =>
      numericalKey(question.stem + " " + ask),
    );
    if (models.some((k) => k && knownModels.has(k))) return false;
    // The fixed prompts and shapes of compact questions are intentionally
    // repeated. Fall back to the old checks for any unrecognised part.
    const structured = models.every(Boolean);
    const schedulesKey = schedules(question.stem);
    const goal =
      question.parts.length === 1
        ? marketGoal(question.stem + " " + question.parts[0].ask)
        : undefined;
    const stem = terms(question.stem);
    const context = [...new Set(stem)];
    const parts = question.parts.map(({ ask }) => terms(ask));
    const keys: [string, MarketGoal][] = [];
    // A control in the stem can turn the same short equation prompt into
    // a passage. Only strip stock market vocabulary for this routing test.
    // A substantive scenario still receives the full passage comparison.
    const shortGoal =
      schedulesKey &&
      !substantial(
        context.filter(
          (word) =>
            !/^(?:market|demand|supply|price|ceiling|cap|floor)$/u.test(word),
        ),
        10,
      )
        ? goal
        : undefined;
    const passage = substantial(context, 10);
    if (!structured && passage) {
      for (let i = 0; i < stem.length; i += span / 2) {
        const chunk = stem.slice(i, i + span / 2);
        if (similar(chunk, schedulesKey, shortGoal)) return false;
      }
      if (
        stem.length < span / 2 &&
        parts.some((part) =>
          similar(
            [...stem, ...part].slice(0, span / 2),
            schedulesKey,
            shortGoal,
            context,
          ),
        )
      )
        return false;
    }
    if (!structured && (!passage || shortGoal)) {
      for (const { ask } of question.parts) {
        const text = question.stem + " " + ask;
        const partGoal = question.parts.length === 1 ? goal : marketGoal(text);
        for (const key of exercises(text)) {
          const prior = knownExercises.get(key);
          if (knownExercises.has(key) && !distinctGoals(prior, partGoal))
            return false;
          keys.push([key, partGoal]);
        }
      }
    }
    // Commit only after every part has passed, including for retries.
    for (const key of models) if (key) knownModels.add(key);
    for (const [key, goal] of keys) rememberExercise(key, goal);
    for (const part of parts)
      remember([...stem, ...part], schedulesKey, shortGoal);
    return true;
  };
}
