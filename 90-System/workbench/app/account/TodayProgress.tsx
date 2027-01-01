"use client";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { sessionIndex } from "../../lib/session-index";
import { privateWriteCoordinator } from "../../lib/private-write-coordinator";

const count = z.number().int().nonnegative().safe();
const summary = z
  .object({
    day: z.string(),
    planned: count,
    done: count,
    answered: count,
    partial: z.boolean(),
  })
  .strict()
  .refine((x) => x.done <= x.planned);
type Summary = z.infer<typeof summary>;
const today = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

// Store only aggregates. Neither task/source visibility nor the action to
// launch a review is ever inferred from the previous calendar response.
export function useTodayProgress(owner: string, grant: string, csrf: string) {
  const index = useMemo(
    () =>
      owner && grant && csrf ? sessionIndex(owner, grant, csrf, "today") : null,
    [owner, grant, csrf],
  );
  const [value, setValue] = useState<{
    index: typeof index;
    summary: Summary;
  }>();
  useEffect(() => {
    if (!index) return;
    let valid = true;
    const clear = (event: Event) => {
      const { accountId, prefixes } = (event as CustomEvent).detail ?? {};
      if (accountId && accountId !== owner) return;
      if (
        prefixes?.length &&
        prefixes.every((key: string) => key.startsWith("exams:"))
      )
        return;
      valid = false;
      setValue(undefined);
    };
    const events = [
      "workbench-private-write-start",
      "workbench-private-write",
      "workbench-device-cache-cleared",
      "workbench-result-removed",
    ];
    for (const event of events) window.addEventListener(event, clear);
    void index.read().then((raw) => {
      if (!valid) return;
      const result = summary.safeParse(raw);
      if (result.success && result.data.day === today())
        setValue({ index, summary: result.data });
    });
    return () => {
      valid = false;
      for (const event of events) window.removeEventListener(event, clear);
    };
  }, [index, owner]);
  const save = useMemo(
    () =>
      index
        ? (next: Summary) => {
            if (
              next.day !== today() ||
              privateWriteCoordinator.hasActive(JSON.stringify([owner, csrf]))
            )
              return;
            void index.save(next);
          }
        : undefined,
    [index, owner, csrf],
  );
  return {
    saved:
      value?.index === index && value?.summary.day === today()
        ? value.summary
        : undefined,
    save,
  };
}
export type TodayProgressState = ReturnType<typeof useTodayProgress>;
export function ProgressPreview({ saved }: { saved: Summary }) {
  return (
    <div className="day-agenda progress-preview" role="status">
      <div className="day-byline">
        <strong>今日进度</strong>
        <span>上次同步 · 正在更新</span>
      </div>
      <div className="day-lead">
        <strong>
          {saved.planned
            ? "已完成 " + saved.done + " / " + saved.planned + " 项"
            : "今日暂无到期待办"}
        </strong>
      </div>
      <div className="revision-ledger">
        {saved.partial ? "今日已记录" : "今日已练"} {saved.answered} 题
      </div>
    </div>
  );
}
