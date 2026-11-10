"use client";

import { useEffect } from "react";

function isFileDrag(event: DragEvent) {
  return [...(event.dataTransfer?.types ?? [])].includes("Files");
}

function isFileDropZone(event: DragEvent) {
  const node = event.target;
  if (!(node instanceof Element)) return false;
  return Boolean(
    node.closest("input[type='file']") ||
      node.closest("[data-file-drop-zone]"),
  );
}

export function FileDropGuard() {
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (!isFileDrag(event) || isFileDropZone(event)) return;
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
