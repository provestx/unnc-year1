// The same course keeps its ink and clay vessel in the catalog and on Today.
// Pot, stem and ochre details share a baseline even in a 32px-wide row.
const specimens = [
  // Ginkgo fan, round flask
  [
    "M25 40 Q32 41 39 40 L38 46 C54 51 49 66 37 67 H27 C13 66 12 50 26 46 Z",
    "M32 40 Q34 31 30 26 C17 25 10 20 9 13 Q13 13 14 9 Q20 10 24 5 L30 17 L32 5 Q37 8 43 7 Q44 12 49 12 C47 19 40 24 30 26",
    "M30 26 L19 14 M30 26 L38 13 M22 57 Q30 60 42 56",
  ],
  // Bamboo, tall cylinder
  [
    "M20 37 Q31 39 44 37 L42 65 Q33 68 23 66 Z",
    "M29 38 L39 6 M34 24 Q24 9 10 11 Q20 22 34 24 M35 19 Q45 8 55 11 Q47 18 35 19 M31 31 Q45 31 51 22 Q39 23 31 31",
    "M30 25 L36 27 M21 44 Q32 46 43 44",
  ],
  // Magnolia, flared neck
  [
    "M22 41 Q29 43 41 41 L37 49 Q51 61 42 66 H22 Q12 60 27 49 Z",
    "M32 42 Q32 34 29 27 Q14 25 13 11 Q22 12 29 23 Q35 11 47 10 Q44 28 29 27 M22 14 Q23 9 28 4 Q35 9 36 16 M32 37 Q40 25 54 27 Q46 37 32 37",
    "M28 11 L29 21 M26 49 Q31 50 37 49",
  ],
  // Fern, shallow bowl
  [
    "M11 47 Q31 49 53 47 Q51 64 34 66 H29 Q13 63 11 47 Z",
    "M26 48 Q28 30 42 14 Q41 7 51 4 Q51 12 42 14 M34 25 Q23 22 26 9 Q35 16 34 25 M31 31 Q39 19 55 22 Q46 31 31 31 M28 38 Q15 35 13 21 Q25 25 28 38 M27 43 Q35 33 49 36 Q39 45 27 43",
    "M14 53 Q31 56 50 53",
  ],
  // Lotus, footed cup
  [
    "M15 43 Q33 45 49 43 Q48 57 36 60 L39 66 H24 L28 60 Q16 56 15 43 Z",
    "M32 44 Q31 38 32 31 Q14 32 6 18 Q19 15 32 31 Q42 16 58 18 Q51 31 32 31 M32 31 Q18 18 32 5 Q45 18 32 31",
    "M32 14 V29 M17 49 Q29 51 47 49",
  ],
  // Olive, narrow pitcher
  [
    "M24 39 Q32 40 39 38 L37 46 Q49 54 41 66 H23 Q14 54 27 46 Z M38 46 C54 39 56 56 44 58",
    "M31 39 Q29 24 39 11 Q38 6 47 4 Q45 12 39 11 M34 21 Q21 19 20 7 Q31 11 34 21 M32 26 Q43 26 52 14 Q38 16 32 26 M31 34 Q16 34 11 22 Q23 23 31 34",
    "M26 46 Q32 47 37 46 M21 58 Q31 60 43 57",
  ],
];

export function courseTone(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % specimens.length;
}

export function CourseSprig({ tone }: { tone: number }) {
  const [vessel, plant, detail] =
    specimens[
      ((tone % specimens.length) + specimens.length) % specimens.length
    ];
  return (
    <svg
      className="course-sprig"
      viewBox="0 0 64 72"
      width="48"
      height="54"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={vessel}
        vectorEffect="non-scaling-stroke"
        fill="currentColor"
        fillOpacity=".12"
      />
      <path d={plant} vectorEffect="non-scaling-stroke" />
      <path
        className="sprig-detail"
        d={detail}
        stroke="var(--clay-highlight, currentColor)"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
        pathLength="1"
      />
    </svg>
  );
}
