export type TaskDuePresentation = {
  date: string;
  month: string;
  time: string;
  input: string;
  allDay: boolean;
  display: string;
  sortKey: string;
};
export function taskDuePresentation(
  value: string | null | undefined,
): TaskDuePresentation | null;
export function taskDateKind(
  value: string | null | undefined,
): "none" | "date" | "time";
export function taskDateInput(value: string | null | undefined): string;
export function taskDateFromEditor(
  value: string,
  kind: string,
  original?: string | null,
): string | null;
