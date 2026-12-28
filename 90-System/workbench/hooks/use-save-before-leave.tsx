"use client";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
type Save = () => Promise<boolean>;
const LeaveSaves = createContext<Set<Save> | null>(null);
export function LeaveSaveProvider({ children }: { children: ReactNode }) {
  const [saves] = useState(()=>new Set<Save>());
  return (
    <LeaveSaves.Provider value={saves}>{children}</LeaveSaves.Provider>
  );
}
export function useRegisterLeaveSave(enabled: boolean, save: Save) {
  const saves = useContext(LeaveSaves);
  useLayoutEffect(() => {
    if (!enabled || !saves) return;
    saves.add(save);
    return () => {
      saves.delete(save);
    };
  }, [enabled, save, saves]);
}
export function useLeaveSaves() {
  return useContext(LeaveSaves);
}
