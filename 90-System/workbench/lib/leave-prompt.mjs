// Page-memory only. A displayed warning is never a reusable discard consent.
export class LeavePromptCoordinator {
  sources = new Map();
  revisions = new Map();
  shown = new Map();

  set(source, protectedInput, contents = []) {
    const entries = contents.length
      ? contents
      : [{ id: "operation", content: "protected operation" }];
    const keys = [];
    for (const { id, content } of entries) {
      const key = JSON.stringify([source, id]);
      const previous = this.revisions.get(key);
      const revision = previous
        ? previous.revision + Number(previous.content !== content)
        : 1;
      this.revisions.set(key, { id, content, revision });
      keys.push(key);
    }
    this.sources.set(source, { protectedInput, keys });
  }

  /** @param {{sources: string[], ids?: string[]}} scope */
  hasProtected({ sources, ids }) {
    return sources.some((source) => {
      const entry = this.sources.get(source);
      return (
        entry?.protectedInput &&
        (!ids ||
          entry.keys.some((key) => ids.includes(this.revisions.get(key).id)))
      );
    });
  }

  /** @param {{sources?: string[], ids?: string[], destructive?: boolean, message: string, confirm: (message: string) => boolean}} options */
  request({ sources, ids, destructive = false, message, confirm }) {
    const keys = [];
    for (const [source, value] of this.sources) {
      if (!value.protectedInput || (sources && !sources.includes(source)))
        continue;
      for (const key of value.keys) {
        const entry = this.revisions.get(key);
        if (!ids || ids.includes(entry.id)) keys.push(key);
      }
    }
    if (!keys.length) return true;
    const unseen = keys.some(
      (key) => this.shown.get(key) !== this.revisions.get(key).revision,
    );
    if (this.confirming) return !destructive && !unseen;
    if (!unseen && !destructive) return true;
    // Mark every implicated slot before opening the modal, including reentry.
    for (const key of keys)
      this.shown.set(key, this.revisions.get(key).revision);
    this.confirming = true;
    try {
      return !!confirm(message);
    } finally {
      this.confirming = false;
    }
  }
}
