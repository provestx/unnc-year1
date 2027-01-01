"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { haikuForLocalTime } from "@/lib/today-haiku";
import { useTodayClock } from "./today-greeting-title";
import "./today-haiku.css";

function Landscape({ night }: { night: boolean }) {
  return (
    <svg
      className="haiku-hills"
      aria-hidden="true"
      viewBox="0 0 360 90"
      preserveAspectRatio="none"
    >
      {night ? (
        <path fill="#fffdf0" d="M172 9a15 15 0 1 0 18 20 14 14 0 0 1-18-20" />
      ) : (
        <circle cx="174" cy="33" r="14" fill="var(--sun)" />
      )}
      <path
        fill="currentColor"
        opacity=".12"
        d="M0 83Q31 81 58 66T95 54L130 38Q147 37 163 49T207 56L268 26Q295 14 360 53V90H0Z"
      />
      <path
        fill="currentColor"
        opacity=".22"
        d="M61 90Q109 65 130 67T187 51L222 32Q231 27 245 39L270 50Q284 54 312 35L360 15V90Z"
      />
      <path
        fill="currentColor"
        opacity=".32"
        d="M130 90Q150 78 183 75T242 60Q260 47 277 53T313 48L360 29V90Z"
      />
      <path
        fill="currentColor"
        opacity=".5"
        d="M207 90Q230 81 248 81T297 68Q330 49 360 53V90Z"
      />
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path d="M92 27q5 0 8 4 2-6 9-7m4-6q4 0 6 3 2-4 6-5" />
        <path opacity=".5" d="M33 78h51m-25 5h45m-13-6h30" />
      </g>
    </svg>
  );
}

function Verse({
  season,
  period,
  poems,
  index,
}: ReturnType<typeof haikuForLocalTime>) {
  const [cursor, setCursor] = useState(index);
  return (
    <div className="today-haiku" data-season={season} data-period={period}>
      <Landscape night={period === "深夜"} />
      <span className="haiku-season">{season}</span>
      <span className="haiku-time">{period}</span>
      <div aria-live="polite" aria-atomic="true">
        <div className="haiku-verse" key={cursor}>
          {poems[cursor].split(" ").map((line, i) => (
            <span key={i}>{line}</span>
          ))}
        </div>
      </div>
      <button
        type="button"
        aria-label="换一首俳句"
        title="换一首俳句"
        onClick={() => setCursor((i) => (i + 1) % poems.length)}
      >
        <RefreshCw size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export function TodayHaiku() {
  const now = useTodayClock();
  if (now === null) return <div className="today-haiku" aria-hidden="true" />;
  const selection = haikuForLocalTime(new Date(now));
  return <Verse key={selection.day + selection.period} {...selection} />;
}
