// Only read loaders belong here. Never pass a mutation or pending-operation retry.
export class SupersededReadError extends Error {
  constructor() {
    super("Read superseded; verification paused");
    this.name = "SupersededReadError";
  }
}
export async function reconcileRead<T>(
  begin: () => (value: T) => boolean,
  load: () => Promise<T>,
  current: () => boolean,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!current()) throw new SupersededReadError();
    const confirm = begin();
    const value = await load();
    if (!current()) throw new SupersededReadError();
    if (confirm(value)) return value;
  }
  throw new SupersededReadError();
}
