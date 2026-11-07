import test from "node:test";
import assert from "node:assert/strict";
import {
  deployQuick,
  rangeBrowserPreparationFromEnv,
  allowLiveUnverifiedFromEnv,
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

test("unverified live release requires matching active version before migration and keeps the checkpoint", async () => {
  const { assertNoUnfinishedLargeRelease } =
    await import("../scripts/large-release-interlock.mjs");
  const record = JSON.stringify({
    phase: "activation-live-unverified",
    sourceSha: "a".repeat(40),
    activationRunId: "123",
    activationVersionId: "11111111-1111-4111-8111-111111111111",
  });
  const calls = [];
  const query = async (sql) => {
    assert.match(sql, /^SELECT /);
    return { results: [{ payload: record }] };
  };
  const args = {
    sha: "b".repeat(40),
    allowLiveUnverified: true,
    assertReleaseReady: (options) =>
      assertNoUnfinishedLargeRelease({ ...options, query }),
    lock: async (action) => {
      calls.push(action);
      return { held: true };
    },
    active: async () => ({ id: "22222222-2222-4222-8222-222222222222" }),
    migrate: async () => calls.push("migrate"),
    upload: async () => calls.push("upload"),
  };
  await assert.rejects(deployQuick(args), /no longer active/);
  assert.deepEqual(calls, ["acquire", "assert", "release"]);
  calls.length = 0;
  let selected = false;
  const saved = [];
  await deployQuick({
    ...args,
    active: async () => ({
      id: selected ? "new" : "11111111-1111-4111-8111-111111111111",
    }),
    recordUnverifiedRelease: async (input) => {
      saved.push(input);
      return "intent";
    },
    upload: async () => {
      calls.push("upload");
      return "new";
    },
    select: async () => {
      selected = true;
      calls.push("select");
    },
    request: async () => ({ status: 200 }),
  });
  assert.equal(saved[0].checkpointPayload, record);
  assert.equal(saved[0].status, "selecting");
  assert.equal(saved[1].checkpointPayload, "intent");
  assert.equal(saved[1].status, "selected");
  assert.ok(calls.includes("migrate"));
  assert.ok(calls.includes("select"));
  assert.equal(JSON.parse(record).phase, "activation-live-unverified");
});

test("unverified release requires explicit boolean workflow input", () => {
  assert.equal(allowLiveUnverifiedFromEnv({}), false);
  assert.equal(
    allowLiveUnverifiedFromEnv({ UNNC_ALLOW_LIVE_UNVERIFIED: "false" }),
    false,
  );
  assert.equal(
    allowLiveUnverifiedFromEnv({ UNNC_ALLOW_LIVE_UNVERIFIED: "true" }),
    true,
  );
  assert.throws(
    () => allowLiveUnverifiedFromEnv({ UNNC_ALLOW_LIVE_UNVERIFIED: "yes" }),
    /Invalid/,
  );
});

test("interrupted unverified selection is reconciled only if the recorded target carries traffic", async () => {
  const selection = {
    status: "selecting",
    previousVersionId: "11111111-1111-4111-8111-111111111111",
    versionId: "22222222-2222-4222-8222-222222222222",
    sourceSha: "b".repeat(40),
  };
  const actions = [];
  const options = {
    sha: selection.sourceSha,
    allowLiveUnverified: true,
    assertReleaseReady: async () => ({
      unverifiedVersionId: selection.previousVersionId,
      selection,
      checkpointPayload: "old",
    }),
    lock: async (action) => {
      actions.push(action);
      return { held: true };
    },
    active: async () => ({ id: selection.previousVersionId }),
    recordUnverifiedRelease: async (args) => {
      actions.push(args.status);
      return "confirmed";
    },
    migrate: async () => actions.push("migrate"),
    upload: async () => actions.push("upload"),
    select: async () => actions.push("select"),
    request: async () => ({ status: 200 }),
  };
  await assert.rejects(deployQuick(options), /outcome unconfirmed/);
  assert.deepEqual(actions, ["acquire", "assert", "release"]);
  actions.length = 0;
  const result = await deployQuick({
    ...options,
    active: async () => ({ id: selection.versionId }),
  });
  assert.deepEqual(result, {
    version: selection.versionId,
    homepageStatus: 200,
  });
  assert.deepEqual(actions, ["acquire", "assert", "selected", "release"]);
});
