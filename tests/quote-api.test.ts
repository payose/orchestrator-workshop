import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalDatabase } from '../db/local.ts';
import quoteApi from '../quote-api/src/index.ts';
import { quote, quoteEnv } from './helpers.ts';

const V1 = '0a0a0a0a-0000-4000-8000-000000000001';
const V2 = '0b0b0b0b-0000-4000-8000-000000000002';

test('the healthy release prices both order types', async () => {
  const env = quoteEnv(createLocalDatabase(), 'v1', V1, '2026-11-12T08:00:00.000Z');
  const standard = await quote(env, 'standard', 2);
  assert.equal(standard.status, 200);
  assert.deepEqual(await standard.json().then(({ subtotal, shipping, total }: any) => ({ subtotal, shipping, total })), { subtotal: 24, shipping: 5, total: 29 });
  const priority = await quote(env, 'priority', 1);
  assert.equal(priority.status, 200);
  assert.equal(((await priority.json()) as { total: number }).total, 27);
});

test('the broken release fails priority orders only', async () => {
  const env = quoteEnv(createLocalDatabase(), 'v2', V2, '2026-11-12T09:00:00.000Z');
  assert.equal((await quote(env, 'standard')).status, 200);
  const priority = await quote(env, 'priority');
  assert.equal(priority.status, 500);
  assert.equal(((await priority.json()) as { error: string }).error, 'missing shipping rule for priority');
  assert.ok(priority.headers.get('x-request-id'));
});

test('outcomes go to quote_events and versions to deployments, linked only by time', async () => {
  const db = createLocalDatabase();
  const v1 = quoteEnv(db, 'v1', V1, '2026-11-12T08:00:00.000Z');
  const v2 = quoteEnv(db, 'v2', V2, '2026-11-12T09:00:00.000Z');
  await quote(v1, 'priority');
  await quote(v1, 'standard');
  const failed = await quote(v2, 'priority');
  const failedId = failed.headers.get('x-request-id');

  const { results: deployments } = await db.prepare('SELECT version_id, release, deployed_at FROM deployments ORDER BY deployed_at').bind().all();
  assert.deepEqual(deployments.map((row) => ({ ...row })), [
    { version_id: V1, release: 'v1', deployed_at: '2026-11-12T08:00:00.000Z' },
    { version_id: V2, release: 'v2', deployed_at: '2026-11-12T09:00:00.000Z' },
  ]);
  const { results: events } = await db.prepare('SELECT * FROM quote_events').bind().all();
  assert.equal(events.length, 3);
  const { time, ...failure } = { ...events.find((row) => row.id === failedId) };
  assert.deepEqual(failure, { id: failedId, order_type: 'priority', quantity: 1, http_status: 500, error: 'missing shipping rule for priority' });
  assert.ok(!Number.isNaN(Date.parse(String(time))));
});

test('invalid requests are rejected and not logged', async () => {
  const db = createLocalDatabase();
  const env = quoteEnv(db, 'v1', V1, '2026-11-12T08:00:00.000Z');
  assert.equal((await quote(env, 'express')).status, 400);
  assert.equal((await quote(env, 'standard', 0)).status, 400);
  assert.equal((await quoteApi.fetch(new Request('https://quote.test/quote'), env)).status, 404);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM quote_events').bind().all<{ n: number }>()).results[0]?.n, 0);
  const health = await quoteApi.fetch(new Request('https://quote.test/health'), env);
  assert.deepEqual(await health.json(), { status: 'ok', release: 'v1', versionId: V1 });
});
