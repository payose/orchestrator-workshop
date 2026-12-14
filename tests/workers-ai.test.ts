import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgent } from '../orchestrator/src/agent.ts';
import { parseAiReply, toAiMessages, workersAiInference } from '../orchestrator/src/workers-ai.ts';
import { scripted } from './helpers.ts';

test('OpenAI-style tool calls normalize JSON arguments', () => {
  const reply = { choices: [{ message: { tool_calls: [{ function: { name: 'read', arguments: '{"x":1}' } }] } }] };
  assert.deepEqual(parseAiReply(reply), { kind: 'tool', name: 'read', args: { x: 1 } });
});

test('Workers AI tool calls accept object or double-encoded arguments', () => {
  assert.deepEqual(parseAiReply({ tool_calls: [{ name: 'read', arguments: { x: 1 } }] }), { kind: 'tool', name: 'read', args: { x: 1 } });
  assert.deepEqual(parseAiReply({ tool_calls: [{ name: 'read', arguments: JSON.stringify('{"x":1}') }] }), { kind: 'tool', name: 'read', args: { x: 1 } });
  assert.deepEqual(parseAiReply({ tool_calls: [{ name: 'read' }] }), { kind: 'tool', name: 'read', args: {} });
});

test('text replies become answers', () => {
  assert.deepEqual(parseAiReply({ response: 'done' }), { kind: 'answer', text: 'done' });
  assert.deepEqual(parseAiReply({ choices: [{ message: { content: 'done' } }] }), { kind: 'answer', text: 'done' });
  assert.deepEqual(parseAiReply(null), { kind: 'answer', text: '(the model returned no text)' });
});

test('tool calls and results are sent as linked OpenAI-style messages', async () => {
  const report = await runAgent({
    objective: 'Inspect',
    tools: [{ schema: { name: 'read', description: 'Read', parameters: {} }, run: async () => 42 }],
    infer: scripted([{ kind: 'tool', name: 'read', args: { x: 1 }, id: 'abc' }, { kind: 'answer', text: 'done' }]),
  });
  assert.deepEqual(toAiMessages(report.messages).slice(1, 3), [
    { role: 'assistant', content: '', tool_calls: [{ id: 'abc', type: 'function', function: { name: 'read', arguments: '{"x":1}' } }] },
    { role: 'tool', content: '{"ok":true,"output":42}', tool_call_id: 'abc', name: 'read' },
  ]);
  assert.deepEqual(parseAiReply({ tool_calls: [{ id: 'xyz', name: 'read', arguments: {} }] }), { kind: 'tool', name: 'read', args: {}, id: 'xyz' });
});

test('tools are sent as function schemas, omitted when there are none, with room for a full reply', async () => {
  const inputs: Array<Record<string, unknown>> = [];
  const infer = workersAiInference({ run: async (_model, input) => { inputs.push(input); return { response: 'hi' }; } }, 'm');
  assert.deepEqual(await infer([{ role: 'user', content: 'hello' }], []), { kind: 'answer', text: 'hi' });
  assert.deepEqual(inputs[0], { messages: [{ role: 'user', content: 'hello' }], max_tokens: 1024 });
  await infer([{ role: 'user', content: 'hello' }], [{ name: 'read', description: 'Read', parameters: {} }]);
  assert.deepEqual(inputs[1]?.tools, [{ type: 'function', function: { name: 'read', description: 'Read', parameters: {} } }]);
});
