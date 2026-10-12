// Actual React component in Chromium; all body responses and identities synthetic.
// No Worker/D1, real accounts, production data, or model calls are exercised.
import assert from "node:assert/strict";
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
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-admin-body-ui-"));
fs.chmodSync(temporary, 0o700);
const bundle = path.join(temporary, "app.js");
const results = [];
const errors = [];
const outbound = [];
const uuid = "ba7af278-8921-4ac6-a5c8-2f12e341cd73";
const otherUuid = "168c2fe0-7862-4f6f-b7fb-34d78ef8bfa3";
const failure = "读取未完成，请检查目标与权限后重新确认。";
let server;
let browser;

await build({
  stdin: {
    contents: `import React, {useLayoutEffect, useState} from "react";
      import {createRoot} from "react-dom/client";
      import {AdminBodyView} from "./app/admin/body-view.tsx";
      const synthetic = window.synthetic = {
        calls: [], queue: [], pending: new Map(), bodyReads: 0,
        created: [], revoked: [], persistence: [],
      };
      const createUrl = URL.createObjectURL.bind(URL);
      const revokeUrl = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = blob => {
        const url = createUrl(blob); synthetic.created.push(url); return url;
      };
      URL.revokeObjectURL = url => {
        synthetic.revoked.push(url); revokeUrl(url);
      };
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        if (synthetic.delayImageDecode) await new Promise(resolve => {
          synthetic.pending.set("image:" + synthetic.delayImageDecode, resolve);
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
        if (spec.throw) throw new Error("synthetic exception must remain private");
        const bytes = spec.base64
          ? Uint8Array.from(atob(spec.base64), character => character.charCodeAt(0))
          : spec.body ?? "synthetic body";
        const result = new Response(bytes, {
          status: spec.status ?? 200,
          headers: {"Content-Type": spec.type ?? "text/plain"},
        });
        for (const method of ["text", "blob"]) {
          const original = result[method].bind(result);
          result[method] = () => {
            synthetic.bodyReads++;
            if (spec.bodyDelay) return new Promise(resolve => {
              synthetic.pending.set("body:" + spec.bodyDelay,
                () => original().then(resolve));
            });
            return original();
          };
        }
        return result;
      };
      const readBody = async input => {
        const index = synthetic.calls.push(input) - 1;
        const spec = synthetic.queue.shift() ?? {};
        if (spec.delay) return new Promise(resolve => {
          synthetic.pending.set(index, reply => resolve(response(reply ?? spec)));
        });
        return response(spec);
      };
      window.queueReply = spec => synthetic.queue.push(spec);
      window.resolveReply = (key, spec) => {
        const resolve = synthetic.pending.get(key);
        if (!resolve) throw new Error("missing synthetic response " + key);
        synthetic.pending.delete(key); resolve(spec);
      };
      function Harness() {
        const [enabled, setEnabled] = useState(false);
        const [accessKey, setAccessKey] = useState("account-a:grant-1");
        const [mounted, setMounted] = useState(true);
        const [transport, setTransport] = useState(() => readBody);
        useLayoutEffect(() => {
          window.controls = {
            setEnabled, setAccessKey, setMounted,
            replaceTransport: () => setTransport(() => input => readBody(input)),
          };
        }, []);
        return mounted ? <AdminBodyView enabled={enabled} accessKey={accessKey}
          readBody={transport}/> : <p id="unmounted">unmounted</p>;
      }
      createRoot(document.getElementById("root")).render(
        <React.StrictMode><Harness/></React.StrictMode>);`,
    sourcefile: "synthetic-admin-body.tsx",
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
  const queue = (page, spec) =>
    page.evaluate((spec) => window.queueReply(spec), spec);
  const imageReply = async (page, type = "image/png") => ({
    type,
    base64: await page.evaluate((type) => {
      const canvas = document.createElement("canvas");
      canvas.width = 3;
      canvas.height = 2;
      const drawing = canvas.getContext("2d");
      drawing.fillStyle = "#24a068";
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL(type).split(",")[1];
    }, type),
  });
  const resolve = (page, key, spec) =>
    page.evaluate(
      async ({ key, spec }) => {
        window.resolveReply(key, spec);
        // Drain promise continuations and React's visible commit, rather than
        // asserting before a stale response has had a chance to render.
        await new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        );
      },
      {
        key,
        spec,
      },
    );
  const enable = async (page) => {
    await page.evaluate(() => window.controls.setEnabled(true));
    await page.waitForFunction(
      () => !document.querySelector("fieldset").disabled,
    );
  };
  const fill = async (
    page,
    kind = "task_body",
    resourceId = uuid,
    purpose = "support",
    pageNumber,
  ) => {
    await page.getByLabel("正文类型", { exact: true }).selectOption(kind);
    await page.getByLabel("资源 ID（UUID）", { exact: true }).fill(resourceId);
    await page.getByLabel("读取用途", { exact: true }).selectOption(purpose);
    if (pageNumber !== undefined)
      await page.getByLabel("页码（1–2000）", { exact: true }).fill(pageNumber);
  };
  const confirm = async (page) => {
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "确认并读取一次" }).click();
  };
  const expectText = async (page, value) => {
    await page.waitForFunction(
      (value) =>
        document.querySelector(".admin-body-result pre")?.textContent === value,
      value,
    );
  };
  const expectEmpty = async (page) => {
    assert.equal(await page.locator(".admin-body-result").count(), 0);
  };
  const expectFailure = async (page) => {
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("alert").textContent(), failure);
    await expectEmpty(page);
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
        "the component must not persist private bodies",
      );
      assert.equal(await page.evaluate(() => localStorage.length), 0);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
      results.push({ name, passed: true });
    } finally {
      await context.close();
    }
  }

  await scenario(
    "default empty, zero reads including StrictMode and enabling",
    async (page) => {
      await expectEmpty(page);
      assert.equal((await calls(page)).length, 0);
      assert.equal(await page.getByRole("button").isDisabled(), true);
      assert.match(
        await page.getByText(/读取会记录账号、目标及用途/).textContent(),
        /确认后仅读取一次/,
      );
      await enable(page);
      await fill(page);
      assert.equal((await calls(page)).length, 0);
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
      assert.equal(await page.getByRole("button").isDisabled(), true);
      await expectEmpty(page);
    },
  );

  await scenario(
    "purpose, UUID, page and explicit confirmation required",
    async (page) => {
      await enable(page);
      await fill(page, "material_clean_page", "not-a-uuid", "", "1");
      assert.equal(await page.getByRole("checkbox").isDisabled(), true);
      await fill(page, "material_clean_page", uuid, "moderation");
      assert.equal(await page.getByRole("checkbox").isDisabled(), true);
      for (const invalid of ["0", "2001", "1.5"]) {
        await page.getByLabel("页码（1–2000）").fill(invalid);
        assert.equal(await page.getByRole("checkbox").isDisabled(), true);
      }
      await page.getByLabel("页码（1–2000）").fill("2");
      await queue(page, { body: "clean page" });
      await confirm(page);
      await expectText(page, "clean page");
      assert.deepEqual(await calls(page), [
        {
          contractVersion: "unnc-stage2-v1",
          kind: "material_clean_page",
          resourceId: uuid,
          page: 2,
          purpose: "moderation",
        },
      ]);
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
      assert.equal(
        await page.getByRole("button", { name: "确认并读取一次" }).isDisabled(),
        true,
      );
      await page.getByLabel("正文类型").selectOption("material_original");
      await expectEmpty(page);
      await queue(page, { body: "original metadata" });
      await confirm(page);
      await expectText(page, "original metadata");
      assert.equal((await calls(page))[1].page, null);
    },
  );

  await scenario(
    "failures discard previous body, hide error payload and require new confirmation",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, { body: "previous private body" });
      await confirm(page);
      await expectText(page, "previous private body");
      await queue(page, {
        status: 503,
        body: "SECRET_STORAGE_KEY_ERROR_PAYLOAD",
      });
      await confirm(page);
      await expectFailure(page);
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 1);
      assert.equal(
        await page.getByRole("button", { name: "确认并读取一次" }).isDisabled(),
        true,
      );
      assert.equal((await calls(page)).length, 2);
      assert.equal(
        (await page.locator("body").textContent()).includes(
          "SECRET_STORAGE_KEY",
        ),
        false,
      );
      await queue(page, { throw: true });
      await confirm(page);
      await expectFailure(page);
      assert.equal(
        (await page.locator("body").textContent()).includes(
          "synthetic exception",
        ),
        false,
      );
      await queue(page, { body: "explicit retry" });
      await confirm(page);
      await expectText(page, "explicit retry");
      assert.equal((await calls(page)).length, 4);
    },
  );

  await scenario(
    "late response cannot replace a newly selected resource",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, { delay: true });
      await confirm(page);
      await page.evaluate(() => {
        for (let i = 0; i < 2; i++)
          document
            .querySelector("form")
            .dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            );
      });
      assert.equal((await calls(page)).length, 1);
      await page.getByLabel("资源 ID（UUID）").fill(otherUuid);
      await expectEmpty(page);
      await queue(page, { body: "new resource" });
      await confirm(page);
      await expectText(page, "new resource");
      await resolve(page, 0, { body: "old resource must disappear" });
      await page.waitForFunction(() => window.synthetic.pending.size === 0);
      await expectText(page, "new resource");
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 1);
      await page.getByLabel("读取用途").selectOption("integrity_review");
      await expectEmpty(page);
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
    },
  );

  await scenario(
    "late body decoding is fenced after selection changes",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, { body: "decoded too late", bodyDelay: "old" });
      await confirm(page);
      await page.waitForFunction(() =>
        window.synthetic.pending.has("body:old"),
      );
      await page.getByLabel("读取用途").selectOption("moderation");
      await resolve(page, "body:old");
      await page.waitForFunction(() => window.synthetic.pending.size === 0);
      await expectEmpty(page);
      assert.equal(await page.getByRole("alert").count(), 0);
    },
  );

  await scenario(
    "permission removal, account/grant changes and transport replacement clear memory",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, { delay: true });
      await confirm(page);
      await page.evaluate(() => window.controls.setEnabled(false));
      await page.getByText("当前未开放管理正文读取。").waitFor();
      await resolve(page, 0, { body: "late revoked body" });
      await expectEmpty(page);
      await enable(page);
      await fill(page);
      await queue(page, { body: "grant 1 body" });
      await confirm(page);
      await expectText(page, "grant 1 body");
      await page.evaluate(() =>
        window.controls.setAccessKey("account-a:grant-2"),
      );
      await page.waitForFunction(
        () => document.querySelector("select").value === "",
      );
      await expectEmpty(page);
      await fill(page);
      await queue(page, { body: "grant 2 body" });
      await confirm(page);
      await expectText(page, "grant 2 body");
      await page.evaluate(() => window.controls.replaceTransport());
      await page.waitForFunction(
        () => document.querySelector("select").value === "",
      );
      await expectEmpty(page);
      assert.equal((await calls(page)).length, 3);
    },
  );

  await scenario(
    "text and JSON script contents are escaped rather than executed",
    async (page) => {
      await enable(page);
      await fill(page);
      const malicious =
        '<script>window.privateScriptExecuted=true</script><img src="https://invalid.example/private" onerror="window.privateScriptExecuted=true">';
      await queue(page, { type: "text/html", body: malicious });
      await confirm(page);
      await expectText(page, malicious);
      assert.equal(
        await page
          .locator(".admin-body-result script, .admin-body-result img")
          .count(),
        0,
      );
      const object = { private: malicious };
      await queue(page, {
        type: "application/json; charset=utf-8",
        body: JSON.stringify(object),
      });
      await confirm(page);
      await expectText(page, JSON.stringify(object, null, 2));
      assert.equal(
        await page.evaluate(() => window.privateScriptExecuted),
        undefined,
      );
    },
  );

  await scenario(
    "malformed JSON and unexpected binary content fail safely",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, {
        type: "application/json",
        body: '{"private": "unclosed',
      });
      await confirm(page);
      await expectFailure(page);
      await queue(page, {
        type: "application/octet-stream",
        body: "private bytes",
      });
      await confirm(page);
      await expectFailure(page);
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 1);
      assert.equal(
        (await page.locator("body").textContent()).includes("private bytes"),
        false,
      );
    },
  );

  await scenario(
    "PDF uses only a temporary Blob and revokes it on clear, failure and scope change",
    async (page) => {
      await enable(page);
      await fill(page, "material_original");
      const pdf = {
        type: "application/pdf",
        body: "%PDF-1.7\nsynthetic only\n%%EOF",
      };
      const pdfRead = async () => {
        await queue(page, pdf);
        await confirm(page);
        await page.getByRole("link", { name: "下载本次读取的 PDF" }).waitFor();
        const href = await page.getByRole("link").getAttribute("href");
        assert.equal(href.startsWith("blob:"), true);
        assert.equal(
          await page.getByRole("link").getAttribute("download"),
          "audited-body.pdf",
        );
        return href;
      };
      const first = await pdfRead();
      await page.getByRole("button", { name: "清空本次正文" }).click();
      await expectEmpty(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          first,
        ),
        true,
      );
      const second = await pdfRead();
      await queue(page, { status: 403, body: "denied private body" });
      await confirm(page);
      await expectFailure(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          second,
        ),
        true,
      );
      const third = await pdfRead();
      await page.getByLabel("资源 ID（UUID）").fill(otherUuid);
      await expectEmpty(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          third,
        ),
        true,
      );
      const fourth = await pdfRead();
      await page.evaluate(() => window.controls.setEnabled(false));
      await page.getByText("当前未开放管理正文读取。").waitFor();
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          fourth,
        ),
        true,
      );
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
    },
  );

  await scenario(
    "unmount clears Blob and fences pending reads, reload restores empty state",
    async (page) => {
      await enable(page);
      await fill(page);
      await queue(page, {
        type: "application/pdf",
        body: "%PDF-1.7\nsynthetic\n%%EOF",
      });
      await confirm(page);
      await page.getByRole("link").waitFor();
      await page.evaluate(() => window.controls.setMounted(false));
      await page.locator("#unmounted").waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
      await page.evaluate(() => window.controls.setMounted(true));
      await fill(page);
      await queue(page, { delay: true });
      await confirm(page);
      await page.evaluate(() => window.controls.setMounted(false));
      await page.locator("#unmounted").waitFor();
      await resolve(page, 1, {
        type: "application/pdf",
        body: "%PDF-1.7\nlate\n%%EOF",
      });
      assert.equal(
        await page.evaluate(() => window.synthetic.created.length),
        1,
      );
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 1);
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.persistence),
        [],
      );
      await page.reload();
      await page.waitForFunction(() => Boolean(window.controls));
      await expectEmpty(page);
      assert.equal((await calls(page)).length, 0);
    },
  );

  await scenario(
    "PNG and JPEG clean pages preview only as memory Blobs and clear safely",
    async (page) => {
      await enable(page);
      await fill(page, "material_clean_page", uuid, "support", "1");
      await queue(page, await imageReply(page));
      await confirm(page);
      const preview = page.getByRole("img", {
        name: "本次审计读取的课件净化页",
      });
      await preview.waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector(".admin-body-result img")?.naturalWidth === 3,
      );
      const png = await preview.getAttribute("src");
      assert.equal(png.startsWith("blob:"), true);
      assert.equal(await page.getByRole("link").count(), 0);
      await page.getByLabel("资源 ID（UUID）").fill(otherUuid);
      await expectEmpty(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          png,
        ),
        true,
      );
      await queue(page, await imageReply(page, "image/jpeg"));
      await confirm(page);
      await preview.waitFor();
      const jpeg = await preview.getAttribute("src");
      assert.equal(jpeg.startsWith("blob:"), true);
      await preview.evaluate((image) =>
        image.dispatchEvent(new Event("error")),
      );
      await expectFailure(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          jpeg,
        ),
        true,
      );
      await queue(page, await imageReply(page));
      await confirm(page);
      await preview.waitFor();
      const cleared = await preview.getAttribute("src");
      await page.getByRole("button", { name: "清空本次正文" }).click();
      await expectEmpty(page);
      assert.equal(
        await page.evaluate(
          (url) => window.synthetic.revoked.includes(url),
          cleared,
        ),
        true,
      );
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
    },
  );

  await scenario(
    "image MIME allowlist is exact and restricted to material clean pages",
    async (page) => {
      await enable(page);
      const png = await imageReply(page);
      for (const [kind, type] of [
        ["task_body", "image/png"],
        ["material_original", "image/jpeg"],
        ["practice_body", "image/png"],
        ["material_clean_page", "image/svg+xml"],
        ["material_clean_page", "image/gif"],
        ["material_clean_page", "image/webp"],
        ["material_clean_page", "image/jpg"],
        ["material_clean_page", "image/html"],
      ]) {
        await fill(
          page,
          kind,
          uuid,
          "support",
          kind === "material_clean_page" ? "1" : undefined,
        );
        await queue(page, { type, base64: png.base64 });
        await confirm(page);
        await expectFailure(page);
        assert.equal(await page.locator(".admin-body-result img").count(), 0);
      }
      assert.equal(
        await page.evaluate(() => window.synthetic.created.length),
        0,
      );
      assert.equal(await page.evaluate(() => window.synthetic.bodyReads), 0);
    },
  );

  await scenario(
    "wrong magic and undecodable PNG or JPEG show stable failure with no garbage image",
    async (page) => {
      await enable(page);
      await fill(page, "material_clean_page", uuid, "support", "1");
      const jpeg = await imageReply(page, "image/jpeg");
      for (const spec of [
        { type: "image/png", body: "private malformed image bytes" },
        { type: "image/png", base64: jpeg.base64 },
        {
          type: "image/png",
          base64: Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
          ]).toString("base64"),
        },
        {
          type: "image/jpeg",
          base64: Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64"),
        },
      ]) {
        await queue(page, spec);
        await confirm(page);
        await expectFailure(page);
        assert.equal(await page.locator("img").count(), 0);
        assert.equal(
          (await page.locator("body").textContent()).includes(
            "private malformed",
          ),
          false,
        );
      }
      assert.equal(
        await page.evaluate(() => window.synthetic.created.length),
        2,
      );
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
    },
  );

  await scenario(
    "image URLs revoke on authorization changes and unmount, late image response stays hidden",
    async (page) => {
      await enable(page);
      const png = await imageReply(page);
      const readImage = async () => {
        await fill(page, "material_clean_page", uuid, "support", "1");
        await queue(page, png);
        await confirm(page);
        await page.getByRole("img").waitFor();
      };
      await readImage();
      await page.evaluate(() =>
        window.controls.setAccessKey("account-b:grant-9"),
      );
      await page.waitForFunction(
        () => document.querySelector("select").value === "",
      );
      await expectEmpty(page);
      await readImage();
      await page.evaluate(() => window.controls.setEnabled(false));
      await page.getByText("当前未开放管理正文读取。").waitFor();
      await expectEmpty(page);
      await enable(page);
      await readImage();
      await page.evaluate(() => window.controls.setMounted(false));
      await page.locator("#unmounted").waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
      await page.evaluate(() => window.controls.setMounted(true));
      await fill(page, "material_clean_page", uuid, "support", "1");
      await queue(page, { delay: true });
      await confirm(page);
      await page.getByLabel("页码（1–2000）").fill("2");
      await resolve(page, 3, png);
      await expectEmpty(page);
      assert.equal(
        await page.evaluate(() => window.synthetic.created.length),
        3,
      );
    },
  );

  await scenario(
    "late image decoding cannot render after a purpose or resource change",
    async (page) => {
      await enable(page);
      await fill(page, "material_clean_page", uuid, "support", "1");
      await page.evaluate(() => {
        window.synthetic.delayImageDecode = "old";
      });
      await queue(page, await imageReply(page));
      await confirm(page);
      await page.waitForFunction(() =>
        window.synthetic.pending.has("image:old"),
      );
      await expectEmpty(page);
      await page.getByLabel("读取用途").selectOption("moderation");
      await page.getByLabel("资源 ID（UUID）").fill(otherUuid);
      await resolve(page, "image:old");
      await expectEmpty(page);
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.deepEqual(
        await page.evaluate(() => window.synthetic.created),
        await page.evaluate(() => window.synthetic.revoked),
      );
      assert.equal(
        await page.evaluate(() => window.synthetic.created.length),
        1,
      );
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
