import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { sessionIndex } from "../../lib/session-index";
import { uuid } from "../../lib/stage2-contracts";
import { catalogSchema } from "../../lib/materials/course-catalog-read";
import { ownedMaterialSchema } from "../../lib/materials/display";
import type { BatchSummary } from "../../lib/exams/contract";
import type { Client } from "./client";

// Strip unknown fields on both write and read. In particular, never persist
// plans, previews, OCR, answers, live jobs, signed links or pending operations.
const snapshot = z.object({
  courses: catalogSchema.shape.courses.max(1000),
  materials: ownedMaterialSchema
    .pick({
      materialVersionId: true,
      courseId: true,
      committedAt: true,
      filename: true,
      displayName: true,
    })
    .strip()
    .array()
    .max(10000),
  course: uuid,
  history: z
    .array(
      z.object({
        id: uuid,
        mode: z.enum(["mock", "notes"]),
        titles: z.array(z.string().max(500)).max(12),
        state: z.enum([
          "queued",
          "running",
          "confirm",
          "complete",
          "failed",
          "uncertain",
          "cancelled",
        ]),
        created: z.number().int().nonnegative(),
        count: z.number().int().nonnegative(),
        done: z.number().int().nonnegative(),
      }),
    )
    .max(100),
});
type Index = z.infer<typeof snapshot>;
type Catalog = {
  courses: Awaited<ReturnType<Client["courses"]>>;
  materials: Awaited<ReturnType<Client["materials"]>>;
};

export function useExamIndex(owner: string, grant: string, csrf: string) {
  const cache = useMemo(
    () => sessionIndex(owner, grant, csrf),
    [owner, grant, csrf],
  );
  const [cached, show] = useState<Index>();
  useEffect(() => {
    let open = true;
    const discard = () => {
      open = false;
      show(undefined);
    };
    const events = [
      "workbench-device-cache-cleared",
      "workbench-private-write-start",
      "workbench-private-write",
      "workbench-result-removed",
    ];
    for (const event of events) window.addEventListener(event, discard);
    void cache.read().then((value) => {
      if (!open || !value) return;
      const parsed = snapshot.safeParse(value);
      if (parsed.success) show(parsed.data);
    });
    return () => {
      open = false;
      for (const event of events) window.removeEventListener(event, discard);
    };
  }, [cache]);
  const save = useMemo(
    () => (catalog: Catalog, course: string, history: BatchSummary[]) => {
      const parsed = snapshot.safeParse({ ...catalog, course, history });
      if (parsed.success) void cache.save(parsed.data);
    },
    [cache],
  );
  return { cached, save };
}
