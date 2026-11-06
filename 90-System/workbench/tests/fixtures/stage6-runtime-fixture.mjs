// Disposable synthetic bootstrap completes before the first guarded business
// constructor/request. No production resources, credentials or live model.
import { stage4Fixture, ALICE, BOB } from "./stage4-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import fs from "node:fs";
import { stage2Api } from "./stage2-api.mjs";
export { ALICE, BOB } from "./stage4-runtime-fixture.mjs";

export async function stage6Fixture(t, options = {}) {
  const binding = {
    mode: "isolated-development",
    syntheticAccountIds: [ALICE, BOB],
    deploymentRevision: "stage6-synthetic",
  };
  let controller;
  let Aauthority;
  let receipt;
  let bootstrapSnapshot;
  const mail = [];
  const api = await stage2Api(t, {
    additionalExports:
      'export {installLocalEmailMock} from "./cloud/local-email-mock.ts";',
  });
  api.installLocalEmailMock(async (message) => {
    mail.push(message);
  });
  const f = await stage4Fixture(t, {
    ...options,
    api,
    origin: options.origin ?? "http://localhost",
    emailLogin: true,
    runtimeOptions: {
      ...options.runtimeOptions,
      releaseMaintenance: binding,
    },
    async beforeRuntime(context) {
      await options.beforeRuntime?.(context);
      const { DB, api } = context;
      for (const sql of stage3SchemaPlan("0016-email-verification.sql")
        .statements)
        await DB.prepare(sql).run();
      const registrationSql = fs
        .readFileSync(
          new URL(
            "../../cloud/migrations/0019-registration-email-verification.sql",
            import.meta.url,
          ),
          "utf8",
        )
        .replace(/^\s*--.*$/gm, "");
      for (const sql of registrationSql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await DB.prepare(sql).run();
      for (const [id, email] of [
        [ALICE, "alice@nottingham.edu.cn"],
        [BOB, "bob@nottingham.edu.cn"],
      ])
        await DB.prepare("UPDATE auth_users SET student_email=? WHERE id=?")
          .bind(email, id)
          .run();
      Object.assign(context.env, {
        EMAIL_VERIFICATION_PREVIEW: "isolated-local",
        EMAIL_CODE_SECRET: "synthetic-stage6-isolated-test-secret-only",
      });
      for (const sql of stage3SchemaPlan("0011-release-maintenance.sql")
        .statements)
        await DB.prepare(sql).run();
      await options.beforeMaintenanceBind?.(context);
      api.bindReleaseMaintenance(DB, binding);
      controller = api.createReleaseMaintenanceController(DB);
      Aauthority = controller.authorize();
      receipt = await controller.initialize(Aauthority, {
        operationId: crypto.randomUUID(),
        revision: crypto.randomUUID(),
        state: "open",
        manifestHash: null,
      });
      bootstrapSnapshot = await api.maintenanceSnapshot(DB);
    },
  });
  const afterConstructor = await f.api.maintenanceSnapshot(f.DB);
  if (
    afterConstructor.state !== "open" ||
    afterConstructor.revision !== bootstrapSnapshot.revision ||
    afterConstructor.deploymentRevision !== binding.deploymentRevision
  )
    throw Error("Synthetic maintenance changed during runtime construction");
  async function transition(action, input = {}) {
    const current = await f.api.maintenanceSnapshot(f.DB);
    receipt = await controller[action](Aauthority, {
      operationId: input.operationId ?? crypto.randomUUID(),
      expectedRevision: current.revision,
      revision: input.revision ?? crypto.randomUUID(),
      manifestHash:
        input.manifestHash === undefined
          ? current.manifestHash
          : input.manifestHash,
    });
    return receipt;
  }
  return {
    ...f,
    mail,
    get sendCount() {
      return f.sendCount;
    },
    binding,
    controller,
    Aauthority,
    bootstrapSnapshot,
    maintenanceBoundBeforeRuntime: true,
    get maintenanceReceipt() {
      return receipt;
    },
    close: (input) => transition("close", input),
    open: (input) => transition("open", input),
    offlineBatch: (statements) =>
      f.api.executeMaintenanceBatch(f.DB, Aauthority, statements),
  };
}
