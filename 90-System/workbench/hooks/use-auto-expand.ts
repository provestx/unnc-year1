"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Manages controlled open state for a disclosure group (e.g. <details>),
 * automatically expanding it whenever active item count transitions from 0 to >0.
 */
export function useAutoExpandOnActive(activeCount: number, initialOpen = true) {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const prevActiveCount = useRef(activeCount);

  useEffect(() => {
    if (prevActiveCount.current === 0 && activeCount > 0) {
      setIsOpen(true);
    }
    prevActiveCount.current = activeCount;
  }, [activeCount]);

  return [isOpen, setIsOpen] as const;
}
