// Actual React/public auth/local D1; synthetic accounts, source and model only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
import { ALICE, BOB } from "../fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const sources = [
  "scripts/stage2-preview.mjs",
  "scripts/stage3-schema-plan.mjs",
  "tests/fixtures/stage2-api.mjs",
  "tests/fixtures/stage2-runtime-fixture.mjs",
  "tests/fixtures/stage3-runtime-fixture.mjs",
  "tests/fixtures/stage4-runtime-fixture.mjs",
  "tests/browser/stage4-lifecycle.mjs",
  "app/stage2-workspace.tsx",
  "app/materials/MaterialLifecyclePanel.tsx",
  "app/materials/material-preview.tsx",
  "app/admin/target-view.tsx",
  "app/admin/assignment-view.tsx",
  "app/admin/body-view.tsx",
  "cloud/accounts.ts",
  "cloud/access/legacy-owner.ts",
  "cloud/access/audit.ts",
  "cloud/materials/lifecycle.ts",
  "cloud/materials/service.ts",
  "cloud/stage2-router.ts",
  "cloud/stage2-runtime.ts",
  "lib/materials/lifecycle-client.ts",
  "lib/materials/lifecycle.ts",
  "lib/access/legacy-owner.ts",
  "lib/stage2-contracts.ts",
  "cloud/migrations/stage3-drafts/0010-owner-material-lifecycle.sql",
  "package-lock.json",
];
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  console.log(
    "STAGE4_BROWSER_PROVENANCE " +
      JSON.stringify({
        head: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        status: execFileSync("git", ["status", "--porcelain"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        node: process.version,
        chromium: browser.version(),
        runtime: "actual isolated Miniflare D1 + public auth + React",
        model: "synthetic; no paid calls",
        hashes: Object.fromEntries(
          sources.map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
      }),
  );
});
after(async () => browser?.close());

async function open(t) {
  const preview = await startStage2Preview({
    lifecycle: true,
    runtime: "D1",
    mode: "synthetic",
  });
  const contexts = [];
  const external = [];
  const errors = [];
  const responses = [];
  async function actor(name) {
    const context = await browser.newContext();
    contexts.push(context);
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== preview.origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("dialog", (dialog) =>
      /从本人资料中移除，并隐藏 \d+ 道关联练习题/.test(dialog.message())
        ? dialog.accept()
        : dialog.dismiss(),
    );
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      const pathname = new URL(response.url()).pathname;
      if (
        pathname.startsWith("/api/local/v2/materials/") ||
        pathname.startsWith("/api/local/v2/admin")
      )
        responses.push({
          pathname,
          status: response.status(),
          headers: response.headers(),
        });
    });
    await page.goto(preview.origin + "/demo/as?actor=" + name);
    await page
      .getByRole("heading", {
        name: "隔离预览 · " + (name === "bob" ? "⁺destinyRR₊" : "Provestx"),
        exact: true,
      })
      .waitFor();
    return { page, context };
  }
  t.after(async () => {
    for (const context of contexts) await context.close();
    await preview.close();
  });
  const alice = await actor("alice");
  return { preview, actor, contexts, external, errors, responses, ...alice };
}
const lifecycle = (page) =>
  page.getByRole("region", { name: "本人材料撤回与回收站", exact: true });
const original = (page) =>
  page.locator(
    '.material-preview a[href^="/api/local/v2/materials/original?originalId="]',
  );
async function api(page, pathname, body) {
  return page.evaluate(
    async ({ pathname, body }) => {
      const response = await fetch(pathname, {
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": window.__csrf,
              },
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                ...body,
              }),
            }),
      });
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        value: response.headers
          .get("Content-Type")
          ?.includes("application/json")
          ? await response.json()
          : null,
      };
    },
    { pathname, body },
  );
}
async function upload(page, title) {
  await page.locator("input[type=file]").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "核对整理草稿", exact: true })
    .waitFor({ timeout: 40000 });
  await page.getByRole("checkbox", { name: "保存待办 1" }).check();
  await page.getByLabel("待办标题", { exact: true }).fill(title);
  await page
    .getByRole("button", { name: "确认归档并添加 1 项待办", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "入库已确认", exact: true })
    .waitFor();
  await original(page).waitFor();
  assert.equal(await original(page).getAttribute("data-preferred"), "true");
  await page
    .getByRole("link", { name: /^净副本/ })
    .first()
    .waitFor();
  await page
    .getByRole("button", { name: "查看可靠初始题", exact: true })
    .click();
  await page.locator(".material-preview ol").waitFor();
  const originalHref = await original(page).getAttribute("href");
  const mine = await api(page, "/api/local/v2/materials/mine");
  assert.equal(mine.status, 200);
  assert.equal(mine.value.materials.length, 1);
  return {
    originalHref,
    originalId: new URL(originalHref, page.url()).searchParams.get(
      "originalId",
    ),
    materialVersionId: mine.value.materials[0].materialVersionId,
  };
}
async function mutation(view, action, button) {
  const { page } = view;
  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/local/v2/materials/" + action &&
      response.request().method() === "POST",
  );
  await button.click();
  const response = await responsePromise;
  assert.equal(response.status(), 200);
  // The component discards its fetch scope after a verified withdrawal. CDP
  // may then discard the response body; verify the immutable D1 commit instead.
  const input = JSON.parse(response.request().postData());
  const stored = await view.preview.fixture.DB.prepare(
    "SELECT receipt FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
  )
    .bind(ALICE, input.operationId)
    .first();
  assert.ok(stored);
  const receipt = JSON.parse(stored.receipt);
  assert.equal(receipt.action, action);
  assert.equal(receipt.operationId, input.operationId);
  assert.equal(receipt.material.materialVersionId, input.materialVersionId);
  // Public lifecycle hash binds the trusted owner/action and sorted request.
  const hashedRequest = {
    action,
    input: {
      expectedRevision: input.expectedRevision,
      materialVersionId: input.materialVersionId,
      operationId: input.operationId,
    },
    ownerId: ALICE,
  };
  assert.equal(
    receipt.requestHash,
    createHash("sha256").update(JSON.stringify(hashedRequest)).digest("hex"),
  );
  return receipt;
}
async function invariant(view) {
  assert.deepEqual(view.external, []);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.preview.failures, []);
  assert.ok(view.responses.length > 0);
  for (const response of view.responses) {
    assert.match(
      response.headers["cache-control"],
      /private.*no-store/,
      response.pathname,
    );
    assert.match(response.headers.vary, /Cookie/i, response.pathname);
  }
  for (const context of view.contexts) {
    for (const page of context.pages())
      assert.deepEqual(
        await page.evaluate(async () => ({
          local: Object.entries(localStorage),
          session: Object.entries(sessionStorage),
          databases: (await indexedDB.databases()).map(
            (database) => database.name,
          ),
        })),
        { local: [], session: [], databases: [] },
      );
  }
  assert.equal(view.preview.fixture.sendCount, 0);
}

test(
  "D1 browser: case-insensitive Provest form login reaches legacy owner UI, appoints/dismisses a UUID target and audits an original read",
  { timeout: 150000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page, "SYNTHETIC_OWNER_AUDIT_TASK");
    await view.page
      .getByRole("link", { name: "登录合成 Provest", exact: true })
      .click();
    await view.page
      .getByRole("heading", { name: "登录学习工作台", exact: true })
      .waitFor();
    await view.page.getByLabel("用户名", { exact: true }).fill("ProVest");
    await view.page
      .getByLabel("密码", { exact: true })
      .fill(view.preview.fixture.passwords.owner);
    const loginResponse = view.page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/auth/login" &&
        response.request().method() === "POST",
    );
    await view.page
      .getByRole("button", { name: "进入工作台", exact: true })
      .click();
    assert.equal((await loginResponse).status(), 303);
    await view.page
      .getByRole("heading", { name: "隔离预览 · Provest", exact: true })
      .waitFor();
    const me = await api(view.page, "/api/local/v2/me");
    assert.equal(me.value.kind, "legacy_admin");
    assert.equal(me.value.role, "platform_owner");
    assert.equal(me.value.accountId, null);
    assert.equal(me.value.dataOwner, "legacy:admin");
    assert.deepEqual([...me.value.capabilities].sort(), [
      "business:body:read",
      "business:manage",
      "platform:admins:assign",
    ]);
    await view.page
      .getByRole("region", { name: "平台主人管理", exact: true })
      .waitFor();
    assert.equal(await view.page.locator("input[type=file]").count(), 0);
    assert.equal(
      await view.page
        .getByRole("region", { name: "本人已上传课件", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await view.page
        .getByRole("region", { name: "我的私人练习", exact: true })
        .count(),
      0,
    );
    const target = view.page.getByRole("region", {
      name: "管理员账号查询",
      exact: true,
    });
    await target.getByLabel("完整用户名", { exact: true }).fill("provestx");
    await target.getByRole("button", { name: "查询账号", exact: true }).click();
    await target.getByText(ALICE, { exact: true }).waitFor();
    await target.getByLabel("完整用户名", { exact: true }).fill("destinyrr");
    await target.getByRole("button", { name: "查询账号", exact: true }).click();
    await target.getByText(BOB, { exact: true }).waitFor();
    for (const [action, administrator] of [
      ["appoint", true],
      ["dismiss", false],
    ]) {
      await target.getByLabel("任免动作", { exact: true }).selectOption(action);
      await target.getByRole("checkbox").check();
      const assignment = view.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/local/v2/admins/assign" &&
          response.request().method() === "POST",
      );
      await target
        .getByRole("button", { name: "确认任免", exact: true })
        .click();
      const response = await assignment;
      assert.equal(response.status(), 200);
      const receipt = await response.json();
      assert.equal(receipt.targetAccountId, BOB);
      assert.equal(receipt.administrator, administrator);
      const input = JSON.parse(response.request().postData());
      const canonical = Object.fromEntries(
        Object.keys(input)
          .sort()
          .map((key) => [key, input[key]]),
      );
      assert.equal(
        receipt.requestHash,
        createHash("sha256").update(JSON.stringify(canonical)).digest("hex"),
      );
      const current = await api(
        view.page,
        "/api/local/v2/admins/target?username=destinyrr",
      );
      assert.equal(
        current.value.target.role,
        administrator ? "administrator" : "user",
      );
    }
    const body = view.page.getByRole("region", {
      name: "管理正文读取",
      exact: true,
    });
    await body
      .getByLabel("正文类型", { exact: true })
      .selectOption("material_original");
    await body
      .getByLabel("资源 ID（UUID）", { exact: true })
      .fill(material.originalId);
    await body
      .getByLabel("读取用途", { exact: true })
      .selectOption("integrity_review");
    await body.getByRole("checkbox").check();
    await body
      .getByRole("button", { name: "确认并读取一次", exact: true })
      .click();
    await body
      .getByRole("link", { name: "下载本次读取的 PDF", exact: true })
      .waitFor();
    const audit = await view.preview.fixture.DB.prepare(
      "SELECT actor_subject,action,phase,target_owner,target_kind,target_id,purpose FROM legacy_owner_audit WHERE action='body_read' AND target_id=? ORDER BY phase",
    )
      .bind(material.originalId)
      .all();
    assert.deepEqual(
      audit.results.map((row) => row.phase),
      ["approved", "succeeded"],
    );
    for (const row of audit.results) {
      assert.equal(row.actor_subject, "legacy:admin");
      assert.equal(row.target_owner, ALICE);
      assert.equal(row.target_kind, "material_original");
      assert.equal(row.purpose, "integrity_review");
    }
    assert.equal(
      (
        await view.preview.fixture.DB.prepare(
          "SELECT count(*) n FROM legacy_owner_audit WHERE action='administrator_assignment' AND target_id=? AND phase='succeeded'",
        )
          .bind(BOB)
          .first()
      ).n,
      2,
    );
    await invariant(view);
  },
);

test(
  "D1 browser: Alice withdraws and reloads 30-day trash, restores the same private original while Bob keeps exact-version access",
  { timeout: 150000 },
  async (t) => {
    const view = await open(t);
    const alice = await upload(view.page, "SYNTHETIC_ALICE_WITHDRAW_TASK");
    const bobView = await view.actor("bob");
    const bob = await upload(bobView.page, "SYNTHETIC_BOB_REFERENCE_TASK");
    assert.equal(bob.materialVersionId, alice.materialVersionId);
    assert.notEqual(bob.originalHref, alice.originalHref);
    await mutation(
      view,
      "withdraw",
      lifecycle(view.page).getByRole("button", {
        name: "删除此资料",
        exact: true,
      }),
    );
    await lifecycle(view.page)
      .getByRole("button", { name: "恢复到本人资料", exact: true })
      .waitFor();
    await view.page
      .getByRole("region", { name: "本人已上传课件", exact: true })
      .waitFor({ state: "hidden" });
    assert.equal(await original(view.page).count(), 0);
    assert.equal(
      await view.page
        .getByRole("region", { name: "本人已上传课件", exact: true })
        .count(),
      0,
    );
    assert.equal((await api(view.page, alice.originalHref)).status, 404);
    const withdrawn = await api(
      view.page,
      "/api/local/v2/materials/lifecycle?materialVersionId=" +
        alice.materialVersionId,
    );
    assert.equal(withdrawn.value.lifecycle.state, "withdrawn");
    assert.equal(withdrawn.value.lifecycle.sharedMaterial, "retain");
    assert.equal(
      Date.parse(withdrawn.value.lifecycle.retentionUntil) -
        Date.parse(withdrawn.value.lifecycle.withdrawnAt),
      30 * 86400000,
    );
    const bobEligibility = await api(
      bobView.page,
      "/api/local/v2/materials/eligibility",
      { materialVersionId: bob.materialVersionId },
    );
    assert.equal(bobEligibility.value.eligible, true);
    assert.equal(
      (
        await api(
          bobView.page,
          "/api/local/v2/materials/clean-page?materialVersionId=" +
            bob.materialVersionId +
            "&page=1",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await api(
          bobView.page,
          "/api/local/v2/materials/initial-questions?materialVersionId=" +
            bob.materialVersionId,
        )
      ).status,
      200,
    );
    assert.equal((await api(bobView.page, bob.originalHref)).status, 200);
    assert.equal((await api(bobView.page, alice.originalHref)).status, 404);
    await view.page.reload();
    await lifecycle(view.page)
      .getByRole("button", { name: "恢复到本人资料", exact: true })
      .waitFor();
    assert.equal(
      await view.page
        .getByRole("region", { name: "本人已上传课件", exact: true })
        .count(),
      0,
    );
    await mutation(
      view,
      "restore",
      lifecycle(view.page).getByRole("button", {
        name: "恢复到本人资料",
        exact: true,
      }),
    );
    await view.page
      .getByRole("region", { name: "本人已上传课件", exact: true })
      .getByRole("button", { name: "synthetic.pdf", exact: true })
      .click();
    await original(view.page).waitFor();
    assert.equal(
      await original(view.page).getAttribute("href"),
      alice.originalHref,
    );
    assert.equal(
      await original(view.page).getAttribute("data-preferred"),
      "true",
    );
    assert.equal((await api(view.page, alice.originalHref)).status, 200);
    const restored = await api(
      view.page,
      "/api/local/v2/materials/eligibility",
      { materialVersionId: alice.materialVersionId },
    );
    assert.equal(restored.value.eligible, true);
    await view.page
      .getByRole("button", { name: "查看可靠初始题", exact: true })
      .click();
    await view.page.locator(".material-preview ol").waitFor();
    assert.equal(
      (
        await api(bobView.page, "/api/local/v2/materials/eligibility", {
          materialVersionId: bob.materialVersionId,
        })
      ).value.eligible,
      true,
    );
    await invariant(view);
  },
);

test(
  "D1 browser: lost committed withdraw reply locks material actions and retries the identical operation once",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const material = await upload(view.page, "SYNTHETIC_WITHDRAW_RETRY_TASK");
    const bodies = [];
    let committed;
    let drop = true;
    await view.context.route(
      "**/api/local/v2/materials/withdraw",
      async (route) => {
        bodies.push(route.request().postData());
        if (drop) {
          drop = false;
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          committed = await response.json();
          return route.abort("failed");
        }
        return route.continue();
      },
    );
    await lifecycle(view.page)
      .getByRole("button", { name: "删除此资料", exact: true })
      .click();
    await lifecycle(view.page)
      .getByRole("button", { name: "继续核对原材料操作", exact: true })
      .waitFor();
    assert.equal(
      await lifecycle(view.page)
        .getByRole("button", { name: "删除此资料", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await lifecycle(view.page)
        .getByRole("button", { name: "刷新本人回收站", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal((await api(view.page, material.originalHref)).status, 404);
    await lifecycle(view.page)
      .getByRole("button", { name: "继续核对原材料操作", exact: true })
      .click();
    await lifecycle(view.page)
      .getByRole("button", { name: "恢复到本人资料", exact: true })
      .waitFor();
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0], bodies[1]);
    assert.equal(JSON.parse(bodies[0]).operationId, committed.operationId);
    assert.equal(
      (
        await view.preview.fixture.DB.prepare(
          "SELECT count(*) n FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=? AND route='withdraw'",
        )
          .bind(ALICE, committed.operationId)
          .first()
      ).n,
      1,
    );
    assert.equal(await original(view.page).count(), 0);
    assert.equal(
      (await api(view.page, "/api/local/v2/materials/trash")).value.materials
        .length,
      1,
    );
    await invariant(view);
  },
);
