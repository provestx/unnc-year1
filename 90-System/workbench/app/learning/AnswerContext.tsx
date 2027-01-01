"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StudyText } from "../../components/StudyText";
import "./answer-context.css";

// Leave the native editor mounted throughout IME input, autosaves and rotation.
export function AnswerContext({
  prompt,
  children,
}: {
  prompt: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [editing, setEditing] = useState(false);
  const [repeat, setRepeat] = useState(false);

  useLayoutEffect(() => {
    const box = root.current;
    const field = box?.querySelector("textarea");
    if (!editing || !box || !field) return;
    const original = box
      .closest(".recall-question, .followup-current, .learning-current")
      ?.querySelector(
        ".recall-question-text, .followup-prompt, .learning-question",
      );
    const viewport = window.visualViewport;
    let frame = 0;
    let settled = 0;
    function fit() {
      if (!box || !field || document.activeElement !== field) return;
      const offset = viewport?.offsetTop ?? 0;
      let top = offset + 10;
      let bottom = offset + (viewport?.height ?? innerHeight) - 10;
      for (const bar of document.querySelectorAll(
        ".workbench-mobile-bar, .studio-topbar, .recall-view-switch, .recall-floating-actions",
      )) {
        const style = getComputedStyle(bar);
        if (!["fixed", "sticky"].includes(style.position)) continue;
        const rect = bar.getBoundingClientRect();
        if (!rect.height) continue;
        if (style.top !== "auto" && rect.top <= top && rect.bottom < bottom)
          top = Math.max(top, rect.bottom + 10);
        else if (rect.bottom >= bottom && rect.top > top)
          bottom = Math.min(bottom, rect.top - 10);
      }
      const room = bottom - top;
      const start = original?.getBoundingClientRect().top;
      // Source links, earlier feedback or a long stem may consume the entire
      // viewport. In that case keep a scrollable reading area beside the editor.
      const needCopy =
        start === undefined ||
        box.getBoundingClientRect().top - start >
          room - Math.min(128, room * 0.52);
      if (needCopy !== repeat) {
        setRepeat(needCopy);
        return;
      }
      box.style.setProperty("--stem-limit", Math.max(30, room * 0.4) + "px");
      const anchor = repeat ? box : original;
      if (!anchor) return;
      const y = anchor.getBoundingClientRect().top;
      const available = Math.max(
        48,
        Math.floor(room - (field.getBoundingClientRect().top - y)),
      );
      box.style.setProperty("--answer-limit", available + "px");
      if (y < top - 1 || field.getBoundingClientRect().bottom > bottom + 1)
        window.scrollBy({ top: y - top, behavior: "instant" });
    }
    function resize() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
      // Safari can finish panning after the keyboard resize event.
      clearTimeout(settled);
      settled = window.setTimeout(fit, 320);
    }
    // Native caret scrolling can move the page after a paste or a line
    // wrap without resizing the viewport. Check after the browser has panned.
    let caretTimer = 0;
    function checkCaret() {
      if (caretTimer) return;
      caretTimer = window.setTimeout(() => {
        caretTimer = 0;
        if (!pressed) fit();
      }, 100);
    }
    // Blur fires between pointerdown and click. Keep the target in place
    // until the gesture completes, even when a long prompt is being shown.
    let pressed = false;
    let releaseTimer = 0;
    function release() {
      clearTimeout(releaseTimer);
      if (pressed) return;
      releaseTimer = window.setTimeout(() => {
        if (document.activeElement !== field) {
          setEditing(false);
          setRepeat(false);
        }
      }, 0);
    }
    function down() {
      pressed = true;
    }
    function up() {
      pressed = false;
      release();
    }
    field.addEventListener("input", checkCaret);
    field.addEventListener("blur", release);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    resize();
    viewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => {
      clearTimeout(releaseTimer);
      clearTimeout(caretTimer);
      field.removeEventListener("input", checkCaret);
      field.removeEventListener("blur", release);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
      cancelAnimationFrame(frame);
      clearTimeout(settled);
      viewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
      box.style.removeProperty("--answer-limit");
      box.style.removeProperty("--stem-limit");
    };
  }, [editing, repeat, prompt]);

  return (
    <span
      className="answer-context"
      data-editing={editing || undefined}
      ref={root}
      onFocus={(event) =>
        setEditing(
          event.target instanceof HTMLTextAreaElement &&
            !event.target.readOnly &&
            !!prompt,
        )
      }
    >
      {editing && repeat && (
        <span className="answer-context-stem" aria-hidden="true">
          <StudyText focusableMath={false}>{prompt}</StudyText>
        </span>
      )}
      {children}
    </span>
  );
}
