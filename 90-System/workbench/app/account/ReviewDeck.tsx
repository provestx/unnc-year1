import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function ReviewDeck<T>({
  items,
  idFor,
  label,
  preferred,
  children,
}: {
  items: T[];
  idFor: (item: T) => string;
  label: string;
  preferred?: string;
  children: (item: T) => ReactNode;
}) {
  // Keep the current item when a background refresh inserts an earlier task.
  // If it was completed, its successor takes the same place.
  const [cursor, setCursor] = useState<{
    id: string;
    position: number;
    direction: number;
  }>();
  const start = useRef<{ x: number; y: number; id: string } | null>(null);
  const suppress = useRef(false);
  if (!items.length) return null;
  const found = items.findIndex(
    (item) => idFor(item) === (cursor?.id ?? preferred),
  );
  const index =
    found < 0 ? Math.min(cursor?.position ?? 0, items.length - 1) : found;
  const current = items[index],
    id = idFor(current);
  function turn(delta: number, motion = true) {
    const position = index + delta;
    if (items[position])
      setCursor({
        position,
        id: idFor(items[position]),
        direction: motion ? Math.sign(delta) : 0,
      });
  }
  return (
    <div
      className="review-deck"
      role="group"
      aria-label={label}
      aria-roledescription="轮播"
      onKeyDown={(e) => {
        if (
          e.nativeEvent.isComposing ||
          e.altKey ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          (e.target as HTMLElement).closest(
            "input,select,textarea,[contenteditable]",
          )
        )
          return;
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          if ((e.target as HTMLElement).closest(".review-sheet"))
            e.currentTarget.focus({ preventScroll: true });
          turn(
            e.key === "Home"
              ? -index
              : e.key === "End"
                ? items.length - 1 - index
                : e.key === "ArrowLeft"
                  ? -1
                  : 1,
            false,
          );
        }
      }}
      tabIndex={items.length > 1 ? 0 : -1}
      onPointerDown={(e) => {
        suppress.current = false;
        start.current =
          items.length > 1 &&
          e.isPrimary &&
          e.button === 0 &&
          !(e.target as HTMLElement).closest(
            "input,select,textarea,label,[contenteditable],.deck-controls",
          )
            ? { x: e.clientX, y: e.clientY, id }
            : null;
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
      onPointerUp={(e) => {
        const origin = start.current;
        start.current = null;
        if (!origin || origin.id !== id) return;
        const selection = window.getSelection();
        if (
          selection &&
          !selection.isCollapsed &&
          e.currentTarget.contains(selection.anchorNode)
        )
          return;
        const dx = e.clientX - origin.x,
          dy = e.clientY - origin.y;
        if (Math.abs(dx) > 36 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
          suppress.current = true;
          turn(dx < 0 ? 1 : -1);
        }
      }}
      onClickCapture={(e) => {
        if (suppress.current && e.detail) {
          e.preventDefault();
          e.stopPropagation();
          suppress.current = false;
        }
      }}
    >
      <div className="deck-controls">
        <span>{label}</span>
        {items.length > 1 && (
          <button
            aria-label="上一张"
            type="button"
            aria-disabled={!index}
            onClick={(event) => turn(-1, event.detail !== 0)}
          >
            <ChevronLeft size={18} />
          </button>
        )}
        {items.length > 1 && (
          <select
            aria-label="跳转到复习卡片"
            value={index}
            onChange={(event) =>
              turn(Number(event.target.value) - index, false)
            }
          >
            {items.map((item, i) => (
              <option key={idFor(item)} value={i}>
                {i + 1} / {items.length}
              </option>
            ))}
          </select>
        )}
        <output
          className={items.length > 1 ? "sr-only" : undefined}
          aria-live="polite"
          aria-atomic="true"
        >
          {index + 1} / {items.length}
        </output>
        {items.length > 1 && (
          <button
            aria-label="下一张"
            type="button"
            aria-disabled={index === items.length - 1}
            onClick={(event) => turn(1, event.detail !== 0)}
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>
      <div key={id} className="review-sheet" data-direction={cursor?.direction}>
        {children(current)}
      </div>
    </div>
  );
}
