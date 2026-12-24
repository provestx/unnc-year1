// The same course keeps its ink and specimen in the catalogue and on Today.
const specimens = [
  // Ginkgo
  [
    "M30 65Q34 49 32 39C20 34 9 35 5 19L9 18L10 14L14 14L16 10L20 11L25 8L32 23L35 7L40 9L44 8L46 12L51 12L53 16L58 17C55 30 42 36 32 39",
    "M32 39Q24 27 11 18M32 39Q29 25 18 13M32 39L25 12M32 39L32 23M32 39L37 11M32 39Q38 20 45 13M32 39Q42 25 53 18M32 39Q43 32 52 24M32 39Q22 33 12 26",
  ],
  // Bamboo
  [
    "M15 66L26 43L34 23L42 5M23 43L29 45M31 23L37 25M34 24Q14 18 7 6Q25 10 34 24M33 26Q17 24 6 36Q23 35 33 26M27 44Q43 42 58 23Q40 27 27 44M28 45Q48 42 60 53Q42 54 28 45",
    "M12 10L31 22M11 34L31 26M31 42L52 28M33 46L54 51",
  ],
  // Magnolia
  [
    "M17 65Q32 49 30 32M30 37Q10 35 7 16Q23 18 30 37M30 37Q34 19 55 13Q53 32 30 37M21 20Q19 12 28 4Q37 11 38 22M30 53Q39 40 57 42Q48 57 30 53M24 55Q11 53 8 40Q23 42 24 55",
    "M30 36Q22 24 12 20M30 36Q45 29 51 18M28 8L29 25M30 53L51 44M23 55L12 44",
  ],
  // Fern
  [
    "M12 66Q36 39 43 15M41 21Q36 11 48 4Q49 15 41 21M39 27Q26 24 26 9Q38 13 39 27M36 34Q43 18 58 19Q51 32 36 34M31 41Q18 36 16 21Q29 26 31 41M27 47Q40 33 53 36Q47 46 27 47M21 54Q8 50 5 36Q19 40 21 54M17 59Q31 49 43 54Q32 64 17 59",
    "M39 27L29 14M36 34L52 22M30 40L20 27M27 47L47 38M21 54L10 41M17 59L37 55",
  ],
  // Lotus
  [
    "M28 66Q33 54 32 42M32 42Q10 45 3 28Q22 28 32 42M32 42Q52 46 61 28Q43 28 32 42M32 42Q12 30 13 15Q27 19 32 42M32 42Q50 31 51 15Q39 18 32 42M24 23Q25 13 32 5Q39 14 40 23M16 53Q32 48 54 53M6 58H22M38 59H51",
    "M32 10V40M17 20L30 38M47 20L34 38M10 31L26 40M54 31L38 40",
  ],
  // Olive / Laurel sprig
  [
    "M14 66Q31 46 47 8M25 51Q13 44 10 31Q23 34 25 51M28 47Q42 46 53 34Q41 34 28 47M34 36Q21 29 20 16Q32 20 34 36M37 32Q50 30 57 18Q46 19 37 32M43 18Q36 11 45 4Q51 11 43 18",
    "M14 36L24 49M48 37L30 46M24 21L33 34M52 21L38 31",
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
  const [outline, veins] = specimens[((tone % specimens.length) + specimens.length) % specimens.length];
  return (
    <svg
      className="course-sprig"
      viewBox="0 0 64 72"
      width="48"
      height="54"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={outline}
        strokeWidth="1.6"
        fill="currentColor"
        fillOpacity=".09"
      />
      <path
        className="sprig-detail"
        d={veins}
        strokeWidth=".9"
        pathLength="1"
      />
    </svg>
  );
}
