"use client";
import { ChoiceBar, StudyPanel } from "../components/studio/workspace";
import { useEffect, useState } from "react";

const durations = ["15", "25", "45"] as const;
type Minutes = (typeof durations)[number];
type Clock = { minutes: Minutes; remaining: number; end: number | null };
const clockKey = "salistudy:focus-clock:v1";
const resetClock = (minutes: Minutes): Clock => ({
  minutes,
  remaining: Number(minutes) * 60,
  end: null,
});

export function clearFocusClock() {
  try {
    sessionStorage.removeItem(clockKey);
  } catch {
    // Storage can be disabled. The in-memory clock still works.
  }
}

function secondsLeft(clock: Clock) {
  return clock.end === null
    ? clock.remaining
    : Math.min(
        clock.remaining,
        Math.max(0, Math.ceil((clock.end - Date.now()) / 1000)),
      );
}

function readClock(accountId?: string): Clock {
  if (accountId) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(clockKey) ?? "null");
      if (
        saved?.accountId === accountId &&
        durations.includes(saved.minutes) &&
        Number.isInteger(saved.remaining) &&
        saved.remaining >= 0 &&
        saved.remaining <= Number(saved.minutes) * 60 &&
        (saved.end === null ||
          (Number.isSafeInteger(saved.end) && saved.end > 0))
      ) {
        const remaining = secondsLeft(saved);
        return {
          minutes: saved.minutes,
          remaining,
          end: remaining ? saved.end : null,
        };
      }
    } catch {
      // Invalid or blocked session storage starts a fresh clock.
    }
  }
  return resetClock("25");
}

export function FocusClock({
  active,
  accountId,
  onOpen,
}: {
  active: boolean;
  accountId?: string;
  onOpen: () => void;
}) {
  // The parent remounts this component whenever the confirmed account changes.
  const [clock, setClock] = useState(() => readClock(accountId));
  const { minutes, end } = clock;
  const sessionLength = Number(minutes) * 60;
  const [remaining, setRemaining] = useState(clock.remaining);
  const change = (next: Clock) => {
    setRemaining(next.remaining);
    setClock(next);
  };
  useEffect(() => {
    if (!accountId) return;
    if (clock.minutes === "25" && !clock.end && clock.remaining === 1500) {
      clearFocusClock();
      return;
    }
    try {
      // Persist only transitions. Running time always comes from the deadline.
      sessionStorage.setItem(clockKey, JSON.stringify({ accountId, ...clock }));
    } catch {
      clearFocusClock();
    }
  }, [clock, accountId]);
  useEffect(() => {
    if (clock.end === null) return;
    const tick = () => {
      const seconds = secondsLeft(clock);
      setRemaining(seconds);
      if (!seconds)
        setClock({ minutes: clock.minutes, remaining: 0, end: null });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [clock]);
  const time = [Math.floor(remaining / 60), remaining % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (!active)
    return remaining === sessionLength && !end ? null : (
      <button className="focus-return" type="button" onClick={onOpen}>
        专注 · {remaining ? time : "计时结束"}
      </button>
    );
  return (
    <StudyPanel
      title={
        end
          ? "正在专注"
          : remaining === 0
            ? "本轮结束"
            : remaining === sessionLength
              ? "开始一轮专注"
              : "本轮已暂停"
      }
      className="studio-flow-clock"
      actions={
        <ChoiceBar
          label="专注时长"
          value={minutes}
          disabled={Boolean(end)}
          options={durations.map((value) => ({
            value,
            label: value + " 分钟",
          }))}
          onChange={(value) => {
            change(resetClock(value));
          }}
        />
      }
    >
      <div className="focus-clock">
        <svg
          aria-hidden="true"
          className="focus-dial"
          viewBox="0 0 88 88"
          width="80"
          height="80"
          fill="none"
          stroke="currentColor"
        >
          <circle cx="44" cy="44" r="40" strokeOpacity=".22" strokeWidth="2" />
          <circle
            className="dial-progress"
            cx="44"
            cy="44"
            r="40"
            strokeWidth="2.5"
            pathLength="1"
            strokeDasharray="1"
            strokeDashoffset={1 - remaining / sessionLength}
            transform="rotate(-90 44 44)"
          />
          {Array.from({ length: 60 }, (_, i) => (
            <path
              key={i}
              d={i % 5 === 0 ? "M44 9v7" : "M44 9v3"}
              transform={`rotate(${i * 6} 44 44)`}
              strokeOpacity={i % 5 === 0 ? 1 : 0.45}
            />
          ))}
          <path
            d="M44 44L44 22"
            strokeWidth="2.2"
            transform={`rotate(${((sessionLength - remaining) * 360) / sessionLength} 44 44)`}
          />
          <path
            d="M44 50V14"
            stroke="#9b4426"
            transform={`rotate(${(sessionLength - remaining) * 6} 44 44)`}
          />
          <circle cx="44" cy="44" r="3" fill="currentColor" />
        </svg>
        <div className="focus-reading">
          <span>专注计时</span>
          <time role="timer">{time}</time>
        </div>
        <button
          type="button"
          onClick={() => {
            if (end)
              change({ minutes, end: null, remaining: secondsLeft(clock) });
            else {
              const duration = remaining || sessionLength;
              change({
                minutes,
                remaining: duration,
                end: Date.now() + duration * 1000,
              });
            }
          }}
        >
          {end
            ? "暂停"
            : remaining === sessionLength
              ? "开始计时"
              : remaining
                ? "继续"
                : "再来一轮"}
        </button>
        <button type="button" onClick={() => change(resetClock(minutes))}>
          重置
        </button>
      </div>
      <p role="status">
        {end
          ? "切换到课件或练习后继续计时。"
          : remaining === 0
            ? "可以休息片刻，或选择下一轮时长。"
            : remaining !== sessionLength
              ? "可继续计时。选择新时长会重新计时。"
              : "选择时长后开始。切换页面后可从计时入口返回。"}
      </p>
    </StudyPanel>
  );
}
