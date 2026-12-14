import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correlate, readDeployments, readTime } from '../orchestrator/src/correlate.ts';
import { getFailureWindow, listDeployments, queryQuoteEvents } from '../orchestrator/src/evidence.ts';
import { BROKEN_VERSION, HEALTHY_VERSION, scriptedModel } from '../orchestrator/src/fixtures.ts';
import { investigateIncident } from '../orchestrator/src/incident.ts';
import type { Finding } from '../orchestrator/src/orchestrate.ts';
import { seeded } from './helpers.ts';

const finding = (key: string, conclusion: string): Finding => ({ key, status: 'succeeded', stepsUsed: 2, conclusion, error: null });
const TELEMETRY = finding('telemetry', 'Failing order types: priority\nLast success: 2026-11-04T09:01:00.000Z\nFirst failure: 2026-11-04T10:00:00.000Z');
const deployments = (...lines: string[]) => finding('deployment', lines.join('\n'));
const V1 = `${HEALTHY_VERSION} v1 2026-11-04T08:00:00.000Z`;
const V2 = `${BROKEN_VERSION} v2 2026-11-04T09:30:00.000Z`;

test('neither specialist can see the other half of the evidence', async () => {
  const db = await seeded();
  const telemetry = JSON.stringify([await getFailureWindow(db), await queryQuoteEvents(db)]);
  assert.doesNotMatch(telemetry, /release|version|v1|v2|11111111|22222222/);
  for (const row of await listDeployments(db)) assert.deepEqual(Object.keys(row), ['version_id', 'release', 'deployed_at']);
});

test('the orchestrator names the deployment inside the failure window, as a correlation', () => {
  const correlation = correlate([TELEMETRY, deployments(V2, V1)]);
  assert.equal(correlation.suspect?.versionId, BROKEN_VERSION);
  assert.equal(correlation.previous?.versionId, HEALTHY_VERSION);
  assert.deepEqual(correlation.deployments.map((d) => d.release), ['v1', 'v2']); // sorted by time, whatever the reported order
  assert.match(correlation.summary.join(' '), /correlation in time, not proof that v2 caused the failures/);
});

test('neither specialist alone produces a suspect', () => {
  assert.equal(correlate([TELEMETRY]).suspect, null);
  assert.deepEqual(correlate([TELEMETRY]).summary, ['No suspect: no specialist reported the deployment history.']);
  assert.equal(correlate([deployments(V1, V2)]).suspect, null);
  assert.deepEqual(correlate([deployments(V1, V2)]).summary, ['No suspect: no specialist reported when failures began.']);
});

test('a deployment outside the window is not a suspect, and two inside it are ambiguous', () => {
  const late = finding('telemetry', 'Last success: 2026-11-04T09:45:00.000Z\nFirst failure: 2026-11-04T10:00:00.000Z');
  assert.deepEqual(correlate([late, deployments(V1, V2)]).summary, ['No suspect: no deployment falls between the last success and the first failure.']);
  const early = finding('telemetry', 'Last success: none\nFirst failure: 2026-11-04T10:00:00.000Z');
  assert.deepEqual(correlate([early, deployments(V1, V2)]).summary, ['No suspect: 2 deployments (v1, v2) fall between the last success and the first failure.']);
});

test('the end-to-end investigation correlates both specialists; a failed specialist leaves no suspect', async () => {
  const db = await seeded();
  assert.equal((await investigateIncident({ infer: scriptedModel(), db })).correlation.suspect?.release, 'v2');
  assert.equal((await investigateIncident({ infer: scriptedModel('specialist-failure'), db })).correlation.suspect, null);
});

test('times and deployment lines are read leniently and normalized to ISO 8601', () => {
  assert.equal(readTime('First failure: 2026-11-04 10:00:00', 'first failure'), '2026-11-04T10:00:00.000Z');
  assert.equal(readTime('last success - none', 'last success'), null);
  assert.equal(readTime('nothing here', 'first failure'), undefined);
  assert.deepEqual(readDeployments(`${BROKEN_VERSION.toUpperCase().replaceAll('-', '‑')} v2 2026-11-04T09:30:00Z`), [
    { versionId: BROKEN_VERSION, release: 'v2', deployedAt: '2026-11-04T09:30:00.000Z' },
  ]);
});
