import collection from "../data/haiku.json" with { type: "json" };

export function haikuForLocalTime(date: Date) {
  const month = date.getMonth();
  const season = (["春", "夏", "秋", "冬"] as const)[
    Math.floor(((month + 10) % 12) / 3)
  ];
  const hour = date.getHours();
  const period =
    hour < 5 || hour >= 21
      ? "深夜"
      : hour < 11
        ? "早晨"
        : hour < 17
          ? "中午"
          : "傍晚";
  const poems = collection[season][period];
  // Use the local calendar day, independent of daylight saving and time of visit.
  const day = Date.UTC(date.getFullYear(), month, date.getDate()) / 86400000;
  return { season, period, day, poems, index: day % poems.length };
}
