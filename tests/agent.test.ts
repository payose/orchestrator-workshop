import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgent, type AgentTool } from '../orchestrator/src/agent.ts';
import { scripted } from './helpers.ts';

const read: AgentTool = { schema: { name: 'read', description: 'Read', parameters: {} }, run: async () => ({ ok: true }) };

test('runAgent returns an answer after a tool observation', async () => {
  const report = await runAgent({ objective: 'Inspect', tools: [read], infer: scripted([{ kind: 'tool', name: 'read', args: {} }, { kind: 'answer', text: 'done' }]) });
  assert.equal(report.status, 'answered');
  assert.equal(report.stepsUsed, 2);
  assert.equal(report.finalAnswer, 'done');
  assert.match(report.messages.find((message) => message.role === 'tool')?.content ?? '', /"ok":true/);
});

test('runAgent turns unknown tools and tool errors into observations', async () => {
  const failing: AgentTool = { schema: { name: 'boom', description: 'Fails', parameters: {} }, run: async () => { throw new Error('kaput'); } };
  const report = await runAgent({
    objective: 'Inspect',
    tools: [failing],
    infer: scripted([{ kind: 'tool', name: 'missing', args: {} }, { kind: 'tool', name: 'boom', args: {} }, { kind: 'answer', text: 'continue' }]),
  });
  const observations = report.messages.filter((message) => message.role === 'tool').map((message) => message.content);
  assert.match(observations[0] ?? '', /Unknown tool: missing/);
  assert.match(observations[1] ?? '', /kaput/);
  assert.equal(report.status, 'answered');
});

test('runAgent stops at the step budget', async () => {
  let n = 0;
  const report = await runAgent({ objective: 'Loop', tools: [read], maxSteps: 3, infer: async () => ({ kind: 'tool', name: 'read', args: { n: n++ } }) });
  assert.equal(report.status, 'step_limit');
  assert.equal(report.stepsUsed, 3);
  assert.equal(report.finalAnswer, null);
});

test('a repeated call is pointed out once, without running the tool again', async () => {
  let runs = 0;
  const counted: AgentTool = { ...read, run: async () => ({ ok: ++runs }) };
  const call = { kind: 'tool' as const, name: 'read', args: {} };
  const report = await runAgent({ objective: 'Inspect', tools: [counted], infer: scripted([call, call, { kind: 'answer', text: 'done' }]) });
  assert.equal(report.status, 'answered');
  assert.equal(report.stepsUsed, 3);
  assert.equal(runs, 1);
  assert.match(report.messages.at(-2)?.content ?? '', /You already called read with these arguments/);
});

test('runAgent stops when the model keeps repeating the same call', async () => {
  const report = await runAgent({ objective: 'Loop', tools: [read], infer: scripted([{ kind: 'tool', name: 'read', args: {} }]) });
  assert.equal(report.status, 'repeated_tool_call');
  assert.equal(report.stepsUsed, 3);
});

test('runAgent puts the system prompt first and context in the opening message', async () => {
  const infer = scripted([{ kind: 'answer', text: 'ok' }]);
  await runAgent({ system: 'Be precise.', objective: 'Count errors', context: 'Since 10:00', tools: [], infer });
  assert.deepEqual(infer.calls[0]?.messages, [
    { role: 'system', content: 'Be precise.' },
    { role: 'user', content: 'Count errors\n\nContext:\nSince 10:00' },
  ]);
});

test('runAgent stops between steps once its signal aborts', async () => {
  const controller = new AbortController();
  const tool: AgentTool = { schema: { name: 'read', description: 'Read', parameters: {} }, run: async () => { controller.abort(new Error('budget spent')); return {}; } };
  await assert.rejects(
    runAgent({ objective: 'Inspect', tools: [tool], signal: controller.signal, infer: scripted([{ kind: 'tool', name: 'read', args: {} }, { kind: 'answer', text: 'never' }]) }),
    /budget spent/,
  );
});
