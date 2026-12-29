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
  legacyAgents: read("90-System/Versions/AGENTS/2026-10-21.md"),
};
test("current release has an explicit published or candidate documentation state", () => {
  const match = docs.readme.match(/<!-- workbench-status: (\{[^\n]+\}) -->/);
  assert.ok(match, "README must separate deployed and development status");
  const state = JSON.parse(match[1]);
  const current = displayProductVersion(
    parseChangelogVersion(read("90-System/workbench/CHANGELOG.md")),
  );
  assert.match(state.published, /^v?\d+\.\d+(?:\.\d+)?$/);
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
test("website documentation preserves isolation and data while separating the retained learning assistant", () => {
  for (const doc of [docs.readme, docs.guide]) {
    assert.match(doc, /独立学习助手.*Notion API/);
    assert.match(doc, /不设 preview 演示账号/);
    assert.doesNotMatch(doc, /preview[^\n]*(?:不限次|不设次数上限)/i);
    assert.match(doc, /服务端.*会话/);
    assert.match(doc, /本人/);
    assert.match(doc, /(?:网页调整额度|网页调额)[^\n]*尚未启用/);
    assert.match(doc, /代码常量|额度固定在服务端代码/);
    assert.match(doc, /回收站/);
    assert.match(doc, /统计保留|统计；|统计.*保留/);
  }
  assert.doesNotMatch(
    docs.readme,
    /当前没有自动双向同步或内置 AI 批改|本轮未迁移正式 D1/,
  );
  assert.doesNotMatch(docs.guide, /没有后台定时任务/);
  assert.match(docs.legacyAgents, /task_operations/);
  assert.match(docs.legacyAgents, /task_checks/);
  assert.match(docs.legacyAgents, /首次启用先只读/);
  for (const section of [
    "## 每次处理 lecture",
    "## Active recall 与答案检查",
    "## 自动化启动与结束日志",
    "## 任务对齐与 Google 日历同步",
  ]) {
    assert.ok(
      docs.legacyAgents.includes(section),
      `${section} was not retained`,
    );
    assert.ok(
      !docs.agents.includes(section),
      `${section} is still a website rule`,
    );
  }
  assert.match(docs.readme, /未知（`null`）/);
  assert.match(docs.readme, /真实账单/);
});
test("rule and guide changes retain exact immutable originals in dated snapshots", () => {
  const originals = [
    [
      "90-System/Versions/AGENTS/AGENTS-2026-10-16-3.md",
      "9e1440044d7d49262a10925483bf19e7738af35126c6324ce71c032c32a55ac5",
    ],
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
    [
      "90-System/Versions/system-guide/system-guide-2026-10-16.md",
      "b6914d8ad358fdeed9e387cfd64bbfb390690230a48b66f0109cdddc98a63aa6",
    ],
    [
      "90-System/Versions/AGENTS/2026-10-21.md",
      "a4ba89309f9c6178dd05485da8edc49bdd461fe19555aea96cfc8449e7094e4c",
    ],
    [
      "90-System/Versions/system-guide/2026-10-21.md",
      "5f552082cc03b5cfaedb482803bad1aeb60a1a05d46118e11593b98b0fc7fbd1",
    ],
    [
      "90-System/Versions/AGENTS/2026-10-21-2.md",
      "3ef8bf4ee47fded643c6fb91a1f39830bff30ddc3d8267044c03f1782e2868b0",
    ],
    [
      "90-System/Versions/system-guide/2026-10-21-2.md",
      "102286101fc665ddf20626a1d04848ecf1f9717ad32f3cf72fc6227a3af4d2af",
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

test("build metadata agrees without treating a dated observation as the current production version", () => {
  const state = JSON.parse(
    docs.readme.match(/<!-- workbench-status: (\{[^\n]+\}) -->/)[1],
  );
  const packageJson = JSON.parse(read("90-System/workbench/package.json"));
  const lock = JSON.parse(read("90-System/workbench/package-lock.json"));
  assert.equal(state.observationOnly, true);
  assert.match(state.observedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(docs.readme.includes(state.observedAt));
  // npm stores 1.2.0, while the app publishes v1.2.0. A released
  // build can have no separate pending candidate.
  const documented = state.candidate ?? state.published;
  assert.equal(displayProductVersion(`v${packageJson.version}`), documented);
  assert.equal(lock.version, packageJson.version);
  assert.equal(lock.packages[""].version, packageJson.version);
  assert.equal(
    displayProductVersion(
      parseChangelogVersion(read("90-System/workbench/CHANGELOG.md")),
    ),
    documented,
  );
});

test("website owner and budget boundaries remain active while the old import policy is archived", () => {
  assert.match(
    docs.legacyAgents,
    /只有 owner 的结果额外同步到本地正式学习记录/,
  );
  assert.match(docs.agents, /每账号按北京时间自然日最多批改 100 题/);
  assert.match(docs.agents, /不在站内估价、预占金额、计算费用或限制金额/);
  assert.doesNotMatch(docs.agents, /每月上限 ¥100/);
  assert.match(docs.readme, /网页调额尚未启用/);
  assert.match(docs.agents, /不设 preview 演示账号/);
  assert.match(docs.legacyAgents, /仅 owner 结果可入账/);
  assert.match(docs.agents, /真实账号检测统一使用 `provest`，禁止使用 `admin`/);
});

test("SaliStudy guides, package metadata and settings distinguish site links from stable resource names", () => {
  const main = "https://salistudy.com/";
  for (const file of [
    "README.md",
    "AGENTS.md",
    "system-guide.md",
    "90-System/workbench/README.md",
    "90-System/workbench/docs/site-configuration.md",
    "90-System/workbench/docs/account-release.md",
  ]) {
    const body = read(file);
    assert.ok(body.includes("SaliStudy") && body.includes(main), file);
    for (const host of ["unncstudy.online", "an.unncstudy.online"])
      assert.ok(body.includes(`https://${host}/`), file);
    assert.ok(!body.includes("https://www.salistudy.com"), file);
  }
  const manifest = JSON.parse(read("90-System/workbench/package.json"));
  assert.equal(manifest.homepage, main);
  assert.match(manifest.description, /SaliStudy/);
  assert.equal(manifest.name, "unnc-workbench");
  assert.equal(manifest.private, true);
  assert.equal(
    manifest.repository.url,
    "git+https://github.com/provestx/unnc-year1.git",
  );
  const config = JSON.parse(
    read("90-System/workbench/data/cloud-settings.json"),
  );
  const example = JSON.parse(
    read("90-System/workbench/data/cloud-settings.example.json"),
  );
  assert.equal(config.domain, new URL(main).hostname);
  assert.equal(config.legacy_domain, "unncstudy.online");
  assert.ok(config.database_id);
  assert.deepEqual(example, {
    domain: config.domain,
    legacy_domain: config.legacy_domain,
    database_id: null,
  });
  const guide = read("90-System/workbench/docs/site-configuration.md");
  for (const name of [
    "unncstudy-workbench",
    "unncstudy-personal",
    "unncstudy-private-originals",
    "unncstudy-private-clean",
    "ROUTINE_FIRE",
    "unncstudy-inscpvp",
    "noreply@unncstudy.online",
    "MODEL_PROVIDER=deepseek",
  ])
    assert.ok(guide.includes(name), name);
});
