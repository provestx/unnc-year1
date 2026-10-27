"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  CourseIdentity,
  UploadQueueItem,
} from "../../lib/stage2-contracts";
import type { OwnedMaterial } from "../../lib/materials/display";

export type FirstPracticeEvidence = {
  library: {
    ready: boolean;
    error: boolean;
    courses: readonly CourseIdentity[];
    materials: OwnedMaterial[];
  };
  queue: { ready: boolean; error: boolean; items: UploadQueueItem[] };
  preparation: { materialId: string | null; state: string; ready: boolean };
  answer: {
    sessionId: string;
    materialId: string;
    total: number;
    saved: number;
    next: number;
    dirty: boolean;
    saving: boolean;
    failed: boolean;
    blocked: boolean;
    job: string | null;
    gradeable: boolean;
    latestGraded: boolean;
  };
  report: {
    sessionId: string;
    materialId: string;
    ready: boolean;
    phase: string;
    latestGraded: boolean;
  };
};
type Evidence = Partial<FirstPracticeEvidence>;
type Store = Record<string, Evidence>;
const GuideContext = createContext({
  store: {} as Store,
  publish: (() => {}) as (
    account: string,
    kind: keyof FirstPracticeEvidence,
    value: unknown,
  ) => void,
});
export function FirstPracticeProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<Store>({});
  const publish = useCallback(
    (account: string, kind: keyof FirstPracticeEvidence, value: unknown) => {
      if (!account) return;
      setStore((previous) =>
        JSON.stringify(previous[account]?.[kind]) === JSON.stringify(value)
          ? previous
          : { ...previous, [account]: { ...previous[account], [kind]: value } },
      );
    },
    [],
  );
  const value = useMemo(() => ({ store, publish }), [store, publish]);
  return (
    <GuideContext.Provider value={value}>{children}</GuideContext.Provider>
  );
}
// Display evidence only. The business components remain the sole writers and
// publish confirmed results plus unsaved/uncertain state, never tutorial ticks.
export function useFirstPracticeEvidence<K extends keyof FirstPracticeEvidence>(
  account: string,
  kind: K,
  value: FirstPracticeEvidence[K],
) {
  const { publish } = useContext(GuideContext);
  const encoded = JSON.stringify(value);
  useEffect(() => {
    publish(account, kind, JSON.parse(encoded));
  }, [account, kind, encoded, publish]);
}
export function useFirstPracticeState(account: string) {
  return useContext(GuideContext).store[account] ?? {};
}
