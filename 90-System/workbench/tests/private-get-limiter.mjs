import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRIVATE_TODAY_GET_LIMIT,
  createPrivateGetLimiter,
  isLimitedPrivateGet,
  runLimited,
} from "../lib/private-get-limiter.ts";

function waitFor(check) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - start > 1000) return reject(new Error("timeout"));
      setTimeout(tick, 0);
    };
    tick();
  });
}

test("at most four private GETs run; throw and timeout still release the slot", async () => {
  const limiter = createPrivateGetLimiter(4);
  let concurrent = 0;
  let peak = 0;
  const gates = [];
  const hold = () =>
    runLimited(limiter, async () => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise((resolve) => gates.push(resolve));
      concurrent -= 1;
      return "ok";
    });
  const running = [hold(), hold(), hold(), hold()];
  const queued = hold();
  await waitFor(() => gates.length === 4 && limiter.waiting === 1);
  assert.equal(peak, 4);
  assert.equal(limiter.active, 4);
  const fifth = runLimited(limiter, async () => {
    throw new Error("sync-after-acquire");
  });
  const timedOut = runLimited(limiter, async () => {
    throw new Error("aborted");
  });
  await waitFor(() => limiter.waiting === 3);
  gates[0]();
  assert.equal(await running[0], "ok");
  await waitFor(() => gates.length === 5);
  gates[1]();
  gates[2]();
  gates[3]();
  await Promise.all(running.slice(1));
  await assert.rejects(fifth, /sync-after-acquire/);
  await assert.rejects(timedOut, /aborted/);
  gates[4]();
  assert.equal(await queued, "ok");
  assert.equal(limiter.active, 0);
  assert.equal(limiter.waiting, 0);
  assert.equal(await runLimited(limiter, async () => "next"), "next");
  assert.equal(limiter.active, 0);
});

test("today calendar GETs are not queued behind history", async () => {
  assert.equal(PRIVATE_TODAY_GET_LIMIT, 8);
  assert.equal(isLimitedPrivateGet("/api/local/v2/learning/history"), true);
  assert.equal(
    isLimitedPrivateGet("/api/local/v2/learning/task-deadlines"),
    false,
  );
  assert.equal(isLimitedPrivateGet("/api/local/v2/learning/calendar"), false);
  assert.equal(
    isLimitedPrivateGet("/api/local/v2/learning/calendar-provenance"),
    false,
  );
  assert.equal(isLimitedPrivateGet("/api/local/v2/me"), false);
  const limiter = createPrivateGetLimiter(PRIVATE_TODAY_GET_LIMIT);
  let concurrent = 0;
  let peak = 0;
  const gates = [];
  const hold = () =>
    runLimited(limiter, async () => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise((resolve) => gates.push(resolve));
      concurrent -= 1;
    });
  const running = Array.from({ length: 8 }, hold);
  await waitFor(() => gates.length === 8);
  assert.equal(peak, 8);
  for (const release of gates) release();
  await Promise.all(running);
});

test("runLimited releases when work throws before returning a promise", async () => {
  const limiter = createPrivateGetLimiter(1);
  await limiter.acquire();
  const waiter = runLimited(limiter, async () => "served");
  assert.equal(limiter.waiting, 1);
  limiter.release();
  assert.equal(await waiter, "served");
  await assert.rejects(
    runLimited(limiter, () => {
      throw new Error("sync");
    }),
    /sync/,
  );
  assert.equal(limiter.active, 0);
});

test("free capacity notifies once, after queued foreground reads, and can be cancelled", async () => {
  const limiter = createPrivateGetLimiter(3);
  await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);
  const queued = limiter.acquire();
  let wakes = 0;
  limiter.onReleaseBelow(2, () => wakes++);
  limiter.release();
  await queued;
  assert.equal(limiter.active, 3);
  limiter.release();
  await Promise.resolve();
  assert.equal(wakes, 0);
  const stop = limiter.onReleaseBelow(2, () =>
    assert.fail("cancelled observer fired"),
  );
  limiter.release();
  stop();
  await Promise.resolve();
  assert.equal(wakes, 1);
  limiter.release();
  await Promise.resolve();
  assert.equal(wakes, 1);
  await limiter.acquire();
  const cancel = limiter.onReleaseBelow(1, () =>
    assert.fail("active navigation must win"),
  );
  cancel();
  limiter.release();
  await Promise.resolve();
});
