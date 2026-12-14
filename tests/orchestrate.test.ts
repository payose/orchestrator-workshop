import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Infer } from '../orchestrator/src/agent.ts';
import { scriptedModel } from '../orchestrator/src/fixtures.ts';
import { investigateIncident, OBJECTIVE, SPECIALISTS, SYSTEM_PROMPT } from '../orchestrator/src/incident.ts';
import { investigate, merge, type OrchestratorEvent } from '../orchestrator/src/orchestrate.ts';
import { buildEvidenceTools } from '../orchestrator/src/tools.ts';
import { seeded } from './helpers.ts';

test('specialists run concurrently', { timeout: 2000 }, async () => {
  // Each specialist's first inference waits until both have started; a sequential fork would deadlock.
  let started = 0;
  let release!: () => void;
  const bothStarted = new Promise<void>((resolve) => { release = resolve; });
  const base = scriptedModel();
  const infer: Infer = async (messages, tools) => {
    if (messages.length === 2 && ++started === SPECIALISTS.length) release();
    if (messages.length === 2) await bothStarted;
    return base(messages, tools);
  };
  const result = await investigateIncident({ infer, db: await seeded() });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.findings.map((finding) => finding.status), ['succeeded', 'succeeded']);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const specialistOf = (messages: Parameters<Infer>[0]) => (messages[1]?.content.startsWith('Telemetry') ? 'telemetry' : 'deployment');

test('with artificial delays, the fork takes as long as the slowest specialist, not the sum', { timeout: 5000 }, async () => {
  // Every inference takes 150 ms. Telemetry needs 4 inferences (600 ms), deployment 2 (300 ms).
  // Sequential delegation would take ~900 ms; concurrent delegation ~600 ms.
  const DELAY = 150;
  const spans = new Map<string, { start: number; end: number }>();
  const base = scriptedModel();
  const infer: Infer = async (messages, tools) => {
    const key = specialistOf(messages);
    const span = spans.get(key) ?? { start: performance.now(), end: 0 };
    spans.set(key, span);
    await sleep(DELAY);
    span.end = performance.now();
    return base(messages, tools);
  };

  const started = performance.now();
  const result = await investigateIncident({ infer, db: await seeded() });
  const elapsed = performance.now() - started;

  assert.equal(result.status, 'succeeded');
  const telemetry = spans.get('telemetry')!;
  const deployment = spans.get('deployment')!;
  // The two investigations overlap in time: each started before the other finished.
  assert.ok(deployment.start < telemetry.end && telemetry.start < deployment.end, 'specialist runs must overlap');
  assert.ok(Math.abs(deployment.start - telemetry.start) < DELAY / 2, 'both specialists start together');
  assert.ok(elapsed >= 4 * DELAY - 10, `took ${elapsed.toFixed(0)} ms; must still wait for the slowest specialist`);
  assert.ok(elapsed < 6 * DELAY - 75, `took ${elapsed.toFixed(0)} ms; sequential delegation would take ~${6 * DELAY} ms`);
});

test('a specialist failing mid-investigation does not stop or delay the other', { timeout: 5000 }, async () => {
  // Deployment fails after 50 ms, while telemetry is still working (4 x 100 ms).
  const base = scriptedModel();
  const infer: Infer = async (messages, tools) => {
    if (specialistOf(messages) === 'deployment') {
      await sleep(50);
      throw new Error('Workers AI unavailable');
    }
    await sleep(100);
    return base(messages, tools);
  };
  const events: string[] = [];
  const result = await investigateIncident({
    infer,
    db: await seeded(),
    onEvent: (event) => events.push(`${event.key}:${event.type === 'tool' ? event.result.tool : event.type}`),
  });

  // The failure arrives first, and telemetry keeps calling tools afterwards.
  const failedAt = events.indexOf('deployment:finished');
  assert.ok(failedAt !== -1 && failedAt < events.indexOf('telemetry:queryQuoteEvents'), events.join(', '));
  assert.equal(events.at(-1), 'telemetry:finished');

  const telemetry = result.findings.find((f) => f.key === 'telemetry')!;
  assert.equal(telemetry.status, 'succeeded');
  assert.match(telemetry.conclusion ?? '', /^Total requests: 7\nHTTP 5xx: 2/);
  assert.deepEqual(result.findings.find((f) => f.key === 'deployment'), {
    key: 'deployment', status: 'failed', stepsUsed: null, conclusion: null, error: 'Workers AI unavailable',
  });
  assert.equal(result.status, 'partial');
});

test('specialists get the system prompt, their task, the objective as context, and only their tools', async () => {
  const seen: Array<{ system: string; user: string; tools: string[] }> = [];
  const base = scriptedModel();
  const infer: Infer = async (messages, tools) => {
    if (messages.length === 2) seen.push({ system: messages[0]!.content, user: messages[1]!.content, tools: tools.map((tool) => tool.name) });
    return base(messages, tools);
  };
  await investigateIncident({ infer, db: await seeded() });
  assert.equal(seen.length, 2);
  for (const { system, user } of seen) {
    assert.equal(system, SYSTEM_PROMPT);
    assert.match(user, new RegExp(`Context:\\n${OBJECTIVE}$`));
  }
  assert.deepEqual(seen.map((entry) => entry.tools).sort(), [['getErrorRate', 'getFailureWindow', 'queryQuoteEvents'], ['listDeployments']]);
});

test('a failed specialist does not discard the others', async () => {
  const result = await investigateIncident({ infer: scriptedModel('specialist-failure'), db: await seeded() });
  assert.equal(result.status, 'partial');
  assert.equal(result.findings.find((f) => f.key === 'telemetry')?.status, 'succeeded');
  const deployment = result.findings.find((f) => f.key === 'deployment');
  assert.equal(deployment?.status, 'failed');
  assert.match(deployment?.error ?? '', /scripted failure/);
  assert.ok(result.merged.includes('[deployment] failed: Inference failed: model overloaded (scripted failure)'));
});

test('a specialist that exceeds its time budget is reported timed_out', async () => {
  const slow: Infer = async (messages, tools) => {
    if (messages[1]?.content.startsWith('Deployment')) await new Promise((resolve) => setTimeout(resolve, 100));
    return scriptedModel()(messages, tools);
  };
  const specialists = SPECIALISTS.map((s) => (s.key === 'deployment' ? { ...s, timeoutMs: 10 } : s));
  const result = await investigate({ infer: slow, toolbox: buildEvidenceTools(await seeded()), objective: OBJECTIVE, specialists, system: SYSTEM_PROMPT });
  assert.equal(result.findings.find((f) => f.key === 'deployment')?.status, 'timed_out');
  assert.equal(result.status, 'partial');
});

test('merge labels every line with its specialist and grades completion', () => {
  const ok = { status: 'succeeded' as const, stepsUsed: 2, error: null };
  const failed = { key: 'b', status: 'failed' as const, stepsUsed: null, conclusion: null, error: 'boom' };
  assert.deepEqual(merge([{ key: 'a', conclusion: 'x\ny', ...ok }, failed]), { status: 'partial', merged: ['[a] x', '[a] y', '[b] failed: boom'] });
  assert.equal(merge([failed]).status, 'failed');
  assert.equal(merge([{ key: 'a', conclusion: 'x', ...ok }]).status, 'succeeded');
});

test('events report each specialist starting, calling tools, and finishing', async () => {
  const events: OrchestratorEvent[] = [];
  await investigateIncident({ infer: scriptedModel(), db: await seeded(), onEvent: (event) => events.push(event) });
  const summary = events.map((event) => `${event.key}:${event.type === 'tool' ? event.result.tool : event.type}`);
  assert.deepEqual(summary, [
    'telemetry:started',
    'deployment:started',
    'telemetry:getErrorRate',
    'deployment:listDeployments',
    'telemetry:getFailureWindow',
    'deployment:finished',
    'telemetry:queryQuoteEvents',
    'telemetry:finished',
  ]);
});
