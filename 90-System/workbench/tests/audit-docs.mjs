import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  parseChangelogVersion,
  displayProductVersion,
} from "../build/version-plugin.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  root = path.resolve(app, "../..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const docs = {
  readme: read("90-System/workbench/README.md"),
  guide: read("system-guide.md"),
  agents: read("AGENTS.md"),
};
test("current release has an explicit published or candidate documentation state", () => {
  const match = docs.readme.match(/<!-- workbench-status: (\{[^\n]+\}) -->/);
  assert.ok(match, "README must separate deployed and development status");
  const state = JSON.parse(match[1]);
  const current = displayProductVersion(
    parseChangelogVersion(read("90-System/workbench/CHANGELOG.md")),
  );
  assert.match(state.published, /^v\d+\.\d+(?:\.\d+)?$/);
  assert.ok(
    [state.published, state.candidate].includes(current),
    `CHANGELOG ${current} is undocumented`,
  );
  assert.ok(docs.readme.includes(state.published));
  assert.ok(
    state.candidate === null || /^v?\d+\.\d+(?:\.\d+)?$/.test(state.candidate),
  );
  assert.equal(
    state.notion,
    "disabled",
    "this release does not enable a new Notion connection",
  );
});
test("documentation preserves preview isolation, recoverable archive and known connection limits", () => {
  for (const doc of [docs.readme, docs.guide]) {
    assert.match(doc, /NOTION_TOKEN/);
    assert.match(doc, /连接.*未|尚未.*配置|未.*启用/);
    assert.match(doc, /preview[\s\S]*不限次|preview[\s\S]*不设次数上限/);
    assert.match(doc, /回收站/);
    assert.match(doc, /统计保留|统计；|统计.*保留/);
  }
  assert.doesNotMatch(
    docs.readme,
    /当前没有自动双向同步或内置 AI 批改|本轮未迁移正式 D1/,
  );
  assert.doesNotMatch(docs.guide, /没有后台定时任务/);
  assert.match(docs.agents, /task_operations/);
  assert.match(docs.agents, /task_checks/);
  assert.match(docs.agents, /首次启用先只读/);
  assert.match(docs.readme, /22:30.*助手流程保持|助手流程保持/);
  assert.match(docs.readme, /未知（`null`）/);
  assert.match(docs.readme, /真实账单/);
});
test("rule and guide changes retain exact immutable originals in dated snapshots", () => {
  const originals = [
    [
      "90-System/Versions/AGENTS/AGENTS-2026-10-16.md",
      "c3f7b14604c9655bc17d3b04e81619ad456a1dec0134a7b7dc126a3bfb24c417",
    ],
    [
      "90-System/Versions/AGENTS/AGENTS-2026-10-10-6.md",
      "20af59efa39e54ba351978d898afd9430da1743257d00b70345a282f3bde068b",
    ],
    [
      "90-System/Versions/system-guide/system-guide-2026-10-10.md",
      "e07e233d942925511d61e4ad72d82a459672a3ca487c0141160d8b54e484b29a",
    ],
  ];
  for (const [name, hash] of originals)
    assert.equal(
      createHash("sha256")
        .update(fs.readFileSync(path.join(root, name)))
        .digest("hex"),
      hash,
      `${name} changed`,
    );
});

test("1.1 owner policy matches the user-authorized H decisions", () => {
  assert.match(docs.agents, /只有 owner 的结果额外同步到本地正式学习记录/);
  assert.match(docs.agents, /每月上限 ¥100/);
  assert.match(docs.agents, /具体数额由 owner 在网站设置中调整/);
  assert.match(docs.agents, /不设 preview 演示账号/);
  assert.match(docs.agents, /仅 owner 结果可入账/);
});
