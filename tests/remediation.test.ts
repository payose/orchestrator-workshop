import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BROKEN_VERSION, HEALTHY_VERSION, scriptedModel, type Scenario } from '../orchestrator/src/fixtures.ts';
import { correlate } from '../orchestrator/src/correlate.ts';
import { investigateIncident } from '../orchestrator/src/incident.ts';
import { executeRemediation, parseApproval, proposeRemediation, type Proposal } from '../orchestrator/src/remediation.ts';
import { verifyInvestigation } from '../orchestrator/src/verify.ts';
import { seeded } from './helpers.ts';

async function propose(scenario: Scenario = 'healthy') {
  const db = await seeded();
  const investigation = await investigateIncident({ infer: scriptedModel(scenario), db });
  return proposeRemediation(db, await verifyInvestigation(db, investigation), investigation.correlation);
}

const proposal: Proposal = { action: 'rollback', target: { release: 'v1', versionId: HEALTHY_VERSION }, reason: 'v2 is suspected', evidence: [] };

test('propose: a verified correlation proposes rolling back the suspect, with its caveat and evidence', async () => {
  const result = await propose();
  assert.ok(!('skipped' in result));
  assert.equal(result.action, 'rollback');
  assert.deepEqual(result.target, { release: 'v1', versionId: HEALTHY_VERSION });
  assert.match(result.reason, /v2 is the only deployment between the last success and the first failure\. Suspected from timing, not proven/);
  assert.deepEqual(result.evidence, [
    '[telemetry] verified: failures began after 2026-11-04T09:01:00.000Z and by 2026-11-04T10:00:00.000Z',
    `[deployment] verified: v2 (${BROKEN_VERSION.slice(0, 8)}) deployed 2026-11-04T09:30:00.000Z`,
    'while v1 (11111111) served: 3 requests, no HTTP 5xx',
    'since v2 was deployed: 2 of 4 requests returned HTTP 5xx',
  ]);
});

test('propose: nothing is proposed without a suspect', async () => {
  assert.deepEqual(await propose('specialist-failure'), { skipped: 'No suspect: no specialist reported the deployment history.' });
});

test('propose: nothing is proposed when the correlation rests on an unverified claim', async () => {
  const db = await seeded();
  const finding = (key: string, conclusion: string) => ({ key, status: 'succeeded' as const, stepsUsed: 1, conclusion, error: null });
  // The deployment specialist misreports when v2 shipped; the timing still "fits", but the verifier rejects it.
  const findings = [
    finding('telemetry', 'Last success: 2026-11-04T09:01:00.000Z\nFirst failure: 2026-11-04T10:00:00.000Z'),
    finding('deployment', `${HEALTHY_VERSION} v1 2026-11-04T08:00:00.000Z\n${BROKEN_VERSION} v2 2026-11-04T09:45:00.000Z`),
  ];
  const verified = await verifyInvestigation(db, { status: 'succeeded', findings, merged: [], elapsedMs: 0 });
  const correlation = correlate(findings);
  assert.equal(correlation.suspect?.release, 'v2');
  assert.deepEqual(await proposeRemediation(db, verified, correlation), { skipped: 'The correlation rests on claims stage 4 did not verify: when v2 was deployed.' });
});

test('approve: only "y" or "yes" approves; everything else rejects', () => {
  for (const answer of ['y', 'Y', 'yes', 'YES', ' yes\n']) assert.equal(parseApproval(answer), 'approved', JSON.stringify(answer));
  for (const answer of ['', '\n', 'n', 'no', 'N', 'yep', 'ok', 'y es', 'approve']) assert.equal(parseApproval(answer), 'rejected', JSON.stringify(answer));
});

test('execute: runs only after approval, and only simulates', () => {
  assert.throws(() => executeRemediation(proposal, 'rejected'), /not approved; refusing to execute/);
  assert.match(executeRemediation(proposal, 'approved'), /^Simulated rollback to v1 .*No Cloudflare deployment was changed\.$/);
});
