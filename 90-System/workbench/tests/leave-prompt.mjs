import assert from "node:assert/strict";
import test from "node:test";
import { LeavePromptCoordinator } from "../lib/leave-prompt.mjs";

const message = "当前有未保存的内容或正在处理的操作。继续离开吗？";
const recall = { id: "recall", content: "Synthetic retained recall answer" };
const drill = { id: "drill", content: "Synthetic retained drill answer" };

function fixture(answer = false) {
  const coordinator = new LeavePromptCoordinator();
  const messages = [];
  return {
    coordinator,
    messages,
    request(options = {}) {
      return coordinator.request({
        message,
        confirm: (text) => {
          messages.push(text);
          return answer;
        },
        ...options,
      });
    },
  };
}

test("cancel blocks the first action, while the same retained content only warns once", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall]);

  assert.equal(request({ sources: ["practice"] }), false);
  assert.equal(request({ sources: ["practice"] }), true);
  assert.equal(request({ sources: ["practice"] }), true);
  assert.equal(request({ sources: ["practice"], destructive: true }), false);
  assert.equal(request({ sources: ["practice"], destructive: true }), false);
  assert.deepEqual(messages, Array(3).fill(message));
});

for (const destructive of [false, true]) {
  test(`accepting a ${destructive ? "destructive" : "safe"} action never grants reusable discard permission`, () => {
    const { coordinator, messages, request } = fixture(true);
    coordinator.set("practice", true, [recall]);

    assert.equal(request({ sources: ["practice"], destructive }), true);
    assert.equal(request({ sources: ["practice"], destructive: true }), true);
    assert.equal(request({ sources: ["practice"], destructive: true }), true);
    assert.equal(request({ sources: ["practice"] }), true);
    assert.deepEqual(messages, Array(3).fill(message));
  });
}

test("same-content refresh, focus changes, and protection toggles do not reset the warning", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall]);
  assert.equal(request({ sources: ["practice"] }), false);

  coordinator.set("practice", true, [{ ...recall }]);
  assert.equal(request({ sources: ["practice"] }), true);
  coordinator.set("practice", false, [{ ...recall }]);
  assert.equal(request({ sources: ["practice"], destructive: true }), true);
  coordinator.set("courses", true, [
    { id: "reader", content: "Synthetic retained reader note" },
  ]);
  coordinator.set("practice", true, [{ ...recall }]);

  assert.equal(request({ sources: ["practice"] }), true);
  assert.equal(request({ sources: ["practice"], destructive: true }), false);
  assert.deepEqual(messages, Array(2).fill(message));
});

test("each actual content change opens a new warning revision, including restoring earlier text", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall]);
  assert.equal(request(), false);
  assert.equal(request(), true);

  const edited = { ...recall, content: recall.content + " with new text" };
  coordinator.set("practice", true, [edited]);
  assert.equal(request(), false);
  assert.equal(request(), true);
  coordinator.set("practice", true, [{ ...edited }]);
  assert.equal(request(), true);
  coordinator.set("practice", true, [recall]);
  assert.equal(request(), false);
  assert.equal(request(), true);
  assert.deepEqual(messages, [message, message, message]);
});

test("inactive protection neither prompts nor consumes the first warning", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", false, [recall]);
  assert.equal(request({ destructive: true }), true);
  assert.equal(request(), true);
  assert.deepEqual(messages, []);

  coordinator.set("practice", true, [recall]);
  assert.equal(request(), false);
  assert.deepEqual(messages, [message]);
});

test("one prompt marks every implicated slot before any later slot-specific action", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall, drill]);
  assert.equal(request({ sources: ["practice"] }), false);

  for (const slot of [recall, drill]) {
    assert.equal(request({ sources: ["practice"], ids: [slot.id] }), true);
    assert.equal(
      request({ sources: ["practice"], ids: [slot.id], destructive: true }),
      false,
    );
  }
  assert.deepEqual(messages, Array(3).fill(message));
});

test("saving or removing one slot cannot make an unchanged remaining slot warn again", () => {
  for (const retained of [recall, drill]) {
    const { coordinator, messages, request } = fixture();
    coordinator.set("practice", true, [recall, drill]);
    assert.equal(request(), false);

    coordinator.set("practice", true, [{ ...retained }]);
    assert.equal(request(), true);
    assert.equal(request({ ids: [retained.id], destructive: true }), false);
    coordinator.set("practice", false, [{ ...retained }]);
    coordinator.set("practice", true, [{ ...retained }]);
    assert.equal(request(), true);
    assert.deepEqual(messages, Array(2).fill(message));
  }
});

test("a new slot may warn once without resetting the previously warned slot", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall]);
  assert.equal(request(), false);

  coordinator.set("practice", true, [recall, drill]);
  assert.equal(request(), false);
  assert.equal(request({ ids: [recall.id] }), true);
  assert.equal(request({ ids: [drill.id] }), true);
  assert.equal(request({ ids: [recall.id], destructive: true }), false);
  assert.equal(request({ ids: [drill.id], destructive: true }), false);
  assert.deepEqual(messages, Array(4).fill(message));
});

test("editing one slot warns once while marking the other implicated unchanged slot", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall, drill]);
  assert.equal(request(), false);
  coordinator.set("practice", true, [
    { ...recall, content: "A newly edited synthetic recall answer" },
    drill,
  ]);

  assert.equal(request(), false);
  assert.equal(request({ ids: [recall.id] }), true);
  assert.equal(request({ ids: [drill.id] }), true);
  assert.deepEqual(messages, [message, message]);
});

test("warning consumption is independent between sources with the same slot id and text", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall]);
  coordinator.set("courses", true, [{ ...recall }]);

  assert.equal(request({ sources: ["practice"] }), false);
  assert.equal(request({ sources: ["practice"] }), true);
  assert.equal(request({ sources: ["courses"] }), false);
  assert.equal(request({ sources: ["courses"] }), true);
  assert.equal(request({ sources: ["practice"], destructive: true }), false);
  assert.deepEqual(messages, Array(3).fill(message));
});

test("source and slot filters do not consume warnings outside the requested scope", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true, [recall, drill]);
  assert.equal(request({ sources: ["missing"] }), true);
  assert.equal(request({ sources: ["practice"], ids: ["missing"] }), true);
  assert.equal(request({ sources: ["practice"], ids: [recall.id] }), false);
  assert.equal(request({ sources: ["practice"], ids: [drill.id] }), false);
  assert.equal(request({ sources: ["practice"], ids: [recall.id] }), true);
  assert.deepEqual(messages, [message, message]);
});

test("a reentrant confirmation cannot open another prompt for any implicated slot", () => {
  const coordinator = new LeavePromptCoordinator();
  coordinator.set("practice", true, [recall, drill]);
  let confirmCalls = 0;
  const nested = [];
  const request = (destructive) =>
    coordinator.request({
      sources: ["practice"],
      ids: [drill.id],
      destructive,
      message,
      confirm: () => {
        assert.fail("A reentrant confirmation must not prompt again");
      },
    });

  assert.equal(
    coordinator.request({
      sources: ["practice"],
      message,
      confirm: (text) => {
        confirmCalls += 1;
        assert.equal(text, message);
        nested.push(request(false), request(true));
        return false;
      },
    }),
    false,
  );
  assert.deepEqual(nested, [true, false]);
  assert.equal(request(false), true);
  assert.equal(
    coordinator.request({ message, destructive: true, confirm: () => true }),
    true,
  );
  assert.equal(confirmCalls, 1);
});

test("a protected operation without content slots warns once across the same protection cycle", () => {
  const { coordinator, messages, request } = fixture();
  coordinator.set("practice", true);
  assert.equal(request(), false);
  coordinator.set("practice", false);
  coordinator.set("practice", true);
  assert.equal(request(), true);
  assert.equal(request({ destructive: true }), false);
  assert.deepEqual(messages, Array(2).fill(message));
});

import { SessionWriteGate } from "../lib/session-write-gate.mjs";
test("foreground check defers each user write once and never replays it", async () => {
  const gate = new SessionWriteGate(),
    calls = [];
  const finish = gate.begin();
  const sent = [1, 2].map((n) =>
    gate.dispatch(
      () => calls.push(n),
      () => true,
    ),
  );
  assert.deepEqual(calls, []);
  finish(true);
  finish(true);
  await Promise.all(sent);
  assert.deepEqual(calls, [1, 2]);
});
test("stale, replaced, aborted and failed rechecks discard held writes", async () => {
  for (const mode of ["stale", "replaced", "aborted", "failed"]) {
    const gate = new SessionWriteGate(),
      controller = new AbortController();
    const finish = gate.begin();
    const sent = gate.dispatch(
      () => assert.fail("must not dispatch"),
      () => mode !== "stale",
      controller.signal,
    );
    if (mode === "aborted") controller.abort();
    if (mode === "replaced") gate.begin();
    finish(mode !== "failed");
    await assert.rejects(
      sent,
      mode === "aborted" ? { name: "AbortError" } : /本次未提交/,
    );
  }
});
test("leaving the view drops held writes without bypassing the ongoing check", async () => {
  const gate = new SessionWriteGate();
  const finish = gate.begin();
  const stale = gate.dispatch(
    () => assert.fail("stale write"),
    () => true,
  );
  gate.discardHeldWrites();
  const sent = [];
  const fresh = gate.dispatch(
    () => sent.push("current"),
    () => true,
  );
  assert.deepEqual(sent, []);
  finish(true);
  await assert.rejects(stale, /本次未提交/);
  await fresh;
  assert.deepEqual(sent, ["current"]);
});
