// 发布到 unncstudy.online。
//   node scripts/publish-cloud.mjs                 只列出与上次发布的差异，不上传
//   node scripts/publish-cloud.mjs --yes           已停用：不再导入本地学习目录
//   node scripts/publish-cloud.mjs --code-only --yes  只发布代码，沿用上次上传的资料和快照
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertLocalStudyWebsiteImportAllowed } from './local-study-website-policy.mjs';
import { lease } from '../../cloud-backup/lease.mjs';
import {
  migrateTaskSchema,
  migrateAccountSchema,
  migratePasswordResetSchema,
} from './migrate-cloud.mjs';
import {
  readCurrentVersion,
  readBuildCommit,
} from '../build/version-plugin.mjs';
const args = process.argv.slice(2),
  yes = args.includes('--yes'),
  codeOnly = args.includes('--code-only'),
  retainProductionAssets = args.includes('--retain-production-assets');
// Reject old automated commands before reading sources, building or contacting services.
if (yes && !codeOnly) assertLocalStudyWebsiteImportAllowed();
const { patchConfig } = await import('./patch-production-config.mjs');
const { collect, prepare } = retainProductionAssets
  ? { collect: null, prepare: null }
  : await import('./prepare-cloud.mjs');
const state = '.sites-runtime/cloud',
  snapshotFile = path.join(state, 'snapshot.json'),
  privateDir = 'dist/client/__private';
const previous =
  !retainProductionAssets && fs.existsSync(snapshotFile)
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
async function assertPublishLease() {
  if (process.env.UNNC_LEASE_OWNER) {
    await lease('renew', process.env.UNNC_LEASE_OWNER);
    await lease('assert', process.env.UNNC_LEASE_OWNER);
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
async function migrateBeforeDeploy() {
  if (!process.env.UNNC_LEASE_OWNER)
    throw new Error('正式迁移必须在共享D1租约下进行');
  await assertPublishLease();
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
  console.log('新增表迁移回读：' + JSON.stringify(await migrateTaskSchema()));
  console.log(
    '账号与正文迁移回读：' + JSON.stringify(await migrateAccountSchema()),
  );
  console.log(
    '一次性重置票据迁移回读：' +
      JSON.stringify(await migratePasswordResetSchema()),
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
    ),
    expected = readCurrentVersion(),
    expectedCommit = readBuildCommit({ required: true });
  const releaseOrigin = new URL('https://' + domain);
  if (
    releaseOrigin.username ||
    releaseOrigin.password ||
    releaseOrigin.pathname !== '/' ||
    releaseOrigin.search ||
    releaseOrigin.hash
  )
    throw new Error('发布域名格式无效，停止只读验收');
  const exactBuild = (response) =>
    response.headers.get('X-Workbench-Version') === expected &&
    response.headers.get('X-Workbench-Commit') === expectedCommit;
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch(
      new URL('/api/public/app-version', releaseOrigin),
      {
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      },
    );
    const metadata = await response.json().catch(() => null);
    if (
      response.status === 200 &&
      exactBuild(response) &&
      metadata?.version === expected &&
      metadata?.commit === expectedCommit
    ) {
      const login = await fetch(new URL('/auth/login', releaseOrigin), {
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (login.status !== 200 || !exactBuild(login))
        throw new Error('线上登录页与本次构建提交不一致');
      const registration = await fetch(
          new URL('/auth/register', releaseOrigin),
          {
            redirect: 'manual',
            cache: 'no-store',
            signal: AbortSignal.timeout(15000),
          },
        ),
        html = await registration.text();
      const registrationChecks = {
        status200: registration.status === 200,
        exactBuild: exactBuild(registration),
        registrationPasswordRequired:
          /name="registrationPassword"[^>]*required/.test(html),
        passwordMinLength8: html.includes('minlength="8"'),
        productionForm: !html.includes('未发布的隔离预览'),
      };
      console.log(
        '线上注册表单只读诊断：' +
          JSON.stringify({
            status: registration.status,
            checks: registrationChecks,
          }),
      );
      if (Object.values(registrationChecks).some((passed) => !passed))
        throw new Error('线上内测注册表单验证失败');
      const formCookie = registration.headers.get('Set-Cookie') || '';
      if (
        !formCookie.startsWith('__Host-workbench-csrf=') ||
        !formCookie.includes('Secure') ||
        !formCookie.includes('HttpOnly')
      )
        throw new Error('线上注册Cookie验证失败');
      const unauthorized = await fetch(
        new URL('/api/local/history/capabilities', releaseOrigin),
        { redirect: 'manual', signal: AbortSignal.timeout(15000) },
      );
      if (unauthorized.status !== 401)
        throw new Error('线上个人历史权限验证失败');
      const resetGet = (route) =>
        fetch(new URL(route, releaseOrigin), {
          method: 'GET',
          credentials: 'omit',
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        });
      const resetPage = await resetGet('/auth/reset'),
        resetHtml = await resetPage.text(),
        resetCookie = resetPage.headers.get('Set-Cookie') || '',
        resetCsp = resetPage.headers.get('Content-Security-Policy') || '',
        inputs = [...resetHtml.matchAll(/<input\b[^>]*>/gi)].map(
          (match) => match[0],
        ),
        passwordFields = ['password', 'confirmPassword'].every((name) =>
          inputs.some(
            (input) =>
              new RegExp(`\\bname=["']${name}["']`, 'i').test(input) &&
              /\btype=["']password["']/i.test(input) &&
              /\brequired\b/i.test(input) &&
              /\bminlength=["']8["']/i.test(input) &&
              /\bmaxlength=["']128["']/i.test(input),
          ),
        ),
        secureResetCookie =
          /^__Host-workbench-csrf=[a-f0-9]{64}(?:;|$)/.test(resetCookie) &&
          /;\s*Path=\/(?:;|$)/i.test(resetCookie) &&
          /;\s*HttpOnly(?:;|$)/i.test(resetCookie) &&
          /;\s*Secure(?:;|$)/i.test(resetCookie) &&
          /;\s*SameSite=Strict(?:;|$)/i.test(resetCookie);
      if (
        resetPage.status !== 200 ||
        !exactBuild(resetPage) ||
        !passwordFields ||
        !secureResetCookie ||
        !resetPage.headers.get('Cache-Control')?.includes('no-store') ||
        resetPage.headers.get('Referrer-Policy') !== 'no-referrer' ||
        resetPage.headers.get('X-Robots-Tag') !== 'noindex, nofollow' ||
        resetPage.headers.get('X-Content-Type-Options') !== 'nosniff' ||
        !resetCsp.includes("default-src 'none'") ||
        !resetCsp.includes("form-action 'self'") ||
        !resetCsp.includes("frame-ancestors 'none'")
      )
        throw new Error('线上重置页面只读隐私／表单验收失败');
      for (const route of [
        '/auth/reset-accounts',
        '/auth/reset-links',
        '/auth/password-reset',
      ]) {
        const denied = await resetGet(route),
          body = await denied.json().catch(() => null);
        if (
          denied.status !== 401 ||
          !exactBuild(denied) ||
          !body ||
          body.error !== '请先登录工作台' ||
          Object.keys(body).length !== 1 ||
          denied.headers.get('Set-Cookie')
        )
          throw new Error('线上未登录重置管理接口权限／无账户回显验收失败');
      }
      const invalidMarker = 'synthetic-invalid',
        invalid = await resetGet('/auth/reset?token=' + invalidMarker),
        invalidBody = await invalid.text();
      if (
        invalid.status !== 400 ||
        !exactBuild(invalid) ||
        invalidBody.includes(invalidMarker)
      )
        throw new Error('线上重置查询参数格式拒绝／无回显验收失败');
      console.log(
        '线上只读验证：' +
          expected +
          '（' +
          expectedCommit +
          '）' +
          '，登录／注册／重置页200、安全Cookie与重置隐私headers、未登录历史／重置管理接口401、查询参数400且无回显',
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(
    '线上版本与完整提交SHA未回读到本次发布，待核对部署传播／域名',
  );
}

if (retainProductionAssets) {
  if (!codeOnly || !yes)
    throw new Error('远端资料保留发布必须明确使用 --code-only --yes');
  if (
    args.includes('--deploy-retained-version') &&
    (!process.env.UNNC_RETAINED_VERSION_ID ||
      !process.env.UNNC_RETAINED_BASELINE)
  )
    throw new Error('缺少已核验候选版本及保留基线，停止切流；不得重新上传');
  if (
    args.includes('--deploy-retained-version') &&
    args.includes('--stage-retained-version')
  )
    throw new Error('候选上传与切流模式必须分开，停止');
  const { publishRetainedProduction } =
    await import('./remote-code-release.mjs');
  await publishRetainedProduction({
    build,
    patchConfig,
    verifyPublicRelease,
    expectedVersion: readCurrentVersion(),
    expectedCommit: readBuildCommit({ required: true }),
    waitForMainMerge: args.includes('--wait-for-main'),
    stageOnly: args.includes('--stage-retained-version'),
    stagedVersionId: args.includes('--deploy-retained-version')
      ? process.env.UNNC_RETAINED_VERSION_ID
      : null,
    stagedBaseline: args.includes('--deploy-retained-version')
      ? JSON.parse(process.env.UNNC_RETAINED_BASELINE || 'null')
      : null,
  });
} else if (codeOnly) {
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
  patchConfig();
  const missing = privateAssets().filter(
    (a) => !fs.existsSync(path.join('dist/client', a.url)),
  );
  if (missing.length)
    throw new Error(`缺少 ${missing.length} 份上次发布的资料，已停止。`);
  await assertPublishLease();
  await migrateBeforeDeploy();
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
  await migrateBeforeDeploy();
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
