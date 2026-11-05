import test from "node:test";
import assert from "node:assert/strict";
import { classifyExportFailure, wrangler } from "../scripts/release-backup.mjs";
test("export failure uses fixed categories without exposing private output", async () => {
  const failure = Object.assign(new Error("private-token"), {
    code: 1,
    stderr: "HTTP 403 Permission denied private-sql",
    stdout: "private-output",
  });
  assert.equal(classifyExportFailure(failure), "permission,http-403");
  await assert.rejects(
    wrangler(
      ["d1", "export", "DB", "--remote"],
      async () => {
        throw failure;
      },
      {},
    ),
    (error) => {
      assert.match(error.message, /diagnostic categories: permission,http-403/);
      assert.doesNotMatch(
        error.message,
        /private-token|private-sql|private-output/,
      );
      return true;
    },
  );
});
test("unknown export and other commands do not expose raw errors", async () => {
  assert.equal(
    classifyExportFailure({ stderr: "secret-valued error" }),
    "unclassified",
  );
  await assert.rejects(
    wrangler(
      ["versions", "upload"],
      async () => {
        throw Object.assign(new Error("secret"), { code: 1 });
      },
      {},
    ),
    (error) =>
      !error.message.includes("secret") &&
      !error.message.includes("diagnostic categories"),
  );
});
