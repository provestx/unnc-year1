// Actual React component in Chromium; identities and assignment replies synthetic.
// No Worker/D1, real account changes, production requests or model calls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(path.join(app, "package.json"));
const { build } = require("esbuild");
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const temporary = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-admin-assignment-ui-"),
);
fs.chmodSync(temporary, 0o700);
const bundle = path.join(temporary, "app.js");
const contractVersion = "unnc-stage2-v1";
const actorId = "dd7378c5-af5a-42d6-88d3-7750133e3978";
const targetId = "b9d3c899-5e17-4294-8628-c8f902c242b1";
const otherId = "6752ca85-3d74-4131-9368-8fdde9cd72db";
const owner = {
  kind: "account",
  accountId: actorId,
  dataOwner: actorId,
  username: "OwnerCase",
  role: "platform_owner",
  capabilities: ["platform:admins:assign"],
  grantRevision: "g:owner_1.o:owner_1",
};
const target = {
  kind: "account",
  accountId: targetId,
  username: "TargetCase",
  role: "user",
  grantRevision: "g:ungranted.o:-",
};
const failure = "确认结果待核对，请检查权限后用原操作重试。";
const results = [];
const errors = [];
const outbound = [];
let server;
let browser;

// Explicit contract field order is independent of the component's hash helper.
function receiptFor(input) {
  const canonical = JSON.stringify({
    administrator: input.administrator,
    contractVersion: input.contractVersion,
    expectedRevision: input.expectedRevision,
    operationId: input.operationId,
    targetAccountId: input.targetAccountId,
  });
  return {
    contractVersion,
    operationId: input.operationId,
    targetAccountId: input.targetAccountId,
    administrator: input.administrator,
    grantRevision: "g:confirmed_2.o:-",
    requestHash: createHash("sha256").update(canonical).digest("hex"),
  };
}

await build({
  stdin: {
    contents: `import React, {useLayoutEffect, useState} from "react";
      import {createRoot} from "react-dom/client";
      import {AdminAssignmentView} from "./app/admin/assignment-view.tsx";
      const synthetic = window.synthetic = {
        calls: [], queue: [], pending: new Map(), notifications: [],
        bodyReads: 0, persistence: [], uuidCalls: 0, delayHash: false,
      };
      const randomUUID = crypto.randomUUID.bind(crypto);
      crypto.randomUUID = () => {
        synthetic.uuidCalls++; return randomUUID();
      };
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = (...args) => {
        if (!synthetic.delayHash) return digest(...args);
        synthetic.delayHash = false;
        return new Promise(resolve => {
          synthetic.pending.set("hash", () => digest(...args).then(resolve));
        });
      };
      for (const method of ["setItem", "removeItem", "clear"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          synthetic.persistence.push(method); return original.apply(this, args);
        };
      }
      const originalOpen = indexedDB.open.bind(indexedDB);
      indexedDB.open = (...args) => {
        synthetic.persistence.push("indexedDB.open"); return originalOpen(...args);
      };
      const response = spec => {
        const result = new Response(spec.status === 204 ? null :
          (spec.body ?? "synthetic private failure"), {
          status: spec.status ?? 200,
          headers: {"Content-Type": spec.type ?? "application/json"},
        });
        const json = result.json.bind(result);
        result.json = () => {
          synthetic.bodyReads++;
          if (spec.bodyDelay) return new Promise(resolve => {
            synthetic.pending.set("body:" + spec.bodyDelay,
              () => json().then(resolve));
          });
          return json();
        };
        return result;
      };
      const assign = async input => {
        const index = synthetic.calls.push(structuredClone(input)) - 1;
        const spec = synthetic.queue.shift() ?? {status: 503};
        if (spec.throw) throw new Error("synthetic private exception");
        if (spec.delay) return new Promise(resolve => {
          synthetic.pending.set(index, reply => resolve(response(reply ?? spec)));
        });
        return response(spec);
      };
      const notify = receipt => synthetic.notifications.push({source: "original", receipt});
      window.queueReply = spec => synthetic.queue.push(spec);
      window.resolveReply = (key, spec) => {
        const resolve = synthetic.pending.get(key);
        if (!resolve) throw new Error("missing synthetic response " + key);
        synthetic.pending.delete(key); resolve(spec);
      };
      function Harness() {
        const [principal, setPrincipal] = useState(null);
        const [selectedTarget, setTarget] = useState(${JSON.stringify(target)});
        const [readOnly, setReadOnly] = useState(false);
        const [mounted, setMounted] = useState(true);
        const [transport, setTransport] = useState(() => assign);
        const [callback, setCallback] = useState(() => notify);
        useLayoutEffect(() => {
          window.controls = {
            setPrincipal, setTarget, setReadOnly, setMounted,
            replaceTransport: () => setTransport(() => input => assign(input)),
            replaceCallback: () => setCallback(() => receipt =>
              synthetic.notifications.push({source: "replacement", receipt})),
            rejectCallback: () => setCallback(() => async receipt => {
              synthetic.notifications.push({source: "rejecting", receipt});
              throw new Error("synthetic private async callback failure");
            }),
          };
        }, []);
        return mounted ? <AdminAssignmentView principal={principal}
          selectedTarget={selectedTarget} readOnly={readOnly}
          assign={transport} onAssigned={callback}/> : <p id="unmounted">unmounted</p>;
      }
      createRoot(document.getElementById("root")).render(
        <React.StrictMode><Harness/></React.StrictMode>);`,
    sourcefile: "synthetic-admin-assignment.tsx",
    loader: "tsx",
    resolveDir: app,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: bundle,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});

try {
  const script = fs.readFileSync(bundle);
  const css = fs.readFileSync(path.join(temporary, "app.css"));
  server = http.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/app.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(script);
    } else if (request.url === "/app.css") {
      response.setHeader("Content-Type", "text/css");
      response.end(css);
    } else if (request.url === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      (process.platform === "darwin"
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : "/usr/bin/chromium"),
    args: ["--no-sandbox"],
  });

  const calls = (page) => page.evaluate(() => window.synthetic.calls);
  const notifications = (page) =>
    page.evaluate(() => window.synthetic.notifications);
  const queue = (page, spec) =>
    page.evaluate((spec) => window.queueReply(spec), spec);
  const drain = (page) =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  const resolve = async (page, key, spec) => {
    await page.evaluate(({ key, spec }) => window.resolveReply(key, spec), {
      key,
      spec,
    });
    await drain(page);
  };
  const enable = async (page) => {
    await page.evaluate((owner) => window.controls.setPrincipal(owner), owner);
    await page.waitForFunction(
      () => !document.querySelector("fieldset").disabled,
    );
  };
  const select = (page, action = "appoint") =>
    page.getByLabel("任免动作", { exact: true }).selectOption(action);
  const confirm = async (page) => {
    await page.getByRole("checkbox").check();
    await page.getByRole("button").click();
  };
  const waitCalls = (page, count) =>
    page.waitForFunction(
      (count) => window.synthetic.calls.length === count,
      count,
    );
  const expectEmpty = async (page) => {
    assert.equal(await page.locator(".admin-assignment-result").count(), 0);
  };
  const expectFailure = async (page) => {
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("alert").textContent(), failure);
    assert.equal(await page.getByRole("checkbox").isChecked(), false);
    await expectEmpty(page);
    assert.deepEqual(await notifications(page), []);
  };
  const startPending = async (page, count = 1) => {
    await queue(page, { delay: true });
    await confirm(page);
    await waitCalls(page, count);
    return (await calls(page))[count - 1];
  };
  const success = async (page, input, index = 0, status = 200) => {
    const receipt = receiptFor(input);
    await resolve(page, index, { status, body: JSON.stringify(receipt) });
    await page.locator(".admin-assignment-result").waitFor();
    assert.match(
      await page.locator(".admin-assignment-result").textContent(),
      /当前权限以服务器重新读取为准/,
    );
    return receipt;
  };

  async function scenario(name, run) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin === origin &&
        ["/", "/app.js", "/app.css"].includes(url.pathname)
      )
        return route.continue();
      outbound.push(url.href);
      return route.abort();
    });
    try {
      await page.goto(origin);
      await page.waitForFunction(() => Boolean(window.controls));
      await run(page);
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.persistence),
        [],
        "assignment requests and receipts stay in memory",
      );
      assert.equal(await page.evaluate(() => localStorage.length), 0);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
      results.push({ name, passed: true });
    } finally {
      await context.close();
    }
  }

  await scenario(
    "default and non-owner identities cannot assign",
    async (page) => {
      const denied = [
        null,
        { kind: "preview", accountId: null, role: "preview", capabilities: [] },
        {
          kind: "legacy_admin",
          accountId: null,
          role: "legacy_admin",
          capabilities: [],
        },
        { ...owner, role: "user" },
        { ...owner, role: "administrator" },
        { ...owner, capabilities: [] },
        { ...owner, accountId: "not-a-uuid" },
        { ...owner, dataOwner: otherId },
        { ...owner, grantRevision: "" },
      ];
      for (const principal of denied) {
        await page.evaluate(
          (principal) => window.controls.setPrincipal(principal),
          principal,
        );
        await page.getByText("当前账号无管理员任免权限。").waitFor();
        assert.equal(await page.getByRole("button").isDisabled(), true);
        await page
          .locator("form")
          .evaluate((form) =>
            form.dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            ),
          );
      }
      assert.deepEqual(await calls(page), []);
      assert.equal(await page.evaluate(() => window.synthetic.uuidCalls), 0);
    },
  );

  await scenario(
    "owner explicitly confirms a strict request and matched 200 receipt",
    async (page) => {
      await enable(page);
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
      assert.equal(await page.getByRole("button").isDisabled(), true);
      assert.equal(await page.getByText(targetId, { exact: true }).count(), 1);
      assert.equal(
        await page.getByText("TargetCase", { exact: true }).count(),
        1,
      );
      await select(page);
      assert.deepEqual(await calls(page), []);
      await page
        .locator("form")
        .evaluate((form) =>
          form.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
        );
      assert.deepEqual(await calls(page), []);
      const input = await startPending(page);
      assert.deepEqual(Object.keys(input).sort(), [
        "administrator",
        "contractVersion",
        "expectedRevision",
        "operationId",
        "targetAccountId",
      ]);
      assert.equal(input.contractVersion, contractVersion);
      assert.equal(input.targetAccountId, targetId);
      assert.equal(input.expectedRevision, target.grantRevision);
      assert.equal(input.administrator, true);
      assert.match(input.operationId, /^[a-f0-9-]{36}$/);
      assert.deepEqual(await notifications(page), []);
      const receipt = await success(page, input);
      assert.deepEqual(await notifications(page), [
        { source: "original", receipt },
      ]);
      assert.equal(await page.getByRole("button").isDisabled(), true);
    },
  );

  await scenario(
    "matched 201 revoke receipt accepts a new grant revision",
    async (page) => {
      await page.evaluate((target) => window.controls.setTarget(target), {
        ...target,
        role: "administrator",
        grantRevision: "g:admin_1.o:-",
      });
      await enable(page);
      await select(page, "dismiss");
      const input = await startPending(page);
      assert.equal(input.administrator, false);
      assert.equal(input.expectedRevision, "g:admin_1.o:-");
      await success(page, input, 0, 201);
      assert.match(
        await page.locator(".admin-assignment-result").textContent(),
        /撤权/,
      );
    },
  );

  await scenario(
    "network failure freezes the complete request for same UUID retry",
    async (page) => {
      await enable(page);
      await select(page);
      await queue(page, { throw: true });
      await confirm(page);
      await expectFailure(page);
      const original = (await calls(page))[0];
      assert.equal(
        await page.getByLabel("任免动作", { exact: true }).isDisabled(),
        true,
      );
      assert.equal(
        await page.getByRole("button").textContent(),
        "用原操作重试",
      );
      const retried = await startPending(page, 2);
      assert.deepEqual(retried, original);
      assert.equal(await page.evaluate(() => window.synthetic.uuidCalls), 1);
      await success(page, retried, 1);
      assert.equal((await notifications(page)).length, 1);
    },
  );

  await scenario(
    "async host refresh failure stays private after a matched success",
    async (page) => {
      await enable(page);
      await page.evaluate(() => window.controls.rejectCallback());
      await drain(page);
      await select(page);
      const input = await startPending(page);
      await success(page, input);
      await drain(page);
      assert.equal((await notifications(page))[0].source, "rejecting");
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.equal(
        await page
          .getByText(/synthetic private async callback failure/)
          .count(),
        0,
      );
    },
  );

  await scenario(
    "202, 204 and error responses do not count as confirmed or expose bodies",
    async (page) => {
      await enable(page);
      await select(page);
      let original;
      for (const status of [202, 204, 409, 503]) {
        const count = (await calls(page)).length + 1;
        const input = await startPending(page, count);
        original ??= input;
        assert.deepEqual(input, original);
        await resolve(page, count - 1, {
          status,
          body: JSON.stringify({
            ...receiptFor(input),
            privateError: "do not display",
          }),
        });
        await expectFailure(page);
        assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 0);
        assert.equal(await page.getByText(/do not display/).count(), 0);
      }
      const input = await startPending(page, 5);
      await success(page, input, 4);
    },
  );

  await scenario(
    "strict receipt mismatch, malformed JSON and wrong media type retain original retry",
    async (page) => {
      await enable(page);
      await select(page);
      const mismatches = [
        (r) => ({ ...r, contractVersion: "other-version" }),
        (r) => ({ ...r, operationId: otherId }),
        (r) => ({ ...r, targetAccountId: otherId }),
        (r) => ({ ...r, administrator: false }),
        (r) => ({ ...r, requestHash: "0".repeat(64) }),
        (r) => ({ ...r, grantRevision: "not-a-grant" }),
        (r) => ({ ...r, extra: "unexpected" }),
        (r) => {
          const rest = { ...r };
          delete rest.grantRevision;
          return rest;
        },
      ];
      let original;
      for (const mutate of mismatches) {
        const count = (await calls(page)).length + 1;
        const input = await startPending(page, count);
        original ??= input;
        assert.deepEqual(input, original);
        await resolve(page, count - 1, {
          body: JSON.stringify(mutate(receiptFor(input))),
        });
        await expectFailure(page);
      }
      for (const spec of [
        { body: "{" },
        { type: "text/plain", body: "synthetic private failure" },
      ]) {
        const count = (await calls(page)).length + 1;
        const input = await startPending(page, count);
        assert.deepEqual(input, original);
        await resolve(page, count - 1, spec);
        await expectFailure(page);
        assert.equal(
          await page.getByText("synthetic private failure").count(),
          0,
        );
      }
      const count = (await calls(page)).length + 1;
      const input = await startPending(page, count);
      await success(page, input, count - 1);
    },
  );

  await scenario(
    "target switch fences late reply, escapes display text and starts a new UUID",
    async (page) => {
      await enable(page);
      await select(page);
      const original = await startPending(page);
      const changed = {
        ...target,
        accountId: otherId,
        username: "<img src=x onerror=alert(1)>",
        grantRevision: "g:new_target.o:-",
      };
      await page.evaluate(
        (target) => window.controls.setTarget(target),
        changed,
      );
      await page.getByText(otherId, { exact: true }).waitFor();
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
      assert.equal(
        await page.getByLabel("任免动作", { exact: true }).inputValue(),
        "",
      );
      assert.equal(await page.locator("img").count(), 0);
      assert.equal(
        await page.getByText(changed.username, { exact: true }).count(),
        1,
      );
      await resolve(page, 0, { body: JSON.stringify(receiptFor(original)) });
      await expectEmpty(page);
      assert.deepEqual(await notifications(page), []);
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 0);
      await select(page, "dismiss");
      const next = await startPending(page, 2);
      assert.notEqual(next.operationId, original.operationId);
      assert.equal(next.targetAccountId, otherId);
      assert.equal(next.expectedRevision, changed.grantRevision);
      await success(page, next, 1);
      assert.equal((await notifications(page)).length, 1);
    },
  );

  const scopeChanges = [
    [
      "owner role revoked",
      async (page) =>
        page.evaluate((principal) => window.controls.setPrincipal(principal), {
          ...owner,
          role: "administrator",
        }),
    ],
    [
      "actor account",
      async (page) =>
        page.evaluate((principal) => window.controls.setPrincipal(principal), {
          ...owner,
          accountId: otherId,
          dataOwner: otherId,
        }),
    ],
    [
      "actor grant revision",
      async (page) =>
        page.evaluate((principal) => window.controls.setPrincipal(principal), {
          ...owner,
          grantRevision: "g:owner_2.o:owner_2",
        }),
    ],
    [
      "target grant revision",
      async (page) =>
        page.evaluate((target) => window.controls.setTarget(target), {
          ...target,
          grantRevision: "g:target_2.o:-",
        }),
    ],
    [
      "capability revoked",
      async (page) =>
        page.evaluate((principal) => window.controls.setPrincipal(principal), {
          ...owner,
          capabilities: [],
        }),
    ],
    [
      "read-only mode",
      async (page) => page.evaluate(() => window.controls.setReadOnly(true)),
    ],
    [
      "transport replaced",
      async (page) => page.evaluate(() => window.controls.replaceTransport()),
    ],
    [
      "success callback replaced",
      async (page) => page.evaluate(() => window.controls.replaceCallback()),
    ],
  ];
  for (const [name, change] of scopeChanges) {
    await scenario(
      `${name} clears pending confirmation and fences late callback`,
      async (page) => {
        await enable(page);
        await select(page);
        const input = await startPending(page);
        await change(page);
        await drain(page);
        assert.equal(await page.getByRole("checkbox").isChecked(), false);
        assert.equal(
          await page.getByLabel("任免动作", { exact: true }).inputValue(),
          "",
        );
        await resolve(page, 0, { body: JSON.stringify(receiptFor(input)) });
        await expectEmpty(page);
        assert.deepEqual(await notifications(page), []);
        assert.equal(await page.getByRole("alert").count(), 0);
        assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 0);
        if (
          name === "owner role revoked" ||
          name === "capability revoked" ||
          name === "read-only mode"
        ) {
          assert.equal(await page.getByRole("button").isDisabled(), true);
        }
        if (name === "success callback replaced") {
          await select(page);
          const next = await startPending(page, 2);
          await success(page, next, 1);
          assert.equal((await notifications(page))[0].source, "replacement");
        }
      },
    );
  }

  await scenario(
    "missing, invalid and owner targets remain read-only",
    async (page) => {
      await enable(page);
      for (const invalid of [
        null,
        { ...target, kind: "preview" },
        { ...target, accountId: "bad-uuid" },
        { ...target, grantRevision: "" },
        { ...target, role: "platform_owner" },
        { ...target, accountId: actorId },
      ]) {
        await page.evaluate(
          (target) => window.controls.setTarget(target),
          invalid,
        );
        await page.getByText("请选择可任免的可信账号目标。").waitFor();
        assert.equal(await page.getByRole("button").isDisabled(), true);
        await page
          .locator("form")
          .evaluate((form) =>
            form.dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            ),
          );
      }
      assert.deepEqual(await calls(page), []);
    },
  );

  await scenario(
    "late body parsing cannot confirm a changed target",
    async (page) => {
      await enable(page);
      await select(page);
      const input = await startPending(page);
      await resolve(page, 0, {
        body: JSON.stringify(receiptFor(input)),
        bodyDelay: 1,
      });
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 1);
      await page.evaluate((target) => window.controls.setTarget(target), {
        ...target,
        accountId: otherId,
      });
      await page.getByText(otherId, { exact: true }).waitFor();
      await resolve(page, "body:1");
      await expectEmpty(page);
      assert.deepEqual(await notifications(page), []);
    },
  );

  await scenario(
    "hash preparation locks duplicate submits and a scope change sends nothing",
    async (page) => {
      await enable(page);
      await select(page);
      await page.evaluate(() => {
        window.synthetic.delayHash = true;
      });
      await confirm(page);
      await page.waitForFunction(() => window.synthetic.pending.has("hash"));
      await page
        .locator("form")
        .evaluate((form) =>
          form.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
        );
      assert.equal(await page.evaluate(() => window.synthetic.uuidCalls), 1);
      assert.deepEqual(await calls(page), []);
      await page.evaluate((target) => window.controls.setTarget(target), {
        ...target,
        accountId: otherId,
      });
      await page.getByText(otherId, { exact: true }).waitFor();
      await resolve(page, "hash");
      assert.deepEqual(await calls(page), []);
      assert.deepEqual(await notifications(page), []);
      await expectEmpty(page);
    },
  );

  await scenario(
    "unmount fences response and reload restores zero requests",
    async (page) => {
      await enable(page);
      await select(page);
      const input = await startPending(page);
      await page.evaluate(() => window.controls.setMounted(false));
      await page.locator("#unmounted").waitFor();
      await resolve(page, 0, { body: JSON.stringify(receiptFor(input)) });
      assert.deepEqual(await notifications(page), []);
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 0);
      await page.evaluate(() => window.controls.setMounted(true));
      await page.getByLabel("任免动作", { exact: true }).waitFor();
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
      await expectEmpty(page);
      await page.reload();
      await page.waitForFunction(() => Boolean(window.controls));
      assert.deepEqual(await calls(page), []);
      assert.equal(await page.getByRole("button").isDisabled(), true);
      await expectEmpty(page);
    },
  );

  assert.deepEqual(errors, [], "no exception or private console error");
  assert.deepEqual(outbound, [], "no API or external network request");
  console.log(
    JSON.stringify(
      { passed: results.length, results, errors, outbound },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
}
