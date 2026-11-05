import test from "node:test";
import assert from "node:assert/strict";
import { verifyOwnerBrowserCandidateAcceptance } from "../scripts/range-owner-browser-acceptance.mjs";
import { productionOrigin } from "../scripts/release-backup.mjs";
const sha = "a".repeat(40),
  candidate = "11111111-1111-4111-8111-111111111111",
  active = "22222222-2222-4222-8222-222222222222",
  owner = "33333333-3333-4333-8333-333333333333",
  course = "44444444-4444-4444-8444-444444444444",
  operation = "55555555-5555-4555-8555-555555555555";
test("owner browser performs routed acceptance without exposing cookie or csrf to controller", async () => {
  const saved = {
    fetch: globalThis.fetch,
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
  };
  let element,
    routeHandler,
    routeChecks = 0,
    completions = 0,
    posted = 0;
  globalThis.window = globalThis;
  globalThis.location = { origin: productionOrigin };
  globalThis.document = {
    createElement: () => (element = { files: [], remove() {} }),
    body: { append() {} },
    getElementById: () => element,
  };
  globalThis.fetch = async (url, init = {}) => {
    if (url === "/auth/me")
      return Response.json({
        account: { id: owner, username: "provest", role: "user" },
        csrfToken: "SYNTHETIC_CSRF",
      });
    const parsed = new URL(url);
    let continued = false;
    await routeHandler({
      request: () => ({
        url: () => parsed.href,
        method: () => init.method ?? "GET",
      }),
      continue: async () => {
        continued = true;
      },
      abort: async () => {},
    });
    if (!continued) throw Error("blocked");
    if ((init.method ?? "GET") === "POST") posted++;
    return Response.json(
      { commit: sha },
      {
        headers: {
          "X-Workbench-Worker-Version": candidate,
          "X-Workbench-Commit": sha,
        },
      },
    );
  };
  const page = {
    url: () => productionOrigin + "/",
    evaluate: async (fn, arg) => fn(arg),
    route: async (_p, fn) => {
      routeHandler = fn;
    },
    unroute: async () => {
      routeHandler = null;
    },
    locator: () => ({
      setInputFiles: async () => {
        element.files = [{ size: 100_000_000 }];
      },
    }),
    addScriptTag: async () => {
      globalThis.UNNCRangeAcceptance = {
        async acceptRangeCandidate(input) {
          assert.equal(input.csrfToken, "SYNTHETIC_CSRF");
          await input.fetch("/api/local/v2/intake/large-part", {
            method: "POST",
          });
          return {
            uploadBytes: 100_000_000,
            archived: true,
            retrieved: true,
            intakeId: operation,
            materialVersionId: operation,
            originalSha256: "b".repeat(64),
          };
        },
      };
    },
    context: () => {
      throw Error("cookies must not be read");
    },
  };
  try {
    const result = await verifyOwnerBrowserCandidateAcceptance({
      page,
      sourceSha: sha,
      candidateVersionId: candidate,
      activeVersionId: active,
      leaseOwner: "release:123",
      runId: "123",
      courseId: course,
      assertLease: async () => {},
      makeRouteAssertion: () => async () => {
        routeChecks++;
      },
      registerOwner: async () => ({
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      unregisterOwner: async () => {},
      registerOperation: async () => operation,
      prepareAssets: async () => ({
        file: "/tmp/synthetic.pdf",
        script: "synthetic",
      }),
      complete: async (args) => {
        completions++;
        assert.equal(
          JSON.stringify(args.result).includes("SYNTHETIC_CSRF"),
          false,
        );
      },
    });
    assert.equal(result.actualCandidateVerified, true);
    assert.equal(posted, 1);
    assert.equal(routeChecks, 2);
    assert.equal(completions, 1);
  } finally {
    Object.assign(globalThis, saved);
    delete globalThis.UNNCRangeAcceptance;
  }
});
test("missing browser session fails before registration", async () => {
  let registered = false;
  const page = {
    url: () => productionOrigin + "/",
    evaluate: async () => ({ id: owner, username: "other", role: "user" }),
    route() {},
    unroute() {},
  };
  await assert.rejects(
    verifyOwnerBrowserCandidateAcceptance({
      page,
      courseId: course,
      assertLease: async () => {},
      registerOwner: async () => {
        registered = true;
      },
    }),
    /provest browser session/,
  );
  assert.equal(registered, false);
});

test("lost staged routing proof aborts the browser mutation without completing the receipt", async () => {
  let handler,
    evaluations = 0,
    checks = 0,
    aborted = false,
    completed = false;
  const page = {
    url: () => productionOrigin + "/",
    route: async (_pattern, fn) => {
      handler = fn;
    },
    unroute: async () => {},
    locator: () => ({ setInputFiles: async () => {} }),
    addScriptTag: async () => {},
    evaluate: async () => {
      evaluations++;
      if (evaluations === 1)
        return { id: owner, username: "provest", role: "user" };
      if (evaluations === 3) {
        await handler({
          request: () => ({
            url: () =>
              `${productionOrigin}/__range_candidate/v1/${candidate}/${sha}/api/local/v2/intake/large-part`,
            method: () => "POST",
          }),
          continue: async () => {
            throw Error("must not dispatch");
          },
          abort: async () => {
            aborted = true;
          },
        });
        throw Error("synthetic request aborted");
      }
    },
  };
  await assert.rejects(
    verifyOwnerBrowserCandidateAcceptance({
      page,
      sourceSha: sha,
      candidateVersionId: candidate,
      activeVersionId: active,
      leaseOwner: "release:123",
      runId: "123",
      courseId: course,
      assertLease: async () => {},
      makeRouteAssertion: () => async () => {
        if (++checks === 2) throw Error("staging changed");
      },
      registerOwner: async () => ({
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      unregisterOwner: async () => {},
      registerOperation: async () => operation,
      prepareAssets: async () => ({
        file: "/tmp/synthetic.pdf",
        script: "synthetic",
      }),
      complete: async () => {
        completed = true;
      },
    }),
  );
  assert.equal(aborted, true);
  assert.equal(completed, false);
});
