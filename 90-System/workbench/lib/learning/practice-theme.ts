export type PracticeThemeKey = "initial" | "review" | "recall" | "drill";

export type PracticeThemeInfo = {
  key: PracticeThemeKey;
  kicker: string;
  badge: string;
  badgeVariant: "default" | "secondary" | "outline";
  title: string;
  answerTitle: string;
  pickerLegend: string;
  startButton: string;
  backButton: string;
  prepareHeading: string;
  description: string;
  subtitle: string;
};

export const PRACTICE_THEMES: Record<PracticeThemeKey, PracticeThemeInfo> = {
  initial: {
    key: "initial",
    kicker: "初次练习 · 课件检测",
    badge: "初次练习",
    badgeVariant: "default",
    title: "初次练习",
    answerTitle: "初次练习 · 课件检测",
    pickerLegend: "初次练习 · 选择题目（最多 20 题）",
    startButton: "开始初次练习",
    backButton: "返回初次练习",
    prepareHeading: "准备初次练习",
    description:
      "本课件的首次学习检测。作答结果将建立初始掌握度基线，并自动加入后续间隔复习计划。",
    subtitle:
      "这是本课件的初次检测练习。可以分批保存，有文字作答的题可主动批改；空题和“不会”会单独保留。",
  },
  review: {
    key: "review",
    kicker: "复测模块 · 间隔复习",
    badge: "复测模块",
    badgeVariant: "secondary",
    title: "到期复测",
    answerTitle: "到期复测 · 间隔复习",
    pickerLegend: "复测练习 · 选择题目（最多 20 题）",
    startButton: "开始到期复测",
    backButton: "返回复测",
    prepareHeading: "准备到期复测",
    description:
      "针对此前作答与间隔复习安排的巩固复测。作答批改后将刷新艾宾浩斯记忆周期与课件掌握度。",
    subtitle:
      "本次为周期性巩固复测，重点检验记忆保留与理解深化，完成批改将更新掌握进度。",
  },
  recall: {
    key: "recall",
    kicker: "回忆练习 · 自主巩固",
    badge: "常规练习",
    badgeVariant: "outline",
    title: "回忆练习",
    answerTitle: "回忆练习",
    pickerLegend: "回忆练习 · 选择题目（最多 20 题）",
    startButton: "开始个人练习",
    backButton: "返回回忆练习",
    prepareHeading: "准备回忆练习",
    description: "通过主动回忆提取加深理解，可随时分批保存或提交 AI 批改。",
    subtitle:
      "可以分批保存。有文字作答的题可主动批改；空题和“不会”会单独保留。",
  },
  drill: {
    key: "drill",
    kicker: "精细追问 · 深度探究",
    badge: "精细追问",
    badgeVariant: "outline",
    title: "精细追问",
    answerTitle: "精细追问",
    pickerLegend: "精细追问 · 选择题目",
    startButton: "开始精细追问",
    backButton: "返回精细追问",
    prepareHeading: "准备精细追问",
    description: "围绕错题与核心概念展开针对性提问，强化底层逻辑理解。",
    subtitle: "针对核心难点展开多维度辨析，可随时分步探究与提问。",
  },
};

export function getPracticeThemeInfo(key: PracticeThemeKey): PracticeThemeInfo {
  return PRACTICE_THEMES[key] || PRACTICE_THEMES.recall;
}

export function resolvePracticeTheme(options: {
  mode?: string;
  pentry?: string;
  reviewStartBasis?: unknown;
  session?: {
    mode?: string;
    reviewBasis?: unknown;
    reviewLegacyTask?: unknown;
  } | null;
}): PracticeThemeInfo {
  if (options.mode === "drill" || options.session?.mode === "drill") {
    return PRACTICE_THEMES.drill;
  }
  if (
    options.pentry === "review" ||
    Boolean(options.reviewStartBasis) ||
    Boolean(options.session?.reviewBasis) ||
    Boolean(options.session?.reviewLegacyTask)
  ) {
    return PRACTICE_THEMES.review;
  }
  if (options.pentry === "initial") {
    return PRACTICE_THEMES.initial;
  }
  return PRACTICE_THEMES.recall;
}
