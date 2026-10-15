// 发布到 unncstudy.online。
//   node scripts/publish-cloud.mjs                 只列出与上次发布的差异，不上传
//   node scripts/publish-cloud.mjs --yes           已停用：不再导入本地学习目录
//   node scripts/publish-cloud.mjs --code-only --yes  只发布代码，沿用上次上传的资料和快照
import fs from 'node:fs';
import { createReviewedMigrationRunner } from './production-migration-ledger.mjs';
import { loadReviewedMigrationExecution } from './reviewed-migration-execution.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertLocalStudyWebsiteImportAllowed } from './local-study-website-policy.mjs';
import { lease } from '../../cloud-backup/lease.mjs';
import { verifyPublicRelease as verifyRelease } from './public-release-verification.mjs';
import {
  readProductionAssetUrls,
  verifyProductionEntrypoints,
} from './production-entry-verification.mjs';
import {
  migrateTaskSchema,
  migrateAccountSchema,
  migratePasswordResetSchema,
  migrateStage2Schema,
} from './migrate-cloud.mjs';
import {
  readCurrentVersion,
  readBuildCommit,
} from '../build/version-plugin.mjs';
const args = process.argv.slice(2),
  yes = args.includes('--yes'),
  codeOnly = args.includes('--code-only'),
  retainProductionAssets = args.includes('--retain-production-assets');
const approve1_0Bindings = process.env.UNNC_APPROVE_1_0_BINDINGS === 'true';
let reviewedStage2Promise;
function reviewedStage2ForPublish() {
  if (!approve1_0Bindings) return null;
  reviewedStage2Promise ??= loadReviewedMigrationExecution({
    configPath: 'dist/server/wrangler.json',
    production: true,
    review: {
      sourceRevision: readBuildCommit({ required: true }),
    },
  });
  return reviewedStage2Promise;
}
if (retainProductionAssets) {
  if (
    !approve1_0Bindings ||
    args.length !== 3 ||
    new Set(args).size !== 3 ||
    !yes ||
    !codeOnly
  )
    throw new Error(
      '1.0 retained release requires the explicit binding opt-in and three operator flags',
    );
  const { patchConfig } = await import('./patch-production-config.mjs');
  const { publishOperatorRetainedProduction } =
    await import('./remote-code-release.mjs');
  const { registerReviewedResourceBindingDelta } =
    await import('./reviewed-resource-binding-delta.mjs');
  const {
    createProductionResourceMetadataReader,
    createProductionBucketInventoryReader,
  } = await import('./production-resource-metadata-reader.mjs');
  build();
  patchConfig({ approve1_0Bindings });
  const reviewed = await reviewedStage2ForPublish();
  if (!reviewed?.bindingDeltaProposal || !reviewed.bindingDeltaRoot)
    throw new Error(
      'Independent 1.0 binding actions unavailable; release closed',
    );
  const request = (url, init) =>
    fetch(url, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN,
      },
    });
  const bindingDelta = {
    proposal: reviewed.bindingDeltaProposal,
    authority: registerReviewedResourceBindingDelta({
      actionApprovalRoot: reviewed.bindingDeltaRoot,
      inventoryReader: createProductionBucketInventoryReader({ request }),
    }),
    reader: createProductionResourceMetadataReader({ request }),
  };
  await publishOperatorRetainedProduction({
    expectedCommit: readBuildCommit({ required: true }),
    expectedVersion: readCurrentVersion(),
    build() {},
    patchConfig() {},
    request,
    bindingDelta,
    assertLease: async () => {
      await reviewed.lease('renew', reviewed.leaseOwner);
      await reviewed.assertLease();
    },
    migrate: async () =>
      console.log(
        '1.0迁移账本回读：' +
          JSON.stringify(await migrateStage2Schema(reviewed)),
      ),
    verifyPublicRelease,
  });
  process.exit(0);
}
// Reject old automated commands before reading sources, building or contacting services.
if (yes && !codeOnly) assertLocalStudyWebsiteImportAllowed();
const { patchConfig } = await import('./patch-production-config.mjs');
const { collect, prepare } = await import('./prepare-cloud.mjs');
const state = '.sites-runtime/cloud',
  snapshotFile = path.join(state, 'snapshot.json'),
  privateDir = 'dist/client/__private';
const previous = fs.existsSync(snapshotFile)
  ? JSON.parse(fs.readFileSync(snapshotFile, 'utf8'))
  : null;
const wrangler = (...a) =>
  run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...a]);
function run(cmd, a, env = {}) {
  const r = spawnSync(cmd, a, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error('命令失败：' + a.slice(0, 3).join(' '));
}
function diff() {
  const next = collect(),
    old = previous?.fileAssets || {},
    now = next.fileAssets;
  const added = Object.keys(now).filter((p) => !old[p]),
    changed = Object.keys(now).filter(
      (p) => old[p] && old[p].url !== now[p].url,
    ),
    removed = Object.keys(old).filter((p) => !now[p]);
  const oq = new Map((previous?.questions || []).map((q) => [q.id, q])),
    questions = next.data.questions.filter((q) => {
      const o = oq.get(q.id);
      return (
        !o ||
        o.mastery !== q.mastery ||
        o.next !== q.next ||
        o.question !== q.question ||
        o.active !== q.active
      );
    });
  const key = (t) => t.id || t.notion,
    ot = new Map((previous?.tasks || []).map((t) => [key(t), t])),
    nt = new Map(next.data.tasks.map((t) => [key(t), t]));
  const tasks = {
    added: [...nt.keys()].filter((k) => !ot.has(k)),
    removed: [...ot.keys()].filter((k) => !nt.has(k)),
    changed: [...nt.keys()].filter(
      (k) =>
        ot.has(k) &&
        (ot.get(k).due !== nt.get(k).due ||
          ot.get(k).completed !== nt.get(k).completed),
    ),
  };
  const { notionReadAt, localAlignedAt } = next.data.sync,
    notionStale =
      !!localAlignedAt &&
      (!notionReadAt ||
        Date.parse(notionReadAt) <
          Date.parse(localAlignedAt.replace(' ', 'T') + ':00+08:00'));
  return {
    added,
    changed,
    removed,
    questions,
    tasks,
    notionStale,
    notionReadAt,
    localAlignedAt,
  };
}
function report(d) {
  const list = (title, items) =>
    items.length
      ? `${title}（${items.length}）：\n${items.map((i) => '  - ' + i).join('\n')}`
      : `${title}：无`;
  return [
    `上次导入：${previous?.importedAt || '未记录'}`,
    list('新增资料', d.added),
    list('变更资料', d.changed),
    list('移除资料', d.removed),
    `回忆题变化：${d.questions.length} 题${
      d.questions.length
        ? '（' +
          d.questions
            .slice(0, 12)
            .map((q) => q.id)
            .join('、') +
          (d.questions.length > 12 ? ' 等' : '') +
          '）'
        : ''
    }`,
    `任务：新增 ${d.tasks.added.length}，移除 ${d.tasks.removed.length}，截止或完成状态变化 ${d.tasks.changed.length}`,
    d.notionStale
      ? `⚠ Notion 任务快照（${d.notionReadAt || '无'}）早于本地任务对齐（${d.localAlignedAt}），快照中的截止时间可能覆盖较新的本地记录。`
      : 'Notion 任务快照不早于本地任务对齐。',
  ].join('\n');
}
// 新构建会清空 dist；保留上次快照引用的资料，避免导入新快照前出现短暂缺文件。
function privateAssets() {
  return [
    ...new Map(
      [
        ...Object.values(previous?.fileAssets || {}),
        ...Object.values(previous?.previewAssets || {}),
      ].map((asset) => [asset.url, asset]),
    ).values(),
  ];
}
function backupPrivate(strict) {
  if (!previous) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unncstudy-private-'));
  for (const { url } of privateAssets()) {
    const from = path.join('dist/client', url);
    if (!fs.existsSync(from)) {
      if (strict)
        throw new Error(
          '上次发布的资料缓存不完整，已停止；不得重新导入本地资料：' + url,
        );
      continue;
    }
    fs.mkdirSync(path.dirname(path.join(dir, url)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, url));
  }
  return dir;
}
function restorePrivate(dir) {
  if (!dir || !fs.existsSync(path.join(dir, '__private'))) return;
  fs.cpSync(path.join(dir, '__private'), privateDir, { recursive: true });
  fs.rmSync(dir, { recursive: true, force: true });
}
function build() {
  readBuildCommit({ required: true });
  run(process.execPath, ['scripts/run-framework.mjs', 'build'], {
    CLOUDFLARE_DEPLOY: '1',
  });
}
async function assertPublishLease(reviewedStage2) {
  if (approve1_0Bindings && !process.env.UNNC_LEASE_OWNER)
    throw new Error('正式迁移必须在共享D1租约下进行');
  if (process.env.UNNC_LEASE_OWNER) {
    const runLease = approve1_0Bindings
      ? (reviewedStage2 ?? (await reviewedStage2ForPublish())).lease
      : lease;
    await runLease('renew', process.env.UNNC_LEASE_OWNER);
    await runLease('assert', process.env.UNNC_LEASE_OWNER);
  }
}
function readWranglerJson(args) {
  const result = spawnSync(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', ...args],
    { encoding: 'utf8', env: process.env },
  );
  if (result.status !== 0)
    throw new Error('发布只读预检失败：' + args.slice(0, 3).join(' '));
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error('发布只读预检未返回有效JSON，停止');
  }
}
async function migrateBeforeDeploy({ reviewedStage2 = null } = {}) {
  if (
    approve1_0Bindings &&
    (!reviewedStage2 ||
      typeof reviewedStage2.query !== 'function' ||
      typeof reviewedStage2.assertLease !== 'function' ||
      typeof reviewedStage2.lease !== 'function' ||
      reviewedStage2.sourceRevision !== readBuildCommit({ required: true }))
  )
    throw new Error('1.0迁移缺少匹配候选SHA的独立审批、DB与关闭围栏端口，停止');
  if (approve1_0Bindings)
    await createReviewedMigrationRunner(reviewedStage2).inspect();
  if (!process.env.UNNC_LEASE_OWNER)
    throw new Error('正式迁移必须在共享D1租约下进行');
  await assertPublishLease(reviewedStage2);
  const legacyMigrationOptions = approve1_0Bindings
    ? { query: reviewedStage2.query, assertLease: reviewedStage2.assertLease }
    : undefined;
  const names = readWranglerJson([
    'secret',
    'list',
    '--config',
    'dist/server/wrangler.json',
    '--format',
    'json',
  ]);
  if (
    !Array.isArray(names) ||
    ![
      'REGISTRATION_PASSWORD_HASH',
      'LOGIN_PASSWORD_HASH',
      'SESSION_SECRET',
    ].every((name) => names.some((s) => s.name === name))
  )
    throw new Error('正式认证Secret未配置完整，停止发布；未读取Secret值');
  const recovery = readWranglerJson([
    'd1',
    'time-travel',
    'info',
    'DB',
    '--config',
    'dist/server/wrangler.json',
    '--json',
  ]);
  if (typeof recovery.bookmark !== 'string' || !recovery.bookmark)
    throw new Error('未取得迁移前恢复书签，停止');
  console.log('迁移前D1恢复书签：' + recovery.bookmark);
  console.log(
    '新增表迁移回读：' +
      JSON.stringify(await migrateTaskSchema(legacyMigrationOptions)),
  );
  console.log(
    '账号与正文迁移回读：' +
      JSON.stringify(await migrateAccountSchema(legacyMigrationOptions)),
  );
  console.log(
    '一次性重置票据迁移回读：' +
      JSON.stringify(await migratePasswordResetSchema(legacyMigrationOptions)),
  );
  if (approve1_0Bindings)
    console.log(
      '1.0迁移账本回读：' +
        JSON.stringify(await migrateStage2Schema(reviewedStage2)),
    );
  let notionSecret = 'unknown';
  try {
    const names = readWranglerJson([
      'secret',
      'list',
      '--config',
      'dist/server/wrangler.json',
      '--format',
      'json',
    ]);
    if (Array.isArray(names))
      notionSecret = names.some((s) => s.name === 'NOTION_TOKEN')
        ? 'present'
        : 'absent';
  } catch {
    /* Credential metadata is optional; never infer successful Notion access. */
  }
  console.log(
    'Worker NOTION_TOKEN Secret名称检查：' +
      notionSecret +
      '；未读取值，持续连接仍需admin实测。',
  );
}
async function verifyPublicRelease() {
  const { domain } = JSON.parse(
    fs.readFileSync('data/cloud-settings.json', 'utf8'),
  );
  const expectedVersion = readCurrentVersion();
  const expectedCommit = readBuildCommit({ required: true });
  await verifyRelease({
    domain,
    expectedVersion,
    expectedCommit,
  });
  const entries = await verifyProductionEntrypoints({
    domain,
    expectedVersion,
    expectedCommit,
    privateAssetUrls: await readProductionAssetUrls(),
  });
  console.log(
    'PRODUCTION_ENTRY_VERIFIED=' +
      JSON.stringify({
        version: expectedVersion,
        commit: expectedCommit,
        ...entries,
      }),
  );
}

if (codeOnly) {
  if (!previous) throw new Error('还没有完整发布过，不能只发布代码。');
  console.log(
    '只发布代码：沿用上次导入（' +
      (previous.importedAt || '时间未记录') +
      '）的资料与快照。',
  );
  if (!yes) {
    console.log('确认后加 --yes 执行。');
    process.exit(0);
  }
  const kept = backupPrivate(true);
  build();
  restorePrivate(kept);
  patchConfig({ approve1_0Bindings });
  const missing = privateAssets().filter(
    (a) => !fs.existsSync(path.join('dist/client', a.url)),
  );
  if (missing.length)
    throw new Error(`缺少 ${missing.length} 份上次发布的资料，已停止。`);
  await assertPublishLease();
  await migrateBeforeDeploy({
    reviewedStage2: await reviewedStage2ForPublish(),
  });
  wrangler('deploy', '--config', 'dist/server/wrangler.json');
  await verifyPublicRelease();
  console.log('代码已发布；资料与快照未改变。');
} else {
  const d = diff();
  console.log(report(d));
  if (!yes) {
    console.log('\n以上为本地差异预览。本地资料导入网站已停用；不会上传。');
    process.exit(0);
  }
  const kept = backupPrivate(false);
  build();
  restorePrivate(kept);
  prepare();
  await assertPublishLease();
  await migrateBeforeDeploy({
    reviewedStage2: await reviewedStage2ForPublish(),
  });
  wrangler('deploy', '--config', 'dist/server/wrangler.json');
  await assertPublishLease();
  wrangler(
    'd1',
    'execute',
    'DB',
    '--remote',
    '--config',
    'dist/server/wrangler.json',
    '--file',
    path.join(state, 'seed.sql'),
    '-y',
  );
  await verifyPublicRelease();
  const record = `## ${new Date().toISOString()}\n${report(d)}\n\n`;
  fs.appendFileSync(path.join(state, 'publish-log.md'), record);
  console.log(
    '\n已发布并导入新快照；记录追加到 ' + path.join(state, 'publish-log.md'),
  );
}
