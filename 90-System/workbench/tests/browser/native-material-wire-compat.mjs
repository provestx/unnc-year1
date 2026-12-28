// Own built Worker/auth/D1/R2; frozen c05 validators and both real client helpers.
// Synthetic provest/peer accounts and local model protocol only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "native legacy DTOs, uncertain confirmation replay and current material UI",
  { timeout: 180000 },
  async (t) => {
    const app = path.resolve(import.meta.dirname, "../..");
    const baseline =
      process.env.LEGACY_WORKBENCH ||
      path.resolve(app, "../../../unnc-c05-compat-audit/90-System/workbench");
    assert.equal(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: baseline,
        encoding: "utf8",
      }).trim(),
      "c05d67f5622c0f5bd8444d8bedd53e4c8b2333ed",
    );
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wire-compat-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const require = createRequire(path.join(app, "package.json"));
    const { build } = createRequire(require.resolve("wrangler/package.json"))(
      "esbuild",
    );
    async function compile(root, entry, name, extra = "") {
      const source = path.join(root, entry);
      const outfile = path.join(temp, name + ".mjs");
      await build({
        stdin: {
          contents: fs.readFileSync(source, "utf8") + extra,
          resolveDir: path.dirname(source),
          sourcefile: source,
          loader: "ts",
        },
        alias: { zod: require.resolve("zod") },
        bundle: true,
        platform: "node",
        format: "esm",
        outfile,
        logLevel: "silent",
      });
      return import(pathToFileURL(outfile));
    }
    const oldClient = await compile(
      baseline,
      "lib/intake/client.ts",
      "old-client",
      "\nexport { confirmationReceiptSchema };\n",
    );
    const oldMaterials = await compile(
      baseline,
      "lib/materials/display.ts",
      "old-materials",
    );
    const currentClient = await compile(
      app,
      "lib/intake/client.ts",
      "current-client",
      "\nexport { confirmationReceiptSchema };\n",
    );
    const currentMaterials = await compile(
      app,
      "lib/materials/display.ts",
      "current-materials",
    );
    const f = await startNativeFixture({
      usernames: ["provest", "wire_peer"],
      emptyAccounts: ["provest", "wire_peer"],
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const outside = [];
    const context = await browser.newContext();
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === f.url)
        return route.continue();
      outside.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const session = await f.login(page, "provest");
    const source = await f.seedLearning(context);
    const originalInput = {
      contractVersion: "unnc-stage2-v1",
      ...source.confirmationInput,
    };
    assert.equal(
      oldClient.confirmationReceiptSchema.safeParse(source.receipt).success,
      true,
    );
    assert.equal(source.receipt.contributor, null);

    const sends = [];
    let loseResponse = true;
    const fetcher = async (url, init) => {
      const headers = new Headers(init.headers);
      headers.set("Origin", f.url);
      sends.push({
        body: init.body,
        format: headers.get("X-Workbench-Material-Format"),
      });
      const response = await context.request.fetch(f.url + url, {
        method: init.method,
        headers: Object.fromEntries(headers),
        data: init.body,
      });
      const bytes = await response.body();
      if (loseResponse) {
        loseResponse = false;
        throw new Error(
          "Synthetic lost response after the actual server receipt",
        );
      }
      return new Response(bytes, {
        status: response.status(),
        headers: response.headers(),
      });
    };
    const options = {
      fetch: fetcher,
      csrfToken: session.csrfToken,
      accountId: session.account.id,
    };
    const old = oldClient.createIntakeClient(options);
    await assert.rejects(
      old.confirm(originalInput, source.receipt.uploadReceiptId),
      { code: "NETWORK_ERROR" },
    );
    const oldReplay = await old.confirm(
      originalInput,
      source.receipt.uploadReceiptId,
    );
    assert.deepEqual(oldReplay, source.receipt);
    assert.equal(sends[0].body, sends[1].body);
    assert.equal(sends[1].format, null);
    assert.deepEqual(JSON.parse(sends[1].body), originalInput);
    const current = currentClient.createIntakeClient(options);
    const currentReplay = await current.confirm(
      originalInput,
      source.receipt.uploadReceiptId,
    );
    assert.equal(sends[2].format, "personal-v1");
    assert.deepEqual(JSON.parse(sends[2].body), originalInput);
    const { contributor, ...personalReceipt } = oldReplay;
    assert.equal(contributor, null);
    assert.deepEqual(currentReplay, personalReceipt);
    assert.equal(
      currentClient.confirmationReceiptSchema.safeParse(currentReplay).success,
      true,
    );
    assert.equal(
      oldClient.confirmationReceiptSchema.safeParse(currentReplay).success,
      false,
    );
    assert.deepEqual(
      await current.confirm(originalInput, source.receipt.uploadReceiptId),
      currentReplay,
    );
    assert.deepEqual(
      await old.confirm(originalInput, source.receipt.uploadReceiptId),
      oldReplay,
    );

    const rename = await f.api(context, "/api/local/v2/materials/name", {
      operationId: crypto.randomUUID(),
      materialVersionId: source.materialVersionId,
      expectedRevision: null,
      displayName: "Synthetic private display name",
    });
    assert.equal(rename.status(), 200, await rename.text());
    const name = await rename.json();
    for (const headers of [
      {},
      { "X-Workbench-Material-Course": "1" },
      {
        "X-Workbench-Material-Course": "1",
        "X-Workbench-Material-Details": "1",
      },
      {
        "X-Workbench-Material-Course": "1",
        "X-Workbench-Material-Details": "1",
        "X-Workbench-Material-Format": "personal-v2",
      },
    ]) {
      const response = await f.api(
        context,
        "/api/local/v2/materials/mine",
        undefined,
        { headers },
      );
      assert.equal(response.status(), 200, await response.text());
      const list = (await response.json()).materials;
      assert.equal(
        oldMaterials.ownedMaterialSchema.array().max(1000).safeParse(list)
          .success,
        true,
      );
      assert.equal(list.length, 1);
      assert.equal(list[0].contributor, null);
      assert.equal("displayName" in list[0], false);
      assert.equal("nameRevision" in list[0], false);
      assert.equal(
        "courseId" in list[0],
        headers["X-Workbench-Material-Course"] === "1",
      );
      assert.equal(
        "originalId" in list[0],
        headers["X-Workbench-Material-Details"] === "1",
      );
    }
    const currentResponse = await f.api(
      context,
      "/api/local/v2/materials/mine",
      undefined,
      {
        headers: {
          "X-Workbench-Material-Course": "1",
          "X-Workbench-Material-Details": "1",
          "X-Workbench-Material-Format": "personal-v1",
        },
      },
    );
    assert.equal(currentResponse.status(), 200, await currentResponse.text());
    const currentList = (await currentResponse.json()).materials;
    assert.equal(
      currentMaterials.ownedMaterialSchema.array().safeParse(currentList)
        .success,
      true,
    );
    assert.equal(
      oldMaterials.ownedMaterialSchema.array().safeParse(currentList).success,
      false,
    );
    assert.equal(currentList[0].displayName, "Synthetic private display name");
    assert.equal(currentList[0].nameRevision, name.material.revision);
    assert.equal("contributor" in currentList[0], false);

    const uiReads = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/local/v2/materials/mine")
        uiReads.push(request);
    });
    await f.openLearning(page, source, { start: false });
    const picker = page.getByRole("combobox", {
      name: "练习资料",
      exact: true,
    });
    assert.equal(
      await picker
        .locator(`option[value="${source.materialVersionId}"]`)
        .textContent(),
      "Synthetic private display name",
    );
    assert.ok(uiReads.length > 0);
    for (const request of uiReads) {
      const headers = await request.allHeaders();
      assert.equal(headers["x-workbench-material-format"], "personal-v1");
      assert.equal(headers["x-workbench-material-details"], "1");
      assert.equal(headers["x-workbench-material-course"], "1");
      assert.equal(headers["x-workbench-read-scope"], "1");
    }

    const conflict = await f.api(context, "/api/local/v2/intake/confirm", {
      ...source.confirmationInput,
      classification: {
        ...source.confirmationInput.classification,
        title: "Changed same operation",
      },
    });
    assert.equal(conflict.status(), 409);
    assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
    const peer = await browser.newContext();
    const peerPage = await peer.newPage();
    await f.login(peerPage, "wire_peer");
    const peerList = await f.api(
      peer,
      "/api/local/v2/materials/mine",
      undefined,
      {
        headers: {
          "X-Workbench-Material-Details": "1",
          "X-Workbench-Material-Format": "personal-v1",
        },
      },
    );
    assert.deepEqual((await peerList.json()).materials, []);
    const denied = await f.api(
      peer,
      "/api/local/v2/materials/original?originalId=" +
        currentList[0].originalId,
    );
    assert.equal(denied.status(), 404);
    const wrongAccount = await f.api(
      peer,
      "/api/local/v2/intake/confirm",
      source.confirmationInput,
      { headers: { "X-Workbench-Material-Format": "personal-v1" } },
    );
    assert.equal(wrongAccount.status(), 404);
    assert.deepEqual(outside, []);
    console.log(
      "PASS frozen c05 schemas + real old/current helpers; exact uncertain replay; native current UI naming; conflict/account isolation",
    );
  },
);
