import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
const uuid = () => crypto.randomUUID();
for (const runtime of ["SQLite", "D1"])
  test(
    runtime +
      ": a cancelled, settled validation failure cannot starve unrelated uploads",
    async (t) => {
      const api = await stage2Api(t, {
        additionalExports:
          'export * from "./cloud/intake/durable-batch-slots.ts";',
      });
      const { DB, run } = await runtimeFixture(t, { runtime, api });
      for (const statement of fs
        .readFileSync(
          new URL(
            "../cloud/migrations/0012-ai-daily-usage.sql",
            import.meta.url,
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "")
        .split(";")
        .filter((s) => s.trim()))
        await run(statement);
      const store = new api.D1BudgetStateStore(DB);
      const key = api.DURABLE_SCAN_BATCH_SLOTS_KEY;
      const identity = (ownerId) => ({
        ownerId,
        intakeId: uuid(),
        operationId: uuid(),
        attemptId: uuid(),
      });
      const active = () => ({
        ...identity(ALICE),
        token: uuid(),
        state: "unknown",
      });
      const blocked = active(),
        old = active(),
        fresh = identity(BOB);
      const { intakeId, operationId, attemptId } = old;
      const raw = JSON.stringify({ schemaVersion: key, slots: [blocked, old] });
      await store.compareAndSwap(key, null, raw);
      const result = {
        intakeId,
        operationId,
        attemptId,
        billing: "reported",
        outcome: "failed",
        code: "UNSAFE_OUTPUT",
        usage: { promptTokens: 10, completionTokens: 3 },
      };
      const execution = {
        state: "unknown",
        attemptId,
        failurePhase: "response_validation",
        result,
      };
      await store.compareAndSwap(
        "execution." + ALICE + "." + operationId,
        null,
        JSON.stringify(execution),
      );
      const retentionUntil = new Date().toISOString();
      await run(
        "insert into material_intakes values(?,?,?,?,?,?,?,NULL)",
        intakeId,
        ALICE,
        "cancelled",
        "rev",
        1,
        retentionUntil,
        JSON.stringify({
          ownerId: ALICE,
          status: {
            intakeId,
            revision: "rev",
            attempt: 1,
            state: "cancelled",
            retentionUntil,
          },
        }),
      );
      await run(
        "insert into material_model_calls values(?,?,?,?)",
        attemptId,
        intakeId,
        "complete",
        JSON.stringify(result),
      );
      let sends = 0;
      const send = (id = fresh) =>
        api.withDurableScanBatchSlot(store, id, false, async () => {
          sends++;
          return { capture: { responseSha256: "a".repeat(64) } };
        });
      const rejected = async () => {
        await assert.rejects(send(), { failureReason: "model_slots_busy" });
        assert.equal(await store.read(key), raw);
        assert.equal(sends, 0);
      };
      await rejected();
      await run(
        "insert into ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state,reserved_at,sent_at,settled_at,result_hash) values(?,?,?,'upload',?,0,100,'unknown',?,?,?,?)",
        attemptId,
        "2026-12-22",
        "native:" + ALICE,
        "b".repeat(64),
        retentionUntil,
        retentionUntil,
        retentionUntil,
        "a".repeat(64),
      );
      await rejected();
      await run(
        "update ai_daily_usage set state='settled',charged_cost_micros=50 where attempt_id=?",
        attemptId,
      );
      await run(
        "update material_model_calls set payload=? where attempt_id=?",
        JSON.stringify({ ...result, operationId: uuid() }),
        attemptId,
      );
      await rejected();
      await run(
        "update material_model_calls set payload=? where attempt_id=?",
        JSON.stringify(result),
        attemptId,
      );
      const attempts = await Promise.allSettled([send(), send(identity(BOB))]);
      assert.ok(attempts.some((r) => r.status === "fulfilled"));
      const slots = JSON.parse(await store.read(key)).slots;
      assert.deepEqual(slots[0], blocked);
      assert.equal(slots[1].state, "complete");
      assert.equal(
        sends,
        attempts.filter((r) => r.status === "fulfilled").length,
      );
      assert.equal(
        (
          await DB.prepare(
            "select charged_cost_micros from ai_daily_usage where attempt_id=?",
          )
            .bind(attemptId)
            .first()
        ).charged_cost_micros,
        50,
      );
    },
  );

for (const runtime of ["SQLite", "D1"])
  test(
    runtime +
      ": isolate only ended HTTP rejections without settling or retrying",
    async (t) => {
      const api = await stage2Api(t, {
        additionalExports:
          'export * from "./cloud/intake/durable-batch-slots.ts";',
      });
      const { DB, run } = await runtimeFixture(t, { runtime, api });
      for (const sql of fs
        .readFileSync(
          new URL(
            "../cloud/migrations/0012-ai-daily-usage.sql",
            import.meta.url,
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "")
        .split(";")
        .filter((s) => s.trim()))
        await run(sql);
      const store = new api.D1BudgetStateStore(DB);
      const key = api.DURABLE_SCAN_BATCH_SLOTS_KEY;
      const id = (ownerId) => ({
        ownerId,
        intakeId: uuid(),
        operationId: uuid(),
        attemptId: uuid(),
      });
      const one = id(ALICE),
        two = id(ALICE);
      const slots = [one, two].map((item) => ({
        ...item,
        token: uuid(),
        state: "unknown",
      }));
      const raw = JSON.stringify({ schemaVersion: key, slots });
      await store.compareAndSwap(key, null, raw);
      const now = new Date().toISOString();
      for (const item of [one, two]) {
        const { intakeId, operationId, attemptId } = item;
        const result = {
          intakeId,
          operationId,
          attemptId,
          outcome: "failed",
          code: "UNAVAILABLE",
          billing: "unknown",
          reservedCostMicros: 100,
          finishedAt: now,
          providerHttpStatus: item === one ? 400 : 403,
        };
        await run(
          "insert into material_intakes values(?,?,?,?,?,?,?,NULL)",
          intakeId,
          ALICE,
          "awaiting_confirmation",
          "rev",
          1,
          now,
          JSON.stringify({
            ownerId: ALICE,
            status: {
              intakeId,
              revision: "rev",
              attempt: 1,
              state: "awaiting_confirmation",
              retentionUntil: now,
            },
          }),
        );
        await run(
          "insert into material_model_calls values(?,?,?,?)",
          attemptId,
          intakeId,
          "complete",
          JSON.stringify(result),
        );
        await run(
          "insert into ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state,reserved_at,sent_at,settled_at,result_hash) values(?,?,?,'upload',?,0,100,'unknown',?,?,?,?)",
          attemptId,
          now.slice(0, 10),
          "native:" + ALICE,
          "b".repeat(64),
          now,
          now,
          now,
          "a".repeat(64),
        );
        await store.compareAndSwap(
          "execution." + ALICE + "." + operationId,
          null,
          JSON.stringify({
            attemptId,
            state: "unknown",
            failurePhase: "transport",
            result,
          }),
        );
      }
      let sends = 0;
      const send = (item) =>
        api.withDurableScanBatchSlot(store, item, false, async () => {
          sends++;
          return { capture: { responseSha256: "c".repeat(64) } };
        });
      await run(
        "update material_model_calls set payload=json_set(payload,'$.providerHttpStatus',408) where attempt_id=?",
        one.attemptId,
      );
      await run(
        "update ai_daily_usage set settled_at=NULL where attempt_id=?",
        two.attemptId,
      );
      await assert.rejects(send(id(BOB)), {
        failureReason: "model_slots_busy",
      });
      assert.equal(await store.read(key), raw);
      assert.equal(sends, 0);
      await run(
        "update material_model_calls set payload=json_set(payload,'$.providerHttpStatus',400) where attempt_id=?",
        one.attemptId,
      );
      await run(
        "update ai_daily_usage set settled_at=? where attempt_id=?",
        now,
        two.attemptId,
      );
      await send(id(BOB));
      assert.equal(sends, 1);
      for (const item of [one, two]) {
        const hold = JSON.parse(
          await store.read("scan-reconcile-attempt." + item.attemptId),
        );
        assert.equal(hold.state, "pending_reconciliation");
        assert.equal(hold.slot.operationId, item.operationId);
        await assert.rejects(send(item), { code: "IDEMPOTENCY_CONFLICT" });
        await assert.rejects(send({ ...item, attemptId: uuid() }), {
          code: "IDEMPOTENCY_CONFLICT",
        });
        await assert.rejects(send({ ...item, operationId: uuid() }), {
          code: "IDEMPOTENCY_CONFLICT",
        });
        const ledger = await DB.prepare(
          "select state,reserved_cost_micros as reserve,charged_cost_micros as charged from ai_daily_usage where attempt_id=?",
        )
          .bind(item.attemptId)
          .first();
        assert.deepEqual(
          { ...ledger },
          { state: "unknown", reserve: 100, charged: null },
        );
      }
      assert.equal(sends, 1);
      await send(id(ALICE));
      assert.equal(sends, 2);
    },
  );
