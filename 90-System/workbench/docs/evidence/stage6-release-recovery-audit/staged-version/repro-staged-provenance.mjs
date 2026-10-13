// Offline synthetic audit; all network/process/credential boundaries are injected.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const app = '/workspace/release-recovery-audit/90-System/workbench';
const artifactDir = '/tmp/stage6-retain-audit';
const executionHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
const executionWorktreeStatus = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=no'], { cwd: app, encoding: 'utf8' }).trim();
const importApp = (relative) => import(pathToFileURL(path.join(app, relative)));
const {
  readProductionReleaseState,
  assertStagedRetainedState,
  assertSameRetainedState,
} = await importApp('scripts/production-release-state.mjs');
const { assertProductionTaskStateUnchanged } = await importApp('scripts/production-task-preflight.mjs');
const { validReleaseVersion, validStateVersion } = await importApp('scripts/release-version.mjs');
const req = createRequire(path.join(app, 'package.json'));
const { build } = createRequire(req.resolve('wrangler/package.json'))('esbuild');
const oldId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const candidateId = 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
const approved = { version: '1.0', commit: 'ab'.repeat(20) };
const wrong = { version: 'v0.5.13', commit: 'cd'.repeat(20) };
const old = { version: 'v0.5.12', commit: 'ef'.repeat(20) };
const taskProof = {
  version: 1,
  tables: Object.fromEntries([
    'personal', 'task_cache', 'task_operations', 'task_checks',
    'account_task_content', 'task_sync_state', 'task_versions',
    'site_tasks', 'site_task_receipts',
  ].map(name => [name, { present: true, count: 0, sha256: 'a'.repeat(64) }])),
  view: { tasks: 0, completed: 0, saved: 0, legacyPending: 0, mapped: 0, unmapped: 0 },
};
const bindings = [
  { name: 'DB', type: 'd1', database_id: '9ff1205b-a4b4-4462-8b10-1c04bdb70fe6' },
  { name: 'ASSETS', type: 'assets' },
  { name: 'ACCOUNTS_ENABLED', type: 'plain_text', text: 'true' },
  ...['REGISTRATION_PASSWORD_HASH', 'LOGIN_PASSWORD_HASH', 'SESSION_SECRET']
    .map(name => ({ name, type: 'secret_text' })),
];
const remote = {
  activeId: oldId, latestId: oldId, publicBuild: old,
  details: {
    [oldId]: { id: oldId, resources: { bindings } },
    [candidateId]: {
      id: candidateId,
      annotations: {
        'workers/tag': wrong.version,
        'workers/message': 'Approved code-only ' + wrong.version + ' ' + wrong.commit,
      },
      resources: { bindings },
    },
  },
};
const syntheticRequests = [];
globalThis.fetch = () => assert.fail('Unexpected real network request');
const fetcher = async (url, init) => {
  syntheticRequests.push({ endpoint: new URL(url).pathname, method: init.method });
  let result;
  if (url.endsWith('/deployments')) result = { deployments: [{ versions: [{ version_id: remote.activeId, percentage: 100 }] }] };
  else if (url.endsWith('/versions')) result = { items: [{ id: remote.latestId }] };
  else if (url.endsWith('/settings')) result = { bindings };
  else if (url.includes('/versions/')) result = remote.details[url.split('/').at(-1)];
  else if (url.endsWith('/query')) result = [{ success: true, results: [{ payload: JSON.stringify({ fileAssets: {}, previewAssets: {} }) }] }];
  else if (url.endsWith('/api/public/app-version')) {
    return new Response(JSON.stringify(remote.publicBuild), { headers: {
      'X-Workbench-Version': remote.publicBuild.version,
      'X-Workbench-Commit': remote.publicBuild.commit,
    } });
  } else assert.fail('Unexpected synthetic endpoint: ' + url);
  return new Response(JSON.stringify({ success: true, result }));
};
const readState = (options = {}) => readProductionReleaseState({
  ...options, env: { CLOUDFLARE_API_TOKEN: 'synthetic-token-no-real-credential' }, fetcher,
});
const baseline = await readState();
baseline.protectedTaskState = taskProof;
remote.latestId = candidateId;
const staged = await readState({ candidateVersionId: candidateId });
assert.equal(assertStagedRetainedState(baseline, staged, { candidateVersionId: candidateId }), true);
assert.equal(Object.hasOwn(staged, 'candidateCommit'), false);
assert.equal(Object.hasOwn(staged, 'candidateVersion'), false);

await build({
  stdin: {
    contents: `export {publishRetainedProduction} from ${JSON.stringify(path.join(app, 'scripts/remote-code-release.mjs'))}; export {setRuntime} from 'synthetic-audit-runtime';`,
    resolveDir: app,
  },
  outfile: path.join(artifactDir, 'synthetic-release.mjs'),
  bundle: true, platform: 'node', format: 'esm',
  define: {
    'process.env': JSON.stringify({ UNNC_LEASE_OWNER: 'synthetic-offline-audit' }),
    'process.execPath': JSON.stringify('synthetic-node'),
  },
  plugins: [{
    name: 'isolated-audit-boundaries',
    setup(b) {
      b.onResolve({ filter: /^(synthetic-audit-runtime|node:fs|node:child_process|\.\.\/\.\.\/cloud-backup\/lease\.mjs|\.\/retain-production-assets\.mjs|\.\/production-release-state\.mjs|\.\/production-task-preflight\.mjs)$/ }, args => ({ path: args.path, namespace: 'audit' }));
      b.onLoad({ filter: /.*/, namespace: 'audit' }, args => {
        const bridge = "import {getRuntime} from 'synthetic-audit-runtime';";
        const modules = {
          'synthetic-audit-runtime': "let runtime;export function setRuntime(value){runtime=value;}export function getRuntime(){if(!runtime)throw new Error('Missing synthetic runtime');return runtime;}",
          'node:fs': bridge + 'export default {mkdirSync:(...a)=>getRuntime().mkdir(...a),writeFileSync:(...a)=>getRuntime().write(...a),readFileSync:()=>getRuntime().forbidden(),appendFileSync:()=>getRuntime().forbidden()};',
          'node:child_process': bridge + 'export const spawnSync=(...a)=>getRuntime().spawn(...a);',
          '../../cloud-backup/lease.mjs': bridge + 'export const lease=(...a)=>getRuntime().lease(...a);',
          './retain-production-assets.mjs': bridge + 'export const prepareRetainedAssets=()=>getRuntime().forbidden();',
          './production-release-state.mjs': bridge + 'export const readProductionReleaseState=(...a)=>getRuntime().readState(...a);export const assertStagedRetainedState=(...a)=>getRuntime().assertStaged(...a);export const assertSameRetainedState=(...a)=>getRuntime().assertSame(...a);',
          './production-task-preflight.mjs': bridge + 'export const readProductionTaskState=()=>getRuntime().readTaskState();export const assertProductionTaskStateUnchanged=(...a)=>getRuntime().assertTaskState(...a);',
        };
        assert.ok(modules[args.path], 'Missing synthetic boundary');
        return { contents: modules[args.path] };
      });
    },
  }],
});
const { publishRetainedProduction, setRuntime } = await import(pathToFileURL(path.join(artifactDir, 'synthetic-release.mjs')));
const commands = [], writes = [], logs = [], leaseCalls = [];
const forbidden = () => assert.fail('Unexpected real file/build/upload action');
setRuntime({
  forbidden,
  mkdir(directory) { writes.push({ directory }); },
  write(file, body) { writes.push({ file, config: JSON.parse(body) }); },
  async lease(action, owner) { leaseCalls.push({ action, owner }); },
  readState,
  async readTaskState() { return taskProof; },
  assertStaged: assertStagedRetainedState,
  assertSame: assertSameRetainedState,
  assertTaskState: assertProductionTaskStateUnchanged,
  spawn(command, args) {
    commands.push({ command, args });
    if (command === 'git') {
      assert.deepEqual(args, ['ls-remote', 'origin', 'refs/heads/main']);
      return { status: 0, stdout: approved.commit + '\trefs/heads/main\n' };
    }
    assert.equal(command, 'synthetic-node');
    assert.equal(args[2], 'deploy');
    const rollback = args[3] === oldId + '@100%';
    assert.ok(rollback || args[3] === candidateId + '@100%');
    remote.activeId = rollback ? oldId : candidateId;
    remote.publicBuild = rollback ? old : wrong;
    return { status: 0, stdout: '' };
  },
});
const originalLog = console.log;
console.log = value => logs.push(String(value));
let failure;
try {
  await publishRetainedProduction({
    build: forbidden, patchConfig: forbidden,
    expectedVersion: approved.version, expectedCommit: approved.commit,
    stagedBaseline: baseline, stagedVersionId: candidateId,
    verifyPublicRelease: async () => {
      assert.equal(remote.activeId, candidateId, 'Wrong candidate reached selection before public verification');
      if (remote.publicBuild.commit !== approved.commit)
        throw new Error('Synthetic public verification rejected wrong commit after selection');
    },
  });
  assert.fail('Wrong candidate should fail final verification');
} catch (error) {
  failure = { message: error.message, code: error.code ?? null };
} finally {
  console.log = originalLog;
}
assert.match(failure.message, /wrong commit after selection/);
const selections = commands.filter(c => c.args[2] === 'deploy').map(c => c.args[3]);
assert.deepEqual(selections, [candidateId + '@100%', oldId + '@100%']);
assert.equal(logs.some(log => log.includes('"rollback-verified"')), true);
const outcome = {
  auditedBaseline: '4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05',
  executionHead,
  executionWorktreeStatus,
  applicationSource: '8fbc417a2677023458b413c7c09378c437a155d5',
  realNetworkRequests: 0,
  realProcessDeployments: 0,
  resourcesOrCredentialsRead: false,
  approved, wrongCandidate: wrong, candidateAnnotations: remote.details[candidateId].annotations,
  stagedGuardAcceptedWrongCandidate: true,
  candidateCommitProjected: Object.hasOwn(staged, 'candidateCommit'),
  candidateVersionProjected: Object.hasOwn(staged, 'candidateVersion'),
  selections, failure,
  finalActiveVersion: remote.activeId,
  rollbackVerified: logs.some(log => log.includes('"rollback-verified"')),
  syntheticTransportCalls: syntheticRequests.length,
  validatorMatrix: ['1.0', 'v0.5.13', 'v0.5.13-rc.1', 'v0.5.13+build.1'].map(version => ({
    version, release: validReleaseVersion(version), state: validStateVersion(version),
  })),
};
fs.writeFileSync(path.join(artifactDir, 'repro-result.json'), JSON.stringify(outcome, null, 2) + '\n');
fs.writeFileSync(path.join(artifactDir, 'repro-orchestration-log.json'), JSON.stringify({ commands, writes, logs, leaseCalls, syntheticRequests }, null, 2) + '\n');
console.log(JSON.stringify(outcome, null, 2));
