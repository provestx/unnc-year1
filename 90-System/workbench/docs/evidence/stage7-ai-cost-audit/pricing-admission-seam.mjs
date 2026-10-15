import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { calculateDeepSeekCountedTokenCost, DEEPSEEK_CNY_CATALOGUE, requireDeepSeekRequestUpperCost } from '/workspace/ai-cost-audit/90-System/workbench/cloud/pricing-offline/deepseek-cny.mjs';
import { denyNetwork } from '/workspace/ai-cost-audit/90-System/workbench/harness/ai-acceptance/deny-network.mjs';
import { loadProduction, app } from '/workspace/ai-cost-audit/90-System/workbench/harness/ai-acceptance/load-production.mjs';
import { inputFor, manifest } from '/workspace/ai-cost-audit/90-System/workbench/harness/ai-acceptance/suite-data.mjs';
const outbound = denyNetwork();
const now = Date.parse(DEEPSEEK_CNY_CATALOGUE.checkedAt);
const identity = { model: 'deepseek-flash', currency: 'CNY', priceVersion: DEEPSEEK_CNY_CATALOGUE.version };
const counted = calculateDeepSeekCountedTokenCost({ ...identity, inputTokens: 1048576, outputTokens: 1024 }, now);
assert.equal(counted.requestUpperBound, false);
assert.equal(counted.liveEnabled, false);
let offlineRequestCode;
try { requireDeepSeekRequestUpperCost({ ...identity, inputMode: 'text', max_tokens: 1024 }, now); } catch (error) { offlineRequestCode = error.code; }
assert.equal(offlineRequestCode, 'UNPROVEN_REQUEST_BOUND');
const loaded = await loadProduction();
const calls = { approvalGuard: 0, ledgerBegin: 0, ledgerFinish: 0, injectedFetch: 0 };
let integratedAdmissionCode;
try {
  const provider = loaded.modules.deepseek.createDeepSeekDraftProvider({ mode: 'approved_live', live: {
    apiKey: 'SYNTHETIC_NOT_A_CREDENTIAL', maxOutputTokens: 1024,
    approvalGuard: async () => { calls.approvalGuard++; return { approved: true, currency: 'CNY', approvalId: 'SYNTHETIC_APPROVAL_NO_AUTHORITY', reservedCostMicros: counted.costMicros, expiresAt: '2099-01-01T00:00:00.000Z' }; },
    ledger: { begin: async () => { calls.ledgerBegin++; }, finish: async () => { calls.ledgerFinish++; } },
    fetch: async () => { calls.injectedFetch++; throw new Error('OUTBOUND_DISABLED'); },
  } });
  try { await provider.classify(inputFor(manifest.assets.find((a) => a.id === 'text-syn101-positive'))); } catch (error) { integratedAdmissionCode = error.code; }
  assert.equal(integratedAdmissionCode, 'MODEL_DISABLED');
  assert.deepEqual(calls, { approvalGuard: 0, ledgerBegin: 0, ledgerFinish: 0, injectedFetch: 0 });
  assert.equal(outbound.attempted, 0);
} finally { loaded.cleanup(); }
const report = { candidateSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim(), fixedCatalogueTime: now, countedCost: counted, offlineRequestCode, integratedAdmissionCode, callbacks: calls, outbound, providerCalls: 0, realModelAcceptance: 'not_run', tokenCountsUsedOnlyToExerciseRefusal: true };
fs.writeFileSync('/tmp/pricing-harness-audit/pricing-admission-seam.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
