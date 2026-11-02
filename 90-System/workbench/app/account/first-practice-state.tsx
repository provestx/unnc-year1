"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
  practiceRead: {
    sessionId: string;
    revision?: string;
    state: "loading" | "ready" | "failed" | "unavailable";
  };
  materialRead: {
    materialId: string | null;
    state: "loading" | "ready" | "failed" | "unavailable";
  };
  uploadTransfer: {
    localId: string;
    courseId: string;
    state: "uploading" | "failed" | "accepted";
    intakeId?: string;
  };
  upload: { intakeId: string; courseId: string };
  library: {
    ready: boolean;
    error: boolean;
    courses: readonly CourseIdentity[];
    materials: OwnedMaterial[];
  };
  queue: { ready: boolean; error: boolean; items: UploadQueueItem[] };
  preparation: { materialId: string | null; state: string; ready: boolean };
  generation: {
    materialId: string;
    state: "loading" | "failed" | "empty" | "generating" | "pending" | "ready";
  };
  answer: {
    sessionId: string;
    ended?: boolean;
    resultsAvailable?: boolean;
    written?: number;
    dontKnow?: number;
    revision: string;
    materialId: string;
    total: number;
    saved: number;
    next: number;
    dirty: boolean;
    saving: boolean;
    failed: boolean;
    blocked: boolean;
    pending: boolean;
    gradeRequestPending: boolean;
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
    hasSubmission?: boolean;
    nonTextOnly?: boolean;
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
  useLayoutEffect(() => {
    if (kind === "materialRead" || kind === "practiceRead")
      publish(account, kind, JSON.parse(encoded));
  }, [account, kind, encoded, publish]);
  useEffect(() => {
    if (kind !== "materialRead" && kind !== "practiceRead")
      publish(account, kind, JSON.parse(encoded));
  }, [account, kind, encoded, publish]);
}
export function useFirstPracticeState(account: string) {
  return useContext(GuideContext).store[account] ?? {};
}

// Called only after a validated upload response; receiving is not archiving.
export function useFirstPracticePublisher() {
  return useContext(GuideContext).publish;
}
