// An invalidated editor cannot apply a delayed save/grade reply. Restoring a
// record starts a new generation; replies from its previous editor stay stale.
export class PracticeLifecycle {
  constructor() {
    this.versions = new Map();
    this.blocked = new Set();
  }
  capture(id) {
    return { id, version: this.versions.get(id) || 0 };
  }
  current(ticket) {
    return (
      !!ticket.id &&
      !this.blocked.has(ticket.id) &&
      (this.versions.get(ticket.id) || 0) === ticket.version
    );
  }
  invalidate(id) {
    if (!id) return;
    this.versions.set(id, (this.versions.get(id) || 0) + 1);
    this.blocked.add(id);
  }
  allow(id) {
    this.blocked.delete(id);
  }
}
