import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { randomUUID, createHash } from "node:crypto";
import { chromium } from "playwright";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "material-names-browser-"));
const owner = "11111111-1111-4111-8111-111111111111";
let browser, server, origin;
const scenarios = new Map();
const canonical = (v) =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
const hash = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const json = (res, v, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(v));
};
before(async () => {
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  // Separate the two fixture launchers so a floating card does not cover the
  // other launcher; this case verifies independent pending protections.
  fs.writeFileSync(
    path.join(temp, "entry.tsx"),
    `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{MaterialNameEditor}from ${JSON.stringify(path.join(app, "app/materials/MaterialNameEditor.tsx"))};const data=await(await fetch('/fixture')).json();window.activeProtections={};window.protectionEvents=[];const protect=(active,contents)=>{for(const item of contents){window.protectionEvents.push({active,id:item.id});if(active)window.activeProtections[item.id]=true;else delete window.activeProtections[item.id];}window.protected=Object.keys(window.activeProtections).length>0;};function App(){const[id,setId]=useState(data.id),[name,setName]=useState('Original.pdf'),[second,setSecond]=useState(true);window.hideSecond=()=>setSecond(false);window.switchMaterial=()=>{setId(data.other);setName('Other.pdf')};return <main><h1>{name}</h1><section id="first"><MaterialNameEditor initialMaterial={data.initial ? {materialVersionId:id,displayName:name,filename:"Original.pdf",nameRevision:null}:undefined} materialVersionId={id} csrfToken="synthetic" scopeKey=${JSON.stringify(owner)} onChanged={v=>{window.changed=v;setName(v.displayName)}} onProtectionChange={protect}/></section>{data.multiple&&second&&<section id="second" style={{marginTop:400}}><MaterialNameEditor materialVersionId={id} csrfToken="synthetic" scopeKey=${JSON.stringify(owner)} onProtectionChange={protect}/></section>}</main>};createRoot(document.getElementById('root')).render(<App/>);`,
  );
  await build({
    entryPoints: [path.join(temp, "entry.tsx")],
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    nodePaths: [path.join(app, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(fs.readFileSync(path.join(temp, "harness.js")));
      return;
    }
    const key =
      String(req.headers.cookie ?? "").match(/scenario=([^;]+)/)?.[1] ??
      url.searchParams.get("scenario");
    const s = scenarios.get(key);
    if (!s) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (url.pathname === "/fixture") {
      json(res, {
        id: s.id,
        other: s.other,
        multiple: s.multiple,
        initial: s.initial,
      });
      return;
    }
    if (url.pathname === "/api/local/v2/materials/name") {
      if (req.method === "GET") {
        s.reads++;
        if (s.failRead) {
          s.failRead = false;
          s.replayReject = true;
          json(res, {}, 503);
          return;
        }
        const selected = url.searchParams.get("materialVersionId");
        if (s.delayRead && selected === s.id)
          await new Promise((r) => setTimeout(r, 250));
        json(
          res,
          selected === s.other
            ? {
                ...s.view,
                materialVersionId: s.other,
                displayName: "Other.pdf",
              }
            : s.view,
        );
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { contractVersion, ...input } = JSON.parse(raw);
      assert.equal(contractVersion, "unnc-stage2-v1");
      s.calls.push(input);
      if (s.denied) {
        const [status, code] = s.denied;
        json(
          res,
          {
            contractVersion: "unnc-stage2-v1",
            error: { code, retryable: false, requestId: randomUUID() },
          },
          status,
        );
        return;
      }
      if (s.reject) {
        s.reject = false;
        json(
          res,
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: randomUUID(),
            },
          },
          409,
        );
        return;
      }
      if (s.malformedReject) {
        s.malformedReject = false;
        json(res, { error: "unverified" }, 409);
        return;
      }
      if (s.replayReject) {
        s.replayReject = false;
        json(
          res,
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: randomUUID(),
            },
          },
          409,
        );
        return;
      }
      let receipt = s.receipts.get(input.operationId);
      if (!receipt) {
        s.view = {
          ...s.view,
          displayName: input.displayName,
          revision: randomUUID(),
        };
        receipt = {
          operationId: input.operationId,
          requestHash: hash({ ownerId: owner, input }),
          material: s.view,
        };
        s.receipts.set(input.operationId, receipt);
      }
      if (s.lose) {
        s.lose = false;
        json(res, { error: "readback unavailable" }, 503);
        return;
      }
      if (s.wrongHash) {
        s.wrongHash = false;
        json(res, { ...receipt, requestHash: "0".repeat(64) });
        return;
      }
      if (s.later) {
        s.view = {
          ...s.view,
          displayName: "Later server name",
          revision: randomUUID(),
        };
        s.later = false;
      }
      if (s.failReadAfterReceipt) {
        s.failReadAfterReceipt = false;
        s.failRead = true;
      }
      json(res, receipt);
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html",
      "Set-Cookie": "scenario=" + key + "; Path=/",
    });
    res.end(
      '<main id="root"></main><script type="module" src="/harness.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
  await new Promise((r) => server?.close(r));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function open(t, options = {}) {
  const id = randomUUID(),
    key = randomUUID();
  const s = {
    id,
    other: randomUUID(),
    view: {
      materialVersionId: id,
      displayName: "Original.pdf",
      originalFilename: "Original.pdf",
      revision: null,
    },
    calls: [],
    receipts: new Map(),
    reads: 0,
    ...options,
  };
  scenarios.set(key, s);
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  t.after(() => page.close());
  await page.goto(origin + "/?scenario=" + key);
  await page.getByRole("button", { name: "编辑资料名称" }).first().waitFor();
  return { page, s };
}
const edit = async (page) => {
  await page.getByRole("button", { name: "编辑资料名称" }).click();
  await page.getByLabel("资料显示名称").waitFor();
  assert.equal(
    await page
      .getByLabel("资料显示名称")
      .evaluate((el) => el === document.activeElement),
    true,
  );
};
test("name edit cancels, rejects whitespace, trims success and keeps original filename", async (t) => {
  const { page, s } = await open(t);
  await edit(page);
  await page.getByLabel("资料显示名称").fill("cancelled");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "取消编辑" }).click();
  assert.equal(s.calls.length, 0);
  assert.equal(
    await page
      .getByRole("button", { name: "编辑资料名称" })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await edit(page);
  assert.equal(
    await page.getByLabel("资料显示名称").inputValue(),
    "Original.pdf",
  );
  await page.getByLabel("资料显示名称").fill("   ");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(s.calls.length, 0);
  await page.getByLabel("资料显示名称").fill("  Renamed  ");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("heading", { name: "Renamed", exact: true }).waitFor();
  assert.equal(s.calls[0].displayName, "Renamed");
  await edit(page);
  const nameCard = page.locator(".material-name-popover");
  await nameCard.getByText("查看原始文件名", { exact: true }).click();
  assert.equal(
    await nameCard.getByText("Original.pdf", { exact: true }).textContent(),
    "Original.pdf",
  );
});
test("known save failure preserves input and permits a new CAS save", async (t) => {
  const { page, s } = await open(t, { reject: true });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Keep my input");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page.getByLabel("资料显示名称").inputValue(),
    "Keep my input",
  );
  assert.equal(await page.getByLabel("资料显示名称").isEnabled(), true);
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("heading", { name: "Keep my input" }).waitFor();
  assert.notEqual(s.calls[0].operationId, s.calls[1].operationId);
});
for (const failure of ["lose", "wrongHash", "malformedReject"])
  test(`${failure}: uncertain response locks editing and retries only the original operation`, async (t) => {
    const { page, s } = await open(t, { [failure]: true });
    await edit(page);
    await page.getByLabel("资料显示名称").fill("Pending name");
    await page.getByRole("button", { name: "保存名称", exact: true }).click();
    await page.getByRole("button", { name: "核对并重试本次保存" }).waitFor();
    assert.equal(await page.getByLabel("资料显示名称").isDisabled(), true);
    assert.equal(
      await page.getByRole("button", { name: "取消编辑" }).isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "核对并重试本次保存" }).click();
    await page.getByRole("heading", { name: "Pending name" }).waitFor();
    assert.deepEqual(s.calls[1], s.calls[0]);
    assert.equal(s.receipts.size, 1);
  });
test("current library descriptor and fresh receipt avoid both name GETs", async (t) => {
  const { page, s } = await open(t, { initial: true });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Fresh name");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("heading", { name: "Fresh name" }).waitFor();
  assert.equal(s.calls.length, 1);
  assert.equal(s.reads, 0);
});
test("a historic operation response cannot replace the current newer server name", async (t) => {
  const { page } = await open(t, { later: true });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Earlier operation");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("heading", { name: "Later server name" }).waitFor();
});
test("delayed descriptor from the old material cannot replace the new scope", async (t) => {
  const { page } = await open(t, { delayRead: true });
  await page.getByRole("button", { name: "编辑资料名称" }).click();
  await page.evaluate(() => window.switchMaterial());
  await page.getByRole("heading", { name: "Other.pdf" }).waitFor();
  await edit(page);
  assert.equal(await page.getByLabel("资料显示名称").inputValue(), "Other.pdf");
  await page.waitForTimeout(300);
  assert.equal(await page.getByLabel("资料显示名称").inputValue(), "Other.pdf");
});

test("verified receipt remains latched through failed current read and later replay rejection", async (t) => {
  const { page, s } = await open(t, { failReadAfterReceipt: true });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Confirmed name");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "核对并重试本次保存" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByLabel("资料显示名称").isDisabled(), true);
  assert.equal(
    await page.getByRole("button", { name: "取消编辑" }).isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "核对并重试本次保存" }).click();
  await page.getByRole("heading", { name: "Confirmed name" }).waitFor();
  assert.equal(s.calls.length, 3);
  assert.deepEqual(s.calls[0], s.calls[1]);
  assert.deepEqual(s.calls[1], s.calls[2]);
});

test("unmounting a second editor cannot clear the first editor's pending protection", async (t) => {
  const { page } = await open(t, { multiple: true, lose: true });
  const first = page.locator("#first"),
    second = page.locator("#second");
  const firstTrigger = first.getByRole("button", { name: "编辑资料名称" });
  await firstTrigger.click();
  const firstCard = page.locator(
    `[id="${await firstTrigger.getAttribute("aria-controls")}"]`,
  );
  await firstCard.getByLabel("资料显示名称").fill("Pending first editor");
  await firstCard
    .getByRole("button", { name: "保存名称", exact: true })
    .click();
  await firstCard.getByRole("alert").waitFor();
  const secondTrigger = second.getByRole("button", { name: "编辑资料名称" });
  await secondTrigger.click();
  const secondCard = page.locator(
    `[id="${await secondTrigger.getAttribute("aria-controls")}"]`,
  );
  await secondCard.getByRole("button", { name: "取消编辑" }).click();
  await page.evaluate(() => window.hideSecond());
  assert.equal(
    await page.evaluate(() => Object.keys(window.activeProtections).length),
    1,
  );
  assert.equal(
    await firstCard.getByRole("button", { name: "核对并重试本次保存" }).count(),
    1,
  );
  await firstCard.getByRole("button", { name: "核对并重试本次保存" }).click();
  await page.getByRole("heading", { name: "Pending first editor" }).waitFor();
  assert.equal(
    await page.evaluate(() => Object.keys(window.activeProtections).length),
    0,
  );
  const ids = await page.evaluate(() => [
    ...new Set(window.protectionEvents.map((event) => event.id)),
  ]);
  assert.equal(ids.length, 2);
});

for (const [status, code] of [
  [403, "FORBIDDEN"],
  [404, "NOT_FOUND"],
]) {
  test(
    "verified " + status + " releases pending but keeps the user's input",
    async (t) => {
      const { page, s } = await open(t, { denied: [status, code] });
      await edit(page);
      const input = page.getByLabel("资料显示名称");
      await input.fill("Keep this draft");
      await page.getByRole("button", { name: "保存名称", exact: true }).click();
      await page.getByRole("alert").waitFor();
      assert.equal(await input.inputValue(), "Keep this draft");
      assert.ok(await input.isEnabled());
      assert.ok(
        await page.getByRole("button", { name: "取消编辑" }).isEnabled(),
      );
      assert.equal(await page.locator("[data-pending-reset]").count(), 0);
      assert.equal(s.calls.length, 1);
      assert.equal(await page.evaluate(() => window.changed), undefined);
    },
  );
}
test("lost save can be checked and closed with a GET only", async (t) => {
  const { page, s } = await open(t, { lose: true });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Read back");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.match(
    await page.locator("[data-pending-reset]").innerText(),
    /核对并重试/,
  );
  await page.getByRole("button", { name: "查看当前名称" }).click();
  await page.getByText(/当前名称为“Read back”/).waitFor();
  assert.equal(await page.evaluate(() => window.protected), true);
  await page.getByRole("button", { name: "已核对，退出编辑" }).click();
  await page.waitForFunction(() => !window.protected);
  assert.equal(s.calls.length, 1);
  assert.equal(s.reads, 2);
  await page.getByRole("heading", { name: "Read back" }).waitFor();
});
test("an unavailable read needs explicit acknowledgement to abandon an uncertain save", async (t) => {
  const { page, s } = await open(t, { denied: [403, "NOT_FOUND"] });
  await edit(page);
  await page.getByLabel("资料显示名称").fill("Unconfirmed");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("alert").waitFor();
  s.failRead = true;
  await page.getByRole("button", { name: "查看当前名称" }).click();
  const exit = page.getByRole("button", { name: "已核对，退出编辑" });
  await exit.waitFor();
  assert.equal(await exit.isDisabled(), true);
  await page.getByRole("checkbox", { name: /已在课程资料中核对/ }).check();
  await exit.click();
  await page.waitForFunction(() => !window.protected);
  assert.equal(s.calls.length, 1);
  assert.equal(await page.evaluate(() => window.changed), undefined);
});
