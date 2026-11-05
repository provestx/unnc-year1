// Runtime-only DevTools handshake: never enable Network, Fetch, Storage or
// Runtime event domains and never ask Chrome for cookies or a CSRF token.
// This is read-only preparation, not an acceptance or release authorization.
import { productionOrigin } from "./release-backup.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export async function readLocalOwnerIdentity({
  endpoint,
  request = fetch,
  Socket = WebSocket,
} = {}) {
  let address;
  try {
    address = new URL(endpoint);
  } catch {
    throw Error("Existing local browser endpoint required");
  }
  if (
    address.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname) ||
    !address.port ||
    address.username ||
    address.password ||
    address.pathname !== "/" ||
    address.search ||
    address.hash
  )
    throw Error("Existing local browser endpoint required");
  const response = await request(new URL("/json/list", address), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Existing browser page inventory unavailable");
  const list = await response.json();
  if (!Array.isArray(list))
    throw Error("Existing browser page inventory unavailable");
  const pages = list.filter((item) => {
    try {
      return (
        item?.type === "page" && new URL(item.url).origin === productionOrigin
      );
    } catch {
      return false;
    }
  });
  if (pages.length !== 1)
    throw Error("Exactly one existing workbench page required");
  let socketUrl;
  try {
    socketUrl = new URL(pages[0].webSocketDebuggerUrl);
  } catch {
    throw Error("Local browser page endpoint unavailable");
  }
  if (
    socketUrl.protocol !== "ws:" ||
    socketUrl.hostname !== address.hostname ||
    socketUrl.port !== address.port ||
    socketUrl.username ||
    socketUrl.password ||
    socketUrl.search ||
    socketUrl.hash ||
    !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(socketUrl.pathname)
  )
    throw Error("Local browser page endpoint unavailable");
  const socket = new Socket(socketUrl.href);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Browser connection timed out")),
        5000,
      );
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(Error("Browser connection unavailable"));
      };
    });
    // Only the three non-secret account fields are returned by the expression.
    const expression = `(async()=>{try{const r=await fetch('/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error'});if(!r.ok)return null;const v=await r.json();return {id:v.account?.id,username:v.account?.username,role:v.account?.role}}catch{return null}})()`;
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Browser identity timed out")),
        10000,
      );
      socket.onmessage = (event) => {
        try {
          const value = JSON.parse(String(event.data));
          if (value.id !== 1) return;
          clearTimeout(timer);
          resolve(value);
        } catch {
          clearTimeout(timer);
          reject(Error("Browser identity unavailable"));
        }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(Error("Browser identity unavailable"));
      };
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true,
            silent: true,
          },
        }),
      );
    });
    const value = reply?.result?.result?.value;
    if (
      !uuid.test(value?.id ?? "") ||
      String(value.username).toLowerCase() !== "provest" ||
      value.role !== "user" ||
      Object.keys(value).sort().join(",") !== "id,role,username"
    )
      throw Error("Existing provest browser session required");
    return Object.freeze({
      accountId: value.id,
      username: "provest",
      role: "user",
    });
  } finally {
    socket.close();
  }
}
