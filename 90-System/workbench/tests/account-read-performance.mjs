// Real SQLite + actual account projection; 3ms transport delay is simulated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
const base = "2b3bd7b1a632ff2daad945f25d2890945f0fa6cd",
  root = process.cwd();
async function load(baseline) {
  const options = baseline
    ? {
        stdin: {
          contents: execFileSync(
            "git",
            ["show", base + ":90-System/workbench/cloud/accounts.ts"],
            { encoding: "utf8" },
          ),
          resolveDir: root + "/cloud",
          loader: "ts",
        },
      }
    : { entryPoints: ["cloud/accounts.ts"] };
  const bundle = await build({
    ...options,
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
}
const before = await load(true),
  after = await load(false);
async function measure(api) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE user_workbench_snapshots(user_id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE user_files(user_id TEXT,path TEXT);",
  );
  const owner = "11111111-1111-4111-8111-111111111111",
    own = {
      courses: [
        {
          id: "C1",
          name: "Own course",
          files: [{ path: "own.pdf" }, { path: "foreign.pdf" }],
        },
      ],
      tasks: [],
      questions: [],
    };
  sql
    .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
    .run(owner, JSON.stringify(own));
  sql.prepare("INSERT INTO user_files VALUES(?,?)").run(owner, "own.pdf");
  sql.prepare("INSERT INTO user_files VALUES(?,?)").run("other", "foreign.pdf");
  const driver = sqliteDriver(sql);
  let trips = 0,
    batches = 0;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 3));
  const wrap = (statement) =>
    new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...args) => wrap(target.bind(...args));
        if (key === "first" || key === "all")
          return async (...args) => {
            trips++;
            await wait();
            return target[key](...args);
          };
        return Reflect.get(target, key);
      },
    });
  const DB = {
    prepare: (q) => wrap(driver.prepare(q)),
    async batch(statements) {
      trips++;
      batches++;
      await wait();
      return driver.batch(statements);
    },
  };
  const start = performance.now();
  try {
    for (let i = 0; i < 5; i++) {
      const response = await api.userRequest(
        new Request("https://synthetic.invalid/api/local/data"),
        { DB },
        { id: owner, username: "Synthetic", role: "user" },
      );
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.deepEqual(
        data.courses[0].files.map((file) => file.path),
        ["own.pdf"],
      );
      assert.equal(data.account.id, owner);
    }
    return {
      requests: 5,
      statements: 10,
      roundTrips: trips,
      batches,
      simulatedDelayMs: 3,
      ms: performance.now() - start,
    };
  } finally {
    sql.close();
  }
}
test("snapshot and allowed files share one checked D1 batch without weakening owner projection", async () => {
  const baseline = await measure(before),
    candidate = await measure(after);
  assert.equal(baseline.roundTrips, 10);
  assert.equal(candidate.roundTrips, 5);
  assert.equal(candidate.batches, 5);
  console.log(
    "D1_BATCH_PERFORMANCE",
    JSON.stringify({
      base,
      baseline,
      candidate,
      note: "two sequential SELECT statements in one transactional batch; no parallel execution claim",
    }),
  );
});
