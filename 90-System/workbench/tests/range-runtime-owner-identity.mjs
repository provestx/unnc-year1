import test from "node:test";
import assert from "node:assert/strict";
import { readLocalOwnerIdentity } from "../scripts/range-runtime-owner-identity.mjs";
const id = "11111111-1111-4111-8111-111111111111";
test("runtime-only identity reads three fields and never enables network or cookie domains", async () => {
  const commands = [];
  class Socket {
    constructor() {
      queueMicrotask(() => this.onopen());
    }
    send(raw) {
      const command = JSON.parse(raw);
      commands.push(command);
      queueMicrotask(() =>
        this.onmessage({
          data: JSON.stringify({
            id: 1,
            result: {
              result: { value: { id, username: "provest", role: "user" } },
            },
          }),
        }),
      );
    }
    close() {}
  }
  const result = await readLocalOwnerIdentity({
    endpoint: "http://127.0.0.1:9222",
    Socket,
    request: async () =>
      Response.json([
        {
          type: "page",
          url: "https://unncstudy.online/",
          webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/ABC",
        },
      ]),
  });
  assert.equal(result.accountId, id);
  assert.deepEqual(
    commands.map((item) => item.method),
    ["Runtime.evaluate"],
  );
  assert.equal(JSON.stringify(commands).includes("csrfToken"), false);
  assert.equal(JSON.stringify(commands).includes("document.cookie"), false);
});
test("rejects remote endpoints, ambiguous pages and unexpected identity fields", async () => {
  await assert.rejects(
    readLocalOwnerIdentity({ endpoint: "http://example.com:9222" }),
    /local browser endpoint/,
  );
  await assert.rejects(
    readLocalOwnerIdentity({
      endpoint: "http://127.0.0.1:9222",
      request: async () => Response.json([]),
    }),
    /Exactly one/,
  );
  class UnexpectedSocket {
    constructor() {
      queueMicrotask(() => this.onopen());
    }
    send() {
      queueMicrotask(() =>
        this.onmessage({
          data: JSON.stringify({
            id: 1,
            result: {
              result: {
                value: {
                  id,
                  username: "provest",
                  role: "user",
                  extra: "synthetic",
                },
              },
            },
          }),
        }),
      );
    }
    close() {}
  }
  await assert.rejects(
    readLocalOwnerIdentity({
      endpoint: "http://127.0.0.1:9222",
      Socket: UnexpectedSocket,
      request: async () =>
        Response.json([
          {
            type: "page",
            url: "https://unncstudy.online/",
            webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/ABC",
          },
        ]),
    }),
    /provest browser session/,
  );
});
