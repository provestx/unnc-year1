import type { Task } from "./workbench-types";
export type TaskRichText = {
  text: string;
  href?: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  underline?: boolean;
  strike?: boolean;
};
export type TaskContentBlock = {
  type: string;
  richText: TaskRichText[];
  children: TaskContentBlock[];
  checked?: boolean;
  language?: string;
};
export type TaskDetailResponse = {
  ownerId: string;
  task: Task;
  // Only emitted when the unmodified imported task and its original evidence agree.
  undatedDeadlineBasis?: "none" | "needs_confirmation";
  source: {
    url: string | null;
    materials?: Array<{
      materialVersionId: string;
      courseId: string | null;
      filename: string;
      originalId?: string;
      origin?: "selected";
      pages: number[];
      unavailable: boolean;
    }>;
    state?: "ready" | "unavailable";
    snapshotReadAt: string | null;
    bodyReadAt: string | null;
    editedAt: string | null;
  };
  body: {
    state: "complete" | "partial" | "unavailable";
    blocks: TaskContentBlock[];
    markdown?: string;
    warnings: string[];
  };
  readOnly: true;
};
export type TaskDetail = TaskDetailResponse;
