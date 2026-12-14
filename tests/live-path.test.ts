// The live code path without the network: the real quote API writes evidence,
// and the orchestrator reaches that evidence and the model through the same
// Cloudflare REST adapters live mode uses, served by a fake Cloudflare API.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalDatabase } from '../db/local.ts';
import { d1Rest, workersAiRest } from '../orchestrator/src/cloudflare.ts';
import { investigateIncident } from '../orchestrator/src/incident.ts';
import { proposeRemediation } from '../orchestrator/src/remediation.ts';
import { connectEvidence, connectModel, DEFAULT_MODEL, parseOptions } from '../orchestrator/src/runtime.ts';
import { verifyInvestigation } from '../orchestrator/src/verify.ts';
import { fakeCloudflare, quote, quoteEnv } from './helpers.ts';

const V1 = '0a0a0a0a-0000-4000-8000-000000000001';
const V2 = '0b0b0b0b-0000-4000-8000-000000000002';
const ENV = { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'token', D1_DATABASE_ID: 'db-1' };
const live = parseOptions(['--live']);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

// The live sequence in miniature: v1 ships and serves traffic, then v2 ships and serves traffic.
// The quote API stamps each request with the real time, so the deploy times are real too.
async function quoteApiEvidence() {
  const db = createLocalDatabase();
  const v1 = quoteEnv(db, 'v1', V1, new Date(Date.now() - 60_000).toISOString());
  for (const orderType of ['standard', 'priority', 'standard']) await quote(v1, orderType);
  await sleep(5);
  const v2 = quoteEnv(db, 'v2', V2, now());
  await sleep(5);
  for (const orderType of ['standard', 'priority', 'priority', 'standard']) await quote(v2, orderType);
  return db;
}

test('live path: quote API evidence -> Workers AI + D1 over REST -> correlated, verified rollback proposal', async () => {
  const cloudflare = fakeCloudflare(await quoteApiEvidence());
  const infer = connectModel(live, ENV, cloudflare.fetch);
  const db = await connectEvidence(live, ENV, cloudflare.fetch);

  const investigation = await investigateIncident({ infer, db });
  assert.equal(investigation.correlation.suspect?.versionId, V2);
  const verified = await verifyInvestigation(db, investigation);
  assert.equal(verified.status, 'succeeded');
  assert.equal(verified.confidence, 1);
  const proposal = await proposeRemediation(db, verified, investigation.correlation);
  assert.ok(!('skipped' in proposal));
  assert.deepEqual(proposal.target, { release: 'v1', versionId: V1 });
  assert.deepEqual(proposal.evidence.slice(2), ['while v1 (0a0a0a0a) served: 3 requests, no HTTP 5xx', 'since v2 was deployed: 2 of 4 requests returned HTTP 5xx']);

  // Every request went to the account's REST endpoints, with function-calling tool schemas.
  const ai = cloudflare.requests.filter((request) => request.path === `/ai/run/${DEFAULT_MODEL}`);
  assert.ok(ai.length >= 5);
  assert.ok(ai.every((request) => (request.body.tools as Array<{ type: string }>).every((tool) => tool.type === 'function')));
  assert.ok(cloudflare.requests.some((request) => request.path === '/d1/database/db-1/query'));
  assert.ok(cloudflare.requests.every((request) => request.path.startsWith('/ai/run/') || request.path === '/d1/database/db-1/query'));
});

test('live mode: WORKERS_AI_MODEL picks the model, and stage 1 sends no tools', async () => {
  const cloudflare = fakeCloudflare(createLocalDatabase());
  const infer = connectModel(live, { ...ENV, WORKERS_AI_MODEL: '@cf/test/model' }, cloudflare.fetch);
  const reply = await infer([{ role: 'user', content: 'hello' }], []);
  assert.equal(reply.kind, 'answer');
  assert.deepEqual(cloudflare.requests, [{ path: '/ai/run/@cf/test/model', body: { messages: [{ role: 'user', content: 'hello' }], max_tokens: 1024 } }]);
});

test('live mode fails fast without configuration and never falls back to fixtures', async () => {
  assert.throws(() => connectModel(live, {}), /Live mode needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN/);
  await assert.rejects(connectEvidence(live, { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' }), /Live mode needs D1_DATABASE_ID/);
  assert.throws(() => connectModel(live, { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: '\x1b[200~tok' }), /CLOUDFLARE_API_TOKEN contains invisible/);
  assert.throws(() => parseOptions(['--live', '--scenario', 'hallucination']), /only applies to local mode/);
  assert.throws(() => parseOptions(['--scenario', 'nope']), /--scenario must be one of/);
});

test('Cloudflare API errors surface with their status and message', async () => {
  const cloudflare = fakeCloudflare(createLocalDatabase());
  const account = { accountId: 'acct', apiToken: 'wrong', fetch: cloudflare.fetch };
  await assert.rejects(workersAiRest(account).run('@cf/m', {}), /HTTP 403 for \/ai\/run\/@cf\/m: Authentication error \(10000\)/);
  await assert.rejects(d1Rest(account, 'db-1').prepare('SELECT 1').bind().all(), /HTTP 403/);
});
