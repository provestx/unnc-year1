"use client";

import { useEffect } from "react";

function isFileDrag(event: DragEvent) {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

export function FileDropGuard() {
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
  return null;
}
