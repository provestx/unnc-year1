// Coordinate only in-flight browser mutations; no requests or data are stored.
export function createPrivateWriteCoordinator() {
  const accounts = new Map<
    string,
    {
      active: Map<symbol, readonly string[]>;
      dirty: Set<string>;
      all: boolean;
    }
  >();
  return {
    hasActive(accountId: string) {
      return Boolean(accounts.get(accountId)?.active.size);
    },
    blocks(accountId: string, key: string) {
      return [...(accounts.get(accountId)?.active.values() ?? [])].some(
        (prefixes) =>
          !prefixes.length || prefixes.some((prefix) => key.startsWith(prefix)),
      );
    },
    begin(accountId: string, prefixes: readonly string[]) {
      let state = accounts.get(accountId);
      if (!state) {
        state = { active: new Map(), dirty: new Set(), all: false };
        accounts.set(accountId, state);
      }
      const token = Symbol();
      state.active.set(token, [...prefixes]);
      if (!prefixes.length) state.all = true;
      else for (const prefix of prefixes) state.dirty.add(prefix);
      let ended = false;
      return () => {
        if (ended) return null;
        ended = true;
        state.active.delete(token);
        if (state.all && state.active.size) return null;
        if (state.all) {
          accounts.delete(accountId);
          return [];
        }
        const settled = [...state.dirty].filter(
          (prefix) =>
            ![...state.active.values()].some(
              (active) =>
                !active.length ||
                active.some(
                  (other) =>
                    prefix.startsWith(other) || other.startsWith(prefix),
                ),
            ),
        );
        for (const prefix of settled) state.dirty.delete(prefix);
        if (!state.active.size && !state.dirty.size) accounts.delete(accountId);
        return settled.length ? settled : null;
      };
    },
  };
}

// Shared only inside this browser document; account/session keys are never persisted.
export const privateWriteCoordinator = createPrivateWriteCoordinator();
