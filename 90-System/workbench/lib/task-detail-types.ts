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
  source: {
    url: string | null;
    materials?: Array<{
      materialVersionId: string;
      courseId: string;
      filename: string;
      originalId?: string;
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
