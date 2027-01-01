import test from "node:test";
import { verifySiteOrigins } from "../scripts/verify-study-origins.mjs";
import assert from "node:assert/strict";
import {
  deployQuick,
  rangeBrowserPreparationFromEnv,
} from "../scripts/deploy-quick.mjs";

const publicResponse = (commit) =>
  Response.json({ commit }, { headers: { "x-workbench-commit": commit } });

test("dual-origin verification rejects redirects, different builds and stale version headers", async () => {
  const sha = "a".repeat(40);
  const other = "b".repeat(40);
  await assert.rejects(
    verifySiteOrigins(async (url) =>
      url === "https://unncstudy.online/"
        ? new Response(null, { status: 302 })
        : publicResponse(sha),
    ),
    /HTTP 302/,
  );
  await assert.rejects(
    verifySiteOrigins(async (url) =>
      publicResponse(url.startsWith("https://salistudy.com/") ? sha : other),
    ),
    /identity mismatch/,
  );
  await assert.rejects(
    verifySiteOrigins(async () => publicResponse(other), sha),
    /identity mismatch/,
  );
  await assert.rejects(
    verifySiteOrigins(async () => Response.json({ commit: sha })),
    /identity mismatch/,
  );
  assert.equal(await verifySiteOrigins(async () => publicResponse(sha)), 200);
});

test("a new redirect at either legacy site blocks release, including one to the primary site", async () => {
  for (const domain of ["unncstudy.online", "an.unncstudy.online"]) {
    for (const path of ["/", "/api/public/app-version"]) {
      await assert.rejects(
        verifySiteOrigins(async (url, options) => {
          assert.equal(options.redirect, "manual");
          assert.equal(options.credentials, "omit");
          return url === "https://" + domain + path
            ? Response.redirect("https://salistudy.com" + path, 307)
            : publicResponse("a".repeat(40));
        }),
        /HTTP 307|Version unavailable/,
      );
    }
  }
});
test("only anonymous reads repeat while the new version propagates", async () => {
  const sha = "a".repeat(40);
  let reads = 0;
  assert.equal(
    await verifySiteOrigins(async (_url, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.method, "GET");
      return publicResponse(++reads <= 2 ? "b".repeat(40) : sha);
    }, sha),
    200,
  );
  assert.equal(reads, 8);
});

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
    request: async (url, options) => {
      assert.equal(options.redirect, "manual");
      assert.equal(options.credentials, "omit");
      calls.push(url);
      return publicResponse("a".repeat(40));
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
    "https://salistudy.com/",
    "https://salistudy.com/api/public/app-version",
    "https://unncstudy.online/",
    "https://unncstudy.online/api/public/app-version",
    "https://an.unncstudy.online/",
    "https://an.unncstudy.online/api/public/app-version",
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
    request: async () => publicResponse("a".repeat(40)),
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
    request: async () => publicResponse("b".repeat(40)),
  });
  assert.equal(saved[0].checkpointPayload, record);
  assert.equal(saved[0].status, "selecting");
  assert.equal(saved[1].checkpointPayload, "intent");
  assert.equal(saved[1].status, "selected");
  assert.ok(calls.includes("migrate"));
  assert.ok(calls.includes("select"));
  assert.equal(JSON.parse(record).phase, "activation-live-unverified");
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
    request: async () => publicResponse("b".repeat(40)),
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

test("only the configured apex 302 adds a separately verified page origin", async () => {
  const apex = "https://salistudy.com/";
  const page = "https://sal.salistudy.com/";
  const sha = "a".repeat(40);
  const version = "api/public/app-version";
  const reads = new Set();
  const fixture = async (url, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    reads.add(url);
    return url === apex ? Response.redirect(page, 302) : publicResponse(sha);
  };
  assert.equal(await verifySiteOrigins(fixture), 200);
  assert.equal(reads.size, 8);
  for (const url of [apex, apex + version, page, page + version])
    assert.ok(reads.has(url));
  for (const [target, response] of [
    [apex, Response.redirect(page + "unexpected", 302)],
    [apex, Response.redirect("https://sal.salistudy.com.example.org/", 302)],
    [apex, Response.redirect(page, 301)],
    [apex + version, Response.redirect(page + version, 302)],
    [page, Response.redirect(apex, 302)],
    [page, publicResponse("b".repeat(40))],
    [page + version, publicResponse("b".repeat(40))],
    [page + version, Response.redirect(apex + version, 302)],
  ]) {
    await assert.rejects(
      verifySiteOrigins((url, options) =>
        url === target ? response : fixture(url, options),
      ),
      /HTTP 30[12]|Version unavailable|identity mismatch/,
    );
  }
});
