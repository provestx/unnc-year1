// Two bounded encrypted projections for the last verified browser session.
// This module never supplies credentials, authorizes a read or retries a write.
const store = "snapshots";
const maxBytes = 2 * 1024 * 1024;
const lifetime = 30 * 60_000;
const utf8 = new TextEncoder();
let connection: Promise<IDBDatabase> | undefined;

function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("salistudy-exam-index", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
    });
    void connection.catch(() => {
      connection = undefined;
    });
  }
  return connection;
}

type Slot = "latest" | "today";
type Marker = { tag: string; latest: string; today: string };
type Session = {
  owner: string;
  grant: string;
  token: string;
  key: CryptoKey;
  marker: Marker;
};
let active: Promise<Session | undefined> | undefined;
let epoch = 0;
let activation = 0;

// Read the marker and apply the change in one transaction. A different tab
// can retire a session while an encryption or network request is pending.
async function transaction<T>(
  work: (table: IDBObjectStore, marker?: Marker) => T,
) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    const table = tx.objectStore(store);
    const get = table.get("scope");
    let result: T;
    get.onsuccess = () => {
      try {
        result = work(table, get.result);
      } catch {
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
  });
}

export function activateSessionIndex(
  owner: string,
  grant: string,
  token: string,
) {
  const ticket = ++activation;
  epoch++;
  active = (async () => {
    if (!token || !owner || !grant) return;
    const context = JSON.stringify([
      "salistudy-exam-index-v1",
      owner,
      grant,
      token,
    ]);
    const digest = (prefix: string) =>
      crypto.subtle.digest("SHA-256", utf8.encode(prefix + context));
    const [tagBytes, keyBytes] = await Promise.all([
      digest("scope:"),
      digest("key:"),
    ]);
    const tag = Array.from(new Uint8Array(tagBytes)).join(".");
    const key = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
    const marker = await transaction((table, prior) => {
      if (ticket !== activation) return;
      if (
        prior?.tag === tag &&
        typeof prior.latest === "string" &&
        typeof prior.today === "string"
      )
        return prior;
      const next = {
        tag,
        latest: crypto.randomUUID(),
        today: crypto.randomUUID(),
      };
      table.clear();
      table.put(next, "scope");
      return next;
    });
    if (marker) return { owner, grant, token, key, marker };
  })().catch(() => undefined);
}

function current(session: Session, slot: Slot, marker?: Marker) {
  return (
    marker?.tag === session.marker.tag && marker[slot] === session.marker[slot]
  );
}

export function clearSessionIndex() {
  epoch++;
  activation++;
  active = undefined;
  return transaction((table) => {
    table.clear();
  }).catch(() => {});
}

function invalidate(event: Event) {
  const { prefixes, accountId } = (event as CustomEvent).detail ?? {};
  const affects = (keys: string[]) =>
    !prefixes?.length ||
    prefixes.some((p: string) =>
      keys.some((key) => key.startsWith(p) || p.startsWith(key)),
    );
  const exams = affects([
    "courses:catalog:exams",
    "materials:library:exams",
    "exams:",
  ]);
  const progress = affects(["tasks:", "learning:", "courses:", "materials:"]);
  if (!exams && !progress) return;
  const before = active;
  if (!before) return;
  epoch++;
  active = before
    .then(async (session) => {
      if (!session || (accountId && session.owner !== accountId))
        return session;
      const marker = await transaction((table, prior) => {
        // A sibling tab may already have advanced the generation. It must
        // still be possible to invalidate that session's newest snapshot.
        if (prior?.tag !== session.marker.tag) return;
        const next = { ...prior };
        if (exams) {
          next.latest = crypto.randomUUID();
          table.delete("latest");
        }
        if (progress) {
          next.today = crypto.randomUUID();
          table.delete("today");
        }
        table.put(next, "scope");
        return next;
      });
      return marker
        ? {
            ...session,
            marker: {
              tag: marker.tag,
              latest: exams ? marker.latest : session.marker.latest,
              today: progress ? marker.today : session.marker.today,
            },
          }
        : undefined;
    })
    .catch(() => undefined);
}

if (typeof window !== "undefined") {
  for (const name of [
    "workbench-private-write-start",
    "workbench-private-write",
    "workbench-result-removed",
    "workbench-device-cache-cleared",
  ])
    window.addEventListener(name, invalidate);
}

export function sessionIndex(
  owner: string,
  grant: string,
  token: string,
  slot: Slot = "latest",
) {
  const matches = (s?: Session): s is Session =>
    !!s && s.owner === owner && s.grant === grant && s.token === token;
  let sequence = 0;
  return {
    async read() {
      const version = epoch;
      try {
        const session = await active;
        if (!matches(session) || epoch !== version) return;
        const request = await transaction((table, marker) =>
          current(session, slot, marker) ? table.get(slot) : undefined,
        );
        const record = request?.result;
        if (
          !(record?.data instanceof ArrayBuffer) ||
          record.data.byteLength > maxBytes + 16 ||
          !(record.iv instanceof Uint8Array) ||
          record.iv.length !== 12
        )
          return;
        const decrypted = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: record.iv,
            additionalData: utf8.encode(slot + ":" + session.marker[slot]),
          },
          session.key,
          record.data,
        );
        const { savedAt, value } = JSON.parse(
          new TextDecoder().decode(decrypted),
        );
        const age = Date.now() - savedAt;
        if (
          epoch === version &&
          Number.isSafeInteger(savedAt) &&
          age >= 0 &&
          age < lifetime &&
          (await transaction((_table, marker) =>
            current(session, slot, marker),
          )) &&
          epoch === version
        )
          return value as unknown;
      } catch {
        /* No storage or invalid snapshot: the normal GETs are already running. */
      }
    },
    async save(value: unknown) {
      const version = epoch,
        order = ++sequence;
      try {
        const session = await active;
        if (!matches(session) || epoch !== version) return;
        const bytes = utf8.encode(
          JSON.stringify({ savedAt: Date.now(), value }),
        );
        if (bytes.length > maxBytes) return;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv,
            additionalData: utf8.encode(slot + ":" + session.marker[slot]),
          },
          session.key,
          bytes,
        );
        await transaction((table, marker) => {
          if (
            order === sequence &&
            version === epoch &&
            current(session, slot, marker)
          )
            table.put({ iv, data }, slot);
        });
      } catch {
        /* Quota and private browsing failures must not prevent study. */
      }
    },
  };
}
