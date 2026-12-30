"use client";
import { useEffect, useEffectEvent, useRef } from "react";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";
import { refreshResultQuery } from "../../lib/device-result-cache";
import { createIntakeClient, IntakeClientError } from "../../lib/intake/client";
import type { OwnedMaterial } from "../../lib/materials/display";
import type { UploadQueueItem } from "../../lib/stage2-contracts";
import {
  useFirstPracticePublisher,
  useFirstPracticeState,
} from "../account/first-practice-state";

// The upload POST can settle before the server archives the file. Read one
// shared queue window for the current directory, never restart the transfer.
const delays = [1000, 3000, 6000, 12000, 24000, 30000];
const running = (item: UploadQueueItem) =>
  item.state === "queued" || item.state === "processing";
export function CourseUploadSync({
  accountId,
  active,
  courseId,
  library,
}: {
  accountId: string;
  active: boolean;
  courseId?: string;
  library: readonly OwnedMaterial[];
}) {
  const { entries } = useBackgroundIntakeUploads();
  const publish = useFirstPracticePublisher();
  const { upload, queue } = useFirstPracticeState(accountId);
  const settled = useRef(new Set<string>());
  // Seeing a transfer in the queue acknowledges receipt, even if the learner
  // returned to the directory before that transfer finished processing.
  const processing = new Set(
    queue?.items.filter(running).map((item) => item.intakeId),
  );
  const targets = JSON.stringify(
    entries
      .filter(
        (entry) =>
          entry.phase === "accepted" &&
          entry.intakeId &&
          !entry.continuationPending &&
          (!entry.acknowledged || processing.has(entry.intakeId)) &&
          (!courseId || entry.courseId === courseId),
      )
      .slice(-50)
      .map((entry) => [entry.intakeId, entry.courseId]),
  );
  const currentLibrary = useEffectEvent(() => library);
  const reportSaved = useEffectEvent(
    (confirmed: UploadQueueItem[], items: UploadQueueItem[]) => {
      if (upload && confirmed.some((item) => item.intakeId === upload.intakeId))
        publish(accountId, "queue", { ready: true, error: false, items });
    },
  );
  useEffect(() => {
    if (!active) return;
    const pending = new Map<string, string>(JSON.parse(targets));
    for (const id of pending.keys())
      if (settled.current.has(id)) pending.delete(id);
    if (!pending.size) return;
    const controller = new AbortController();
    const { signal } = controller;
    const client = createIntakeClient({
      accountId,
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([signal, init.signal])
            : signal,
        }),
    });
    let attempt = 0,
      timer = 0,
      reading = false;
    function schedule() {
      if (
        signal.aborted ||
        reading ||
        timer ||
        !pending.size ||
        document.hidden ||
        !navigator.onLine ||
        attempt >= delays.length
      )
        return;
      timer = window.setTimeout(check, delays[attempt]);
    }
    async function check() {
      timer = 0;
      if (signal.aborted || document.hidden || !navigator.onLine) return;
      reading = true;
      attempt++;
      try {
        const { items } = await client.queue(undefined, 50);
        if (signal.aborted || document.hidden) return;
        const rows = items.filter(
          (item) => pending.get(item.intakeId) === item.courseId,
        );
        const saved = rows.filter(
          (item) => item.state === "archived" && item.materialVersionId,
        );
        let materials = currentLibrary();
        const listed = (item: UploadQueueItem) =>
          materials.some(
            (m) =>
              m.materialVersionId === item.materialVersionId &&
              m.courseId === item.courseId,
          );
        if (saved.some((item) => !listed(item))) {
          const fresh = await refreshResultQuery<OwnedMaterial[]>(
            accountId,
            "materials:library",
          );
          if (signal.aborted || !fresh) return;
          materials = fresh;
        }
        const confirmed = saved.filter(listed);
        if (confirmed.length) reportSaved(confirmed, items);
        for (const item of rows) {
          if (running(item) || (item.state === "archived" && !listed(item)))
            continue;
          pending.delete(item.intakeId);
          settled.current.add(item.intakeId);
        }
      } catch (error) {
        if (error instanceof IntakeClientError && !error.retryable)
          pending.clear();
        // A transient read cannot confirm an archive. The queue remains
        // available for longer jobs, review, and explicit recovery.
      } finally {
        reading = false;
        schedule();
      }
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
    };
  }, [accountId, active, targets]);
  return null;
}
