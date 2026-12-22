"use client";
import { useEffect, useState } from "react";

const sessionLength = 25 * 60;
export function FocusClock({
  active,
  onOpen,
}: {
  active: boolean;
  onOpen: () => void;
}) {
  const [remaining, setRemaining] = useState(sessionLength);
  const [end, setEnd] = useState<number | null>(null);
  useEffect(() => {
    if (end === null) return;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) setEnd(null);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [end]);
  const time = [Math.floor(remaining / 60), remaining % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (!active)
    return remaining === sessionLength && !end ? null : (
      <button className="focus-return" type="button" onClick={onOpen}>
        自习 · {remaining ? time : "计时结束"}
      </button>
    );
  return (
    <div className="focus-clock">
      <span>专注计时</span>
      <time role="timer">{time}</time>
      <button
        type="button"
        onClick={() => {
          if (end) setEnd(null);
          else {
            const duration = remaining || sessionLength;
            setRemaining(duration);
            setEnd(Date.now() + duration * 1000);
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
      <button
        type="button"
        onClick={() => {
          setEnd(null);
          setRemaining(sessionLength);
        }}
      >
        重置
      </button>
    </div>
  );
}
