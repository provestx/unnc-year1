import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

test("local retired refresh cannot call Notion, read study sources or replace historical snapshot", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-notion-retired-"));
  try {
    fs.mkdirSync(path.join(temp, "data"));
    const snapshot = path.join(temp, "data/notion-snapshot.json");
    fs.writeFileSync(snapshot, "retained snapshot: deliberately not JSON");
    const moduleUrl = pathToFileURL(
      path.resolve(import.meta.dirname, "../build/local-workbench.mjs"),
    ).href;
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import assert from 'node:assert/strict';
        globalThis.fetch = () => assert.fail('external request');
        const {default: plugin} = await import(${JSON.stringify(moduleUrl)});
        let middleware;
        plugin().configureServer({middlewares: {use(fn) {middleware = fn;}}});
        const response = {statusCode: 0, setHeader() {}, end(value) {this.body = JSON.parse(value);}};
        await middleware({url: '/api/local/notion-refresh', method: 'POST', headers: {host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173'}}, response, () => assert.fail('fell through'));
        assert.equal(response.statusCode, 410);
        assert.match(response.body.error, /已退役/);`,
      ],
      {
        cwd: temp,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          WORKBENCH_STATE: path.join(temp, "state"),
          STUDY_ROOT: path.join(temp, "nonexistent-study-root"),
          NOTION_TOKEN: "synthetic-token-never-used",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      fs.readFileSync(snapshot, "utf8"),
      "retained snapshot: deliberately not JSON",
    );
    assert.equal(fs.existsSync(snapshot + ".tmp"), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
