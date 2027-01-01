"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Manages controlled open state for a disclosure group (e.g. <details>),
 * automatically expanding it whenever active item count transitions from 0 to >0.
 */
export function useAutoExpandOnActive(
  activeCount: number,
  initialOpen = true,
  remembered?: boolean,
  loaded = true,
) {
  const [isOpen, setIsOpen] = useState(remembered ?? initialOpen);
  const prevActiveCount = useRef(loaded ? activeCount : null);

  useEffect(() => {
    if (!loaded) return;
    if (prevActiveCount.current === 0 && activeCount > 0) {
      setIsOpen(true);
    }
    prevActiveCount.current = activeCount;
  }, [activeCount, loaded]);

  return [isOpen, setIsOpen] as const;
}
