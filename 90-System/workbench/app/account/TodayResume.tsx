"use client";
import { createContext, useState, type ReactNode } from "react";

// The desk and its calendar share one selected bookmark and one history read.
type Resume =
  | {
      title: string;
      progress: string;
      action: string;
      open: () => void;
    }
  | "loading"
  | null;

export const TodayResume = createContext<Resume>(null);
export const PublishResume = createContext<((value: Resume) => void) | null>(
  null,
);

export function TodayResumeProvider({ children }: { children: ReactNode }) {
  const [resume, setResume] = useState<Resume>(null);
  return (
    <PublishResume.Provider value={setResume}>
      <TodayResume.Provider value={resume}>{children}</TodayResume.Provider>
    </PublishResume.Provider>
  );
}
