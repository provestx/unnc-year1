import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';

const root = '/workspace/release-recovery-audit';
const app = path.join(root, '90-System/workbench');
const candidate = '4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05';
assert.equal(execFileSync('git', ['cat-file', '-t', candidate], {cwd: root, encoding: 'utf8'}).trim(), 'commit');
const source = relative => execFileSync('git', ['show', `${candidate}:${relative}`], {cwd: root, encoding: 'utf8'});
const workflow = source('.github/workflows/workbench-regression.yml');
const branch = 'codex/stage2-contracts';
const branches = workflow.match(/branches: \[([^\]]+)\]/)[1].split(',').map(value => value.trim());
const jobIf = workflow.split('\n').find(line => line.trim().startsWith('if:'));
const result = {auditedBaseline: candidate, sourceRead: 'git show exact audited commit', executionHead: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim(), executionStatus: execFileSync('git', ['status', '--porcelain'], {cwd: root, encoding: 'utf8'}).trim(), command: 'node /tmp/stage6-ci-audit/selection-repro.mjs', isolation: 'synthetic temp files only; no production, secrets or actual application test suites', checks: []};
result.checks.push({name: 'candidate push does not trigger regression', actual: branches.includes(branch), expectedForCoverage: true});
result.checks.push({name: 'candidate workflow_dispatch job is skipped', actual: jobIf.includes(`refs/heads/${branch}`), expectedForCoverage: true});
assert.equal(branches.includes(branch), false);
assert.equal(jobIf.includes(`refs/heads/${branch}`), false);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stage6-ci-selection-'));
try {
  fs.mkdirSync(path.join(temp, 'tests/preflight'), {recursive: true});
  fs.mkdirSync(path.join(temp, 'tests/browser'), {recursive: true});
  fs.writeFileSync(path.join(temp, 'tests/root-pass.mjs'), 'import test from "node:test"; test("synthetic root pass", () => {});\n');
  fs.writeFileSync(path.join(temp, 'tests/preflight/stage6-production-package.mjs'), 'throw new Error("synthetic missing preflight sentinel");\n');
  const nodeRun = spawnSync('bash', ['-c', 'node --test tests/*.mjs'], {cwd: temp, encoding: 'utf8', timeout: 15000, env: {PATH: process.env.PATH}});
  assert.equal(nodeRun.status, 0, nodeRun.stderr);
  assert.match(nodeRun.stdout, /synthetic root pass/);
  assert.doesNotMatch(nodeRun.stdout + nodeRun.stderr, /missing preflight sentinel/);
  result.checks.push({name: 'actual CI node glob reports success while preflight sentinel fails if selected', status: nodeRun.status, stdout: nodeRun.stdout, selectedPreflight: false});
  const directNode = spawnSync(process.execPath, ['--test', 'tests/preflight/stage6-production-package.mjs'], {cwd: temp, encoding: 'utf8', timeout: 15000, env: {PATH: process.env.PATH}});
  assert.equal(directNode.status, 1);
  result.checks.push({name: 'direct synthetic preflight sentinel', status: directNode.status});

  const runner = source('90-System/workbench/scripts/browser-regression.mjs');
  const list = runner.match(/const tests = \[([\s\S]*?)\];/)[1];
  const names = [...list.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  const log = path.join(temp, 'selected-browser-tests.jsonl');
  for (const name of names) fs.writeFileSync(path.join(temp, `tests/browser/${name}.mjs`), `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name + '\n')});\n`);
  for (const name of ['stage6-maintenance', 'stage6-focus-scope']) fs.writeFileSync(path.join(temp, `tests/browser/${name}.mjs`), 'throw new Error("synthetic omitted browser sentinel");\n');
  fs.writeFileSync(path.join(temp, 'browser-regression.mjs'), runner);
  const stub = 'data:text/javascript,' + encodeURIComponent('export const chromium = {executablePath: () => "synthetic-unused-chromium"};');
  const browserRun = spawnSync(process.execPath, ['browser-regression.mjs'], {cwd: temp, encoding: 'utf8', timeout: 15000, env: {PATH: process.env.PATH, PLAYWRIGHT_MODULE: stub}});
  assert.equal(browserRun.status, 0, browserRun.stderr);
  const selected = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(selected, names);
  assert.equal(selected.includes('stage6-maintenance'), false);
  assert.equal(selected.includes('stage6-focus-scope'), false);
  result.checks.push({name: 'actual browser runner succeeds while both Stage6 failing sentinels remain unselected', status: browserRun.status, selected, missing: ['stage6-maintenance', 'stage6-focus-scope']});
} finally {
  fs.rmSync(temp, {recursive: true, force: true});
}
result.observedAt = new Date().toISOString();
result.reproductionPassed = true;
fs.writeFileSync('/tmp/stage6-ci-audit/selection-result.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
