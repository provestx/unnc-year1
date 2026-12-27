"use client";

import {
  readForegroundDraft,
  writeForegroundDraft,
  clearForegroundDraft,
} from "../lib/foreground-resume";
import { useRetainedOperation } from "./use-retained-state";

const MAX_DRAFT_ENTRIES = 80;

type Entry = { text: string; saved: string; revision: number };
export class UnderstandingDrafts {
  readonly entries = new Map<string, Entry>();
  readonly selections = new Map<string, number>();
  readonly listeners = new Set<() => void>();
  private revision = 0;
  constructor(private readonly accountId: string) {}
  // Only restore text into a verified session with the same question/prompt.
  // Never persist mutation IDs, receipts or credentials. The common sign-out
  // cleanup removes the account's per-tab foreground keys.
  private field(key: string) {
    const [kind, material, session, question] = JSON.parse(key);
    return (kind === "followup" || kind === "check") && session && question
      ? JSON.stringify([kind, material, session, question])
      : null;
  }
  readonly memoryOnly = new Set<string>();
  restore(key: string, limit: number) {
    if (this.disposed || this.entries.has(key)) return;
    const field = this.field(key);
    if (!field) return;
    try {
      const entry = readForegroundDraft<{ key: string; text: string }>(
        this.accountId,
        "understanding",
        field,
      );
      if (
        entry?.key === key &&
        typeof entry.text === "string" &&
        entry.text.length <= limit &&
        entry.text
      ) {
        this.entries.set(key, {
          text: entry.text,
          saved: "",
          revision: ++this.revision,
        });
        this.notify();
      }
    } catch {
      this.memoryOnly.add(key);
    }
  }
  private persist(key: string, text: string) {
    const field = this.field(key);
    if (!field) return;
    this.memoryOnly.delete(key);
    if (!text) {
      clearForegroundDraft(this.accountId, "understanding", field);
      return;
    }
    writeForegroundDraft(this.accountId, "understanding", field, { key, text });
    try {
      if (
        readForegroundDraft<{ text: string }>(
          this.accountId,
          "understanding",
          field,
        )?.text === text
      )
        return;
    } catch {
      /* editing still works in memory */
    }
    this.memoryOnly.add(key);
  }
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
    this.persist(key, text === saved ? "" : text);
    this.pruneIfOversized();
    this.notify();
  }
  confirm(key: string, text: string) {
    if (this.disposed) return;
    const current = this.entries.get(key);
    if (current?.text === text) {
      this.persist(key, "");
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
    this.memoryOnly.clear();
    this.selections.clear();
    this.listeners.clear();
  }
}
const dispose = (value: UnderstandingDrafts) => value.dispose();
export function useUnderstandingDrafts(accountId: string) {
  return useRetainedOperation(
    "understanding:check-drafts:" + accountId,
    () => new UnderstandingDrafts(accountId),
    dispose,
  );
}
