import test from "node:test";
import assert from "node:assert/strict";
import {
  deployQuick,
  rangeBrowserPreparationFromEnv,
} from "../scripts/deploy-quick.mjs";

test("quick deployment retains the active version's assets and checks the homepage", async () => {
  const calls = [];
  const previous = { id: "old" };
  const result = await deployQuick({
    sha: "a".repeat(40),
    assertReleaseReady: async () => {},
    lock: async (action) => {
      calls.push(action);
      return { held: true };
    },
    migrate: async (args) => {
      assert.deepEqual(args.slice(0, 5), [
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
      ]);
      calls.push("migrate");
    },
    active: async () => {
      calls.push("active");
      return previous;
    },
    upload: async (input) => {
      assert.equal(input.active, previous);
      calls.push("upload");
      return "new";
    },
    select: async (id) => {
      assert.equal(id, "new");
      calls.push("select");
    },
    request: async (url) => {
      assert.equal(url, "https://unncstudy.online/");
      calls.push("homepage");
      return { status: 200 };
    },
  });
  assert.deepEqual(calls, [
    "acquire",
    "assert",
    "migrate",
    "assert",
    "active",
    "upload",
    "assert",
    "select",
    "homepage",
    "release",
  ]);
  assert.deepEqual(result, { version: "new", homepageStatus: 200 });
});

test("a failed homepage check reports failure and releases the lease", async () => {
  const calls = [];
  await assert.rejects(
    deployQuick({
      sha: "a".repeat(40),
      assertReleaseReady: async () => {},
      lock: async (action) => {
        calls.push(action);
        return { held: true };
      },
      migrate: async () => {},
      active: async () => ({}),
      upload: async () => "new",
      select: async () => {},
      request: async () => ({ status: 503 }),
    }),
    /HTTP 503/,
  );
  assert.equal(calls.at(-1), "release");
});

test("a failed migration does not deploy and releases the lease", async () => {
  const calls = [];
  await assert.rejects(
    deployQuick({
      sha: "a".repeat(40),
      assertReleaseReady: async () => {},
      lock: async (action) => {
        calls.push(action);
        return { held: true };
      },
      migrate: async () => {
        throw new Error("migration failed");
      },
      active: async () => {
        calls.push("active");
      },
    }),
    /migration failed/,
  );
  assert.deepEqual(calls, ["acquire", "assert", "release"]);
});

test("unfinished large provisioning blocks migrations and normal deployment", async () => {
  const calls = [];
  await assert.rejects(
    deployQuick({
      sha: "a".repeat(40),
      lock: async (action) => {
        calls.push(action);
        return { held: true };
      },
      assertReleaseReady: async () => {
        throw Error("Unfinished large release");
      },
      migrate: async () => calls.push("migrate"),
      select: async () => calls.push("select"),
    }),
    /Unfinished large release/,
  );
  assert.deepEqual(calls, ["acquire", "release"]);
});

test("explicit range browser preparation is passed to retained upload without enabling it", async () => {
  let seen;
  await deployQuick({
    sha: "a".repeat(40),
    prepareRangeBrowser: true,
    assertReleaseReady: async () => {},
    lock: async () => ({ held: true }),
    migrate: async () => {},
    active: async () => ({ id: "synthetic" }),
    upload: async (input) => {
      seen = input;
      return "new";
    },
    select: async () => {},
    request: async () => ({ status: 200 }),
  });
  assert.equal(seen.prepareRangeBrowser, true);
});

test("workflow browser preparation is explicit and defaults closed", () => {
  assert.equal(rangeBrowserPreparationFromEnv({}), false);
  assert.equal(
    rangeBrowserPreparationFromEnv({ UNNC_PREPARE_RANGE_BROWSER: "false" }),
    false,
  );
  assert.equal(
    rangeBrowserPreparationFromEnv({ UNNC_PREPARE_RANGE_BROWSER: "true" }),
    true,
  );
  assert.throws(
    () => rangeBrowserPreparationFromEnv({ UNNC_PREPARE_RANGE_BROWSER: "yes" }),
    /Invalid/,
  );
});
