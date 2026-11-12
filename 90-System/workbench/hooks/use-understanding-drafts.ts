"use client";

import { useRetainedOperation } from "./use-retained-state";

const MAX_DRAFT_ENTRIES = 80;

type Entry = { text: string; saved: string; revision: number };
export class UnderstandingDrafts {
  readonly entries = new Map<string, Entry>();
  readonly selections = new Map<string, number>();
  readonly listeners = new Set<() => void>();
  private revision = 0;
  private disposed = false;
  notify() {
    if (!this.disposed) this.listeners.forEach((listener) => listener());
  }
  private pruneIfOversized() {
    if (this.entries.size <= MAX_DRAFT_ENTRIES) return;
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= MAX_DRAFT_ENTRIES) break;
      if (!entry.text || entry.text === entry.saved) {
        this.entries.delete(key);
      }
    }
  }
  set(key: string, text: string, saved: string) {
    if (this.disposed) return;
    this.entries.set(key, { text, saved, revision: ++this.revision });
    this.pruneIfOversized();
    this.notify();
  }
  confirm(key: string, text: string) {
    if (this.disposed) return;
    const current = this.entries.get(key);
    if (current?.text === text) {
      this.entries.set(key, { text, saved: text, revision: ++this.revision });
      this.notify();
    }
  }
  clearIfRevision(key: string, revision: number): boolean {
    if (this.disposed || this.entries.get(key)?.revision !== revision)
      return false;
    this.set(key, "", "");
    return true;
  }
  dirtyEntries() {
    return [...this.entries.entries()]
      .filter(([, { text, saved }]) => Boolean(text && text !== saved))
      .map(([id, entry]) => ({ id, content: String(entry.revision) }));
  }
  dirty() {
    return this.dirtyEntries().length > 0;
  }
  dispose() {
    this.disposed = true;
    this.entries.clear();
    this.selections.clear();
    this.listeners.clear();
  }
}
const dispose = (value: UnderstandingDrafts) => value.dispose();
export function useUnderstandingDrafts(accountId: string) {
  return useRetainedOperation(
    "understanding:check-drafts:" + accountId,
    () => new UnderstandingDrafts(),
    dispose,
  );
}
