// Built native Worker/auth/v2/D1/R2. Synthetic identities and local model only.
// Commit a real operation, drop only its browser ACK, then use public navigation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const executablePath = process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium";
async function navigate(page, name, presentation) {
  let link = page.getByRole("link", { name, exact: true }).first();
  if (!(await link.isVisible()))
    await page.getByRole("button", { name: "切换导航", exact: true }).click();
  await link.click();
  await page.waitForFunction(
    (value) =>
      document.querySelector(".stage2-workspace")?.dataset.presentation ===
      value,
    presentation,
  );
  // The mobile drawer closes after its animation, later than the URL/render.
  await page.locator('[data-mobile="true"]').waitFor({ state: "detached" });
}
async function roundTrip(page, retry) {
  await navigate(page, "今天", "home");
  assert.equal(
    await retry.count(),
    0,
    "pending controls are concealed on Today",
  );
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.equal(
    await page.evaluate(() =>
      Boolean(document.activeElement?.closest("[hidden]")),
    ),
    false,
    "concealed material controls do not take focus",
  );
  await navigate(page, "课程与资料", "courses");
  await retry.waitFor();
}
async function dropFirstAck(page, path) {
  const requests = [];
  await page.route("**" + path, async (route) => {
    requests.push(JSON.parse(route.request().postData()));
    const response = await route.fetch();
    assert.equal(response.status(), 200, await response.text());
    const body = await response.json();
    assert.equal(
      body.receipt?.operationId ?? body.operationId,
      requests.at(-1).operationId,
    );
    if (requests.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  return requests;
}

for (const width of [1440, 390]) {
  test(
    `native pending material operations survive route changes at ${width}px`,
    { timeout: 120000 },
    async (t) => {
      const f = await startNativeFixture({
        usernames: ["provest"],
        ownerUsername: "provest",
      });
      t.after(() => f.close());
      const browser = await chromium.launch({
        executablePath,
        args: ["--no-sandbox"],
      });
      t.after(() => browser.close());
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
      });
      const external = [],
        errors = [],
        dialogs = [];
      await context.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === f.url)
          return route.continue();
        external.push(route.request().url());
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("dialog", async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.accept();
      });
      await f.login(page, "provest");
      const source = await f.seedLearning(context);
      await page.goto(f.url + "/courses");
      await page.locator(".material-library-scope select").selectOption("all");
      const search = page.getByRole("searchbox", {
        name: "搜索资料",
        exact: true,
      });
      await search.fill(source.filename.slice(0, 20));
      await page.getByLabel("选择" + source.filename, { exact: true }).check();
      const withdrawals = await dropFirstAck(
        page,
        "/api/local/v2/materials/withdraw",
      );
      await page
        .getByRole("button", { name: "批量移入回收站", exact: true })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "确认移入回收站" })
        .click();
      const retry = page.getByRole("button", {
        name: "继续核对原批量操作",
        exact: true,
      });
      await retry.waitFor();
      const consentCount = dialogs.length;
      await roundTrip(page, retry);
      for (const [route, presentation] of [
        ["处理队列", "processing"],
        ["掌握情况", "processing"],
        ["回忆练习", "practice"],
      ]) {
        await navigate(page, route, presentation);
        assert.equal(await retry.count(), 0);
        await navigate(page, "课程与资料", "courses");
        await retry.waitFor();
      }
      assert.equal(await search.inputValue(), source.filename.slice(0, 20));
      assert.equal(
        await page.locator(".material-library-scope select").inputValue(),
        "all",
      );
      assert.equal(
        dialogs.length,
        consentCount,
        "retained navigation needs no discard prompt",
      );
      assert.equal(withdrawals.length, 1, "navigation never resends a write");
      await retry.click();
      await retry.waitFor({ state: "detached" });
      assert.equal(withdrawals.length, 2);
      assert.deepEqual(
        withdrawals[1],
        withdrawals[0],
        "withdraw retry keeps its exact operation/body",
      );
      await search.fill("");
      await page.getByText("资料回收站", { exact: true }).click();
      const trash = page.getByRole("region", {
        name: "本人材料撤回与回收站",
        exact: true,
      });
      await trash
        .getByRole("button", { name: "编辑资料名称", exact: true })
        .click();
      const name = trash.getByRole("textbox", {
        name: "资料显示名称",
        exact: true,
      });
      const renamed = "Synthetic retained name " + width;
      await name.fill(renamed);
      // Unsent name draft remains the same editor, without a focus steal.
      await roundTrip(page, name);
      assert.equal(await name.inputValue(), renamed);
      const renames = await dropFirstAck(page, "/api/local/v2/materials/name");
      await trash
        .getByRole("button", { name: "保存名称", exact: true })
        .click();
      const renameRetry = trash.getByRole("button", {
        name: "核对并重试本次保存",
        exact: true,
      });
      await renameRetry.waitFor();
      await page
        .getByText("保存结果尚未核对。输入已保留，请重试同一次保存。", {
          exact: true,
        })
        .waitFor();
      await roundTrip(page, renameRetry);
      assert.equal(await name.inputValue(), renamed);
      assert.equal(renames.length, 1, "navigation never resends a rename");
      await renameRetry.click();
      await renameRetry.waitFor({ state: "detached" });
      assert.equal(renames.length, 2);
      assert.deepEqual(
        renames[1],
        renames[0],
        "rename retry keeps draft and exact operation/body",
      );
      const restores = await dropFirstAck(
        page,
        "/api/local/v2/materials/restore",
      );
      await trash.getByLabel("选择" + renamed, { exact: true }).check();
      await trash
        .getByRole("button", { name: "批量恢复", exact: true })
        .click();
      await retry.waitFor();
      await roundTrip(page, retry);
      assert.equal(restores.length, 1, "navigation never resends a restore");
      await retry.click();
      await retry.waitFor({ state: "detached" });
      assert.equal(restores.length, 2);
      assert.deepEqual(
        restores[1],
        restores[0],
        "restore retry keeps its exact operation/body",
      );
      await page.getByRole("button", { name: renamed, exact: true }).waitFor();
      assert.equal(
        dialogs.length,
        2,
        "only explicit withdraw/restore ask for consent",
      );
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      console.log(
        JSON.stringify({
          width,
          withdrawals,
          renames,
          restores,
          dialogs: dialogs.length,
          external,
          errors,
        }),
      );
    },
  );
}

test(
  "identity end clears pending material work and late ACK cannot bind next account",
  { timeout: 120000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "fixture_peer"],
      ownerUsername: "provest",
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath,
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("dialog", (dialog) => dialog.accept());
    await f.login(page, "provest");
    const source = await f.seedLearning(context);
    await page.goto(f.url + "/courses");
    await page.locator(".material-library-scope select").selectOption("all");
    await page.getByLabel("选择" + source.filename, { exact: true }).check();
    let release, committed;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const serverCommitted = new Promise((resolve) => {
      committed = resolve;
    });
    let posts = 0;
    await page.route("**/api/local/v2/materials/withdraw", async (route) => {
      posts++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      committed();
      await held;
      await route.fulfill({ response }).catch(() => {}); // Old document may already be gone.
    });
    t.after(() => release());
    await page
      .getByRole("button", { name: "批量移入回收站", exact: true })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "确认移入回收站" })
      .click();
    await serverCommitted;
    await navigate(page, "今天", "home");
    const other = await context.newPage();
    await f.login(other, "fixture_peer");
    // A session notification only discards authority; /auth/me re-verifies the next identity.
    await other.evaluate(() => {
      const channel = new BroadcastChannel("unnc-workbench-session-v1");
      channel.postMessage({ type: "session-ended" });
      channel.close();
    });
    await page.waitForURL(/\/auth\/login/);
    await f.login(page, "fixture_peer");
    release();
    await page.goto(f.url + "/courses");
    await page.locator(".material-library-scope select").selectOption("all");
    assert.equal(
      await page
        .getByRole("button", { name: "继续核对原批量操作", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "核对并重试本次保存", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page.getByText(source.filename, { exact: true }).count(),
      0,
    );
    assert.equal(posts, 1, "identity end never resends a pending write");
    await f.login(page, "provest");
    await page.goto(f.url + "/courses");
    await page.locator(".material-library-scope select").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "继续核对原批量操作", exact: true })
        .count(),
      0,
      "even the original account starts a new operation lifetime",
    );
  },
);

test(
  "hidden or returned batch preflight cannot ask for consent or admit a write",
  { timeout: 120000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest"],
      ownerUsername: "provest",
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath,
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const dialogs = [],
      posts = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/materials\/(withdraw|restore)$/.test(new URL(request.url()).pathname)
      )
        posts.push(request.url());
    });
    await f.login(page, "provest");
    for (const action of ["withdraw", "restore"]) {
      const source = await f.seedLearning(context);
      if (action === "restore") {
        const response = await f.api(
          context,
          "/api/local/v2/materials/lifecycle?materialVersionId=" +
            source.materialVersionId,
        );
        assert.equal(response.status(), 200);
        const { lifecycle: view } = await response.json();
        const withdrawn = await f.api(
          context,
          "/api/local/v2/materials/withdraw",
          {
            operationId: crypto.randomUUID(),
            materialVersionId: source.materialVersionId,
            expectedRevision: view.revision,
          },
        );
        assert.equal(withdrawn.status(), 200, await withdrawn.text());
      }
      for (const quickReturn of [false, true]) {
        await page.goto(f.url + "/courses");
        await page
          .locator(".material-library-scope select")
          .selectOption("all");
        if (action === "restore")
          await page.getByText("资料回收站", { exact: true }).click();
        const owner =
          action === "restore"
            ? page.getByRole("region", {
                name: "本人材料撤回与回收站",
                exact: true,
              })
            : page.locator("#owned-material-library");
        await owner
          .getByLabel("选择" + source.filename, { exact: true })
          .check();
        let release, observed;
        const held = new Promise((resolve) => {
          release = resolve;
        });
        const reached = new Promise((resolve) => {
          observed = resolve;
        });
        let heldOnce = false;
        const pattern =
          "**/api/local/v2/materials/lifecycle?materialVersionId=" +
          source.materialVersionId;
        await page.route(pattern, async (route) => {
          if (heldOnce) return route.continue();
          heldOnce = true;
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          observed();
          await held;
          await route.fulfill({ response });
        });
        await owner
          .getByRole("button", {
            name: action === "withdraw" ? "批量移入回收站" : "批量恢复",
            exact: true,
          })
          .click();
        await reached;
        await navigate(page, "今天", "home");
        if (quickReturn) await navigate(page, "课程与资料", "courses");
        release();
        await page.waitForFunction(() =>
          [...document.querySelectorAll(".material-batch-results")].every(
            (element) => element.getAttribute("aria-busy") === "false",
          ),
        );
        assert.equal(await page.getByRole("alertdialog").count(), 0);
        assert.deepEqual(
          dialogs,
          [],
          `${action}: stale preflight never opens a hidden or delayed confirmation`,
        );
        assert.deepEqual(
          posts,
          [],
          `${action}: navigation cancels admission without a POST`,
        );
        if (!quickReturn) await navigate(page, "课程与资料", "courses");
        assert.equal(
          await owner
            .getByRole("button", { name: "继续核对原批量操作", exact: true })
            .count(),
          0,
        );
        await page.unroute(pattern);
      }
    }
  },
);
