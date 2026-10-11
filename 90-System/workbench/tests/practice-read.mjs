import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readPracticeSession } from "../lib/practice-read.mjs";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const timeoutError = {
  name: "PracticeReadTimeoutError",
  message: "完整练习读取超时，已保留当前回答。请重新读取练习。",
};
const testOptions = { timeout: 1_000 };

function deferred() {
  let resolve, reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function streamedJson() {
  let streamController;
  const stream = new ReadableStream({
    start(controller) {
      streamController = controller;
    },
  });
  return {
    response: new Response(stream, {
      headers: { "content-type": "application/json" },
    }),
    finish(value) {
      streamController.enqueue(new TextEncoder().encode(JSON.stringify(value)));
      streamController.close();
    },
  };
}

function assertNoAbortListeners(controller) {
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
}

async function assertReadTimeout(pending, controller) {
  await assert.rejects(pending, timeoutError);
  assert.equal(controller.signal.aborted, true);
  assertNoAbortListeners(controller);
}

test(
  "successful reading returns the original response and parsed value, then clears its deadline",
  testOptions,
  async () => {
    const controller = new AbortController();
    const value = { session: { id, answers: [{ answer: "Kept answer" }] } };
    const response = jsonResponse(value);
    let fetchSignal;
    const result = await readPracticeSession(id, {
      controller,
      timeoutMs: 30,
      fetchImpl: async (_url, options) => {
        fetchSignal = options.signal;
        return response;
      },
    });

    assert.equal(result.response, response);
    assert.deepEqual(result.value, value);
    assert.equal(fetchSignal, controller.signal);
    assertNoAbortListeners(controller);
    await delay(50);
    assert.equal(controller.signal.aborted, false);
  },
);

test(
  "the default controller supplies a usable signal",
  testOptions,
  async () => {
    let fetchSignal;
    const response = jsonResponse({ session: { id } });
    const result = await readPracticeSession(id, {
      timeoutMs: 30,
      fetchImpl: async (_url, options) => {
        fetchSignal = options.signal;
        return response;
      },
    });

    assert.equal(result.response, response);
    assert.equal(fetchSignal instanceof AbortSignal, true);
    assert.equal(fetchSignal.aborted, false);
    assert.equal(getEventListeners(fetchSignal, "abort").length, 0);
  },
);

test(
  "an HTTP failure keeps its response and JSON semantics for the caller",
  testOptions,
  async () => {
    const controller = new AbortController();
    const value = { error: "Temporarily unavailable", retryable: true };
    const response = jsonResponse(value, 503);
    const result = await readPracticeSession(id, {
      controller,
      timeoutMs: 30,
      fetchImpl: async () => response,
    });

    assert.equal(result.response, response);
    assert.equal(result.response.status, 503);
    assert.equal(result.response.ok, false);
    assert.deepEqual(result.value, value);
    assert.equal(controller.signal.aborted, false);
    assertNoAbortListeners(controller);
  },
);

test(
  "waiting for headers times out with the read error even when fetch rejects on abort",
  testOptions,
  async () => {
    const controller = new AbortController();
    let fetchCalls = 0;
    const pending = readPracticeSession(id, {
      controller,
      timeoutMs: 30,
      fetchImpl: (_url, { signal }) => {
        fetchCalls += 1;
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Transport aborted", "AbortError")),
            { once: true },
          );
        });
      },
    });

    await assertReadTimeout(pending, controller);
    assert.equal(fetchCalls, 1);
  },
);

test(
  "a body that never finishes is also covered by the read deadline",
  testOptions,
  async () => {
    const controller = new AbortController();
    const body = streamedJson();
    const pending = readPracticeSession(id, {
      controller,
      timeoutMs: 30,
      fetchImpl: async () => body.response,
    });

    try {
      await assertReadTimeout(pending, controller);
    } finally {
      body.finish({ late: true });
      await delay(0);
    }
  },
);

test("headers and body share one total deadline", testOptions, async () => {
  const controller = new AbortController();
  const body = streamedJson();
  let finishTimer;
  const pending = readPracticeSession(id, {
    controller,
    timeoutMs: 40,
    fetchImpl: async () => {
      await delay(20);
      finishTimer = setTimeout(() => body.finish({ late: true }), 30);
      return body.response;
    },
  });

  try {
    await assertReadTimeout(pending, controller);
    await delay(40);
  } finally {
    clearTimeout(finishTimer);
  }
});

test(
  "a fetch that ignores abort cannot deliver a late success to the caller",
  testOptions,
  async () => {
    const controller = new AbortController();
    const transport = deferred();
    let successes = 0;
    let failures = 0;
    const pending = readPracticeSession(id, {
      controller,
      timeoutMs: 30,
      fetchImpl: () => transport.promise,
    }).then(
      (result) => {
        successes += 1;
        return result;
      },
      (error) => {
        failures += 1;
        throw error;
      },
    );

    await assertReadTimeout(pending, controller);
    transport.resolve(jsonResponse({ session: { id, late: true } }));
    await delay(10);
    assert.equal(successes, 0);
    assert.equal(failures, 1);
    assertNoAbortListeners(controller);
  },
);

test(
  "external cancellation rejects promptly even when fetch ignores abort",
  testOptions,
  async () => {
    const controller = new AbortController();
    const transport = deferred();
    const pending = readPracticeSession(id, {
      controller,
      timeoutMs: 60,
      fetchImpl: () => transport.promise,
    });

    controller.abort(new Error("Navigation cancelled the read"));
    await assert.rejects(pending, { name: "AbortError" });
    assertNoAbortListeners(controller);
    transport.resolve(jsonResponse({ late: true }));
    await delay(0);
  },
);

test(
  "external cancellation also interrupts a pending JSON body",
  testOptions,
  async () => {
    const controller = new AbortController();
    const body = streamedJson();
    const pending = readPracticeSession(id, {
      controller,
      timeoutMs: 60,
      fetchImpl: async () => body.response,
    });

    await delay(0);
    controller.abort();
    try {
      await assert.rejects(pending, { name: "AbortError" });
      assertNoAbortListeners(controller);
    } finally {
      body.finish({ late: true });
      await delay(0);
    }
  },
);

test(
  "a controller cancelled before reading does not invoke fetch",
  testOptions,
  async () => {
    const controller = new AbortController();
    controller.abort();
    let fetchCalls = 0;

    await assert.rejects(
      readPracticeSession(id, {
        controller,
        timeoutMs: 30,
        fetchImpl: async () => {
          fetchCalls += 1;
          return jsonResponse({ session: { id } });
        },
      }),
      { name: "AbortError" },
    );
    assert.equal(fetchCalls, 0);
    assertNoAbortListeners(controller);
  },
);

test(
  "an ordinary network error is preserved immediately and clears the deadline",
  testOptions,
  async () => {
    const controller = new AbortController();
    const networkError = new TypeError("Network unavailable");
    await assert.rejects(
      readPracticeSession(id, {
        controller,
        timeoutMs: 30,
        fetchImpl: async () => {
          throw networkError;
        },
      }),
      (error) => error === networkError,
    );

    assertNoAbortListeners(controller);
    await delay(50);
    assert.equal(controller.signal.aborted, false);
  },
);
