import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BROKEN_VERSION, HEALTHY_VERSION, PRIORITY_FAILURE_A, PRIORITY_FAILURE_B, scriptedModel } from '../orchestrator/src/fixtures.ts';
import { investigateIncident } from '../orchestrator/src/incident.ts';
import type { Investigation } from '../orchestrator/src/orchestrate.ts';
import { buildAssessment, confidenceOf, verifyClaims, verifyInvestigation } from '../orchestrator/src/verify.ts';
import { seeded } from './helpers.ts';

const db = await seeded();
const statuses = async (text: string) => (await verifyClaims(db, text)).map((verdict) => `${verdict.kind}:${verdict.status}`);

test('a mislabelled request is contradicted, a correct one verified', async () => {
  assert.deepEqual(await statuses(`${PRIORITY_FAILURE_A} standard 500\n${PRIORITY_FAILURE_B} priority 500`), ['request:contradicted', 'request:verified']);
});

test('a wrong HTTP status is contradicted', async () => {
  assert.deepEqual(await statuses(`${PRIORITY_FAILURE_A} priority 200`), ['request:contradicted']);
});

test('prose after the last ID does not leak into its claim', async () => {
  assert.deepEqual(await statuses(`${PRIORITY_FAILURE_B} priority 500\nStandard orders are unaffected.`), ['request:verified']);
});

test('typographic hyphens and upper case IDs are normalized', async () => {
  assert.deepEqual(await statuses(`${PRIORITY_FAILURE_A.toUpperCase().replaceAll('-', '‑')} priority 500`), ['request:verified']);
});

test('invented IDs are reported as not found', async () => {
  assert.deepEqual(await statuses('99999999-9999-4999-8999-999999999999 priority 500'), ['request:not_found']);
  assert.deepEqual(await statuses('12345 priority 500\n- 12346 priority 500'), ['request:not_found', 'request:not_found']);
});

test('deployment claims are checked against the release label and deploy time', async () => {
  assert.deepEqual(
    await statuses(`${HEALTHY_VERSION} v1 2026-11-04T08:00:00.000Z\n${BROKEN_VERSION} v2 2026-11-04T09:30:00Z`),
    ['deployment:verified', 'deployment:verified'],
  );
  assert.deepEqual(await statuses(`${BROKEN_VERSION} v1 2026-11-04T09:30:00.000Z`), ['deployment:contradicted']);
  assert.deepEqual(await statuses(`${BROKEN_VERSION} v2 2026-11-04T08:00:00.000Z`), ['deployment:contradicted']);
});

test('the failure pattern and when failures began are compared with the evidence', async () => {
  const claims = (types: string, lastSuccess: string, firstFailure: string) =>
    statuses(`Failing order types: ${types}\nLast success: ${lastSuccess}\nFirst failure: ${firstFailure}`);
  assert.deepEqual(await claims('priority', '2026-11-04T09:01:00.000Z', '2026-11-04T10:00:00.000Z'), ['aggregate:verified', 'timing:verified', 'timing:verified']);
  assert.deepEqual(await claims('priority, standard', 'none', '2026-11-04T10:01:00.000Z'), ['aggregate:contradicted', 'timing:contradicted', 'timing:contradicted']);
});

test('aggregate figures are compared with the evidence', async () => {
  assert.deepEqual(await statuses('Total requests: 7\nHTTP 5xx: 2\nError rate: 28.6%'), ['aggregate:verified', 'aggregate:verified', 'aggregate:verified']);
  assert.deepEqual(await statuses('Total requests: 9\nHTTP 5xx: 3\nError rate: 50%'), ['aggregate:contradicted', 'aggregate:contradicted', 'aggregate:contradicted']);
  assert.deepEqual(await statuses('2 of 7 requests failed, a 28.6% error rate'), ['aggregate:verified']);
});

test('confidence is the verified share, or null when nothing was checkable', async () => {
  assert.equal(confidenceOf([]), null);
  assert.equal(confidenceOf(await verifyClaims(db, `${PRIORITY_FAILURE_A} standard 500\n${PRIORITY_FAILURE_B} priority 500`)), 0.5);
});

test('the assessment separates known facts from uncertain claims', async () => {
  const verdicts = await verifyClaims(db, `${PRIORITY_FAILURE_A} standard 500\n${PRIORITY_FAILURE_B} priority 500`);
  const assessment = buildAssessment([{ key: 'telemetry', verdicts }]);
  assert.equal(assessment.known.length, 1);
  assert.equal(assessment.uncertain.length, 1);
  assert.match(assessment.next[0] ?? '', /1 unsupported claim/);
  assert.match(buildAssessment([]).next[0] ?? '', /No claims were checkable/);
});

test('an accurate investigation is verified with full confidence', async () => {
  const verified = await verifyInvestigation(db, await investigateIncident({ infer: scriptedModel(), db }));
  assert.equal(verified.status, 'succeeded');
  assert.equal(verified.confidence, 1);
  assert.equal(verified.assessment.known.length, 10);
  assert.deepEqual(verified.assessment.uncertain, []);
});

test('a hallucinated claim is contradicted, labelled uncertain, and lowers the grade', async () => {
  const verified = await verifyInvestigation(db, await investigateIncident({ infer: scriptedModel('hallucination'), db }));
  assert.equal(verified.status, 'partial');
  assert.ok(verified.confidence !== null && verified.confidence < 1);
  assert.deepEqual(verified.assessment.uncertain, [
    '[telemetry] request bbbbbbbb is standard (contradicted): Evidence says priority, HTTP 500 at 2026-11-04T10:01:00.000Z.',
  ]);
});

test('the grade is the worse of completion and evidence', async () => {
  const finding = (conclusion: string) => ({ key: 'k', status: 'succeeded' as const, stepsUsed: 1, conclusion, error: null });
  const grade = async (status: Investigation['status'], conclusion: string) =>
    (await verifyInvestigation(db, { status, findings: [finding(conclusion)], merged: [], elapsedMs: 0 })).status;
  assert.equal(await grade('succeeded', `${PRIORITY_FAILURE_A} priority 500`), 'succeeded');
  assert.equal(await grade('partial', `${PRIORITY_FAILURE_A} priority 500`), 'partial'); // evidence fine, a specialist failed
  assert.equal(await grade('succeeded', `${PRIORITY_FAILURE_A} standard 200`), 'failed'); // finished, but nothing checks out
  assert.equal(await grade('succeeded', 'no checkable claims'), 'partial');
});

test('a specialist that finishes without a checkable claim keeps the grade at partial', async () => {
  const finding = (key: string, conclusion: string) => ({ key, status: 'succeeded' as const, stepsUsed: 1, conclusion, error: null });
  const verified = await verifyInvestigation(db, {
    status: 'succeeded',
    findings: [finding('telemetry', `${PRIORITY_FAILURE_A} priority 500`), finding('deployment', 'The deployments are listed above.')],
    merged: [],
    elapsedMs: 0,
  });
  assert.equal(verified.confidence, 1);
  assert.equal(verified.status, 'partial');
  assert.deepEqual(verified.assessment.next, ['deployment finished without a checkable claim; treat that part of the investigation as unverified.']);
});
