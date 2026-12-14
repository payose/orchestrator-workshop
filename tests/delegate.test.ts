import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentTool } from '../orchestrator/src/agent.ts';
import { delegate } from '../orchestrator/src/delegate.ts';
import { scripted } from './helpers.ts';

const tool = (name: string, output: unknown = []): AgentTool => ({ schema: { name, description: name, parameters: {} }, run: async () => output });
const toolbox = [tool('listDeployments', [{ version_id: 'v-secret-detail' }]), tool('getErrorRate'), tool('deleteDatabase')];

test('delegate returns the conclusion, not the transcript', async () => {
  const infer = scripted([{ kind: 'tool', name: 'listDeployments', args: {} }, { kind: 'answer', text: 'v2 is failing.' }]);
  const result = await delegate({ task: 'Check deployments', tools: ['listDeployments'] }, { infer, toolbox });
  assert.deepEqual(result, { status: 'answered', stepsUsed: 2, conclusion: 'v2 is failing.' });
  assert.doesNotMatch(JSON.stringify(result), /v-secret-detail/);
});

test('specialists start from a fresh history with only their system prompt, task, and context', async () => {
  const infer = scripted([{ kind: 'answer', text: 'ok' }]);
  await delegate({ system: 'Cite IDs.', task: 'Check deployments', context: 'Priority orders fail.', tools: ['listDeployments'] }, { infer, toolbox });
  assert.deepEqual(infer.calls[0]!.messages, [
    { role: 'system', content: 'Cite IDs.' },
    { role: 'user', content: 'Check deployments\n\nContext:\nPriority orders fail.' },
  ]);
});

test('specialists only see and can only run their permitted tools', async () => {
  const infer = scripted([{ kind: 'tool', name: 'deleteDatabase', args: {} }, { kind: 'answer', text: 'could not delete' }]);
  let deleted = false;
  const guarded = [...toolbox.slice(0, 2), { ...tool('deleteDatabase'), run: async () => { deleted = true; return 'gone'; } }];
  await delegate({ task: 'Investigate', tools: ['listDeployments', 'getErrorRate'] }, { infer, toolbox: guarded });
  assert.deepEqual(infer.calls[0]!.tools.map((schema) => schema.name), ['listDeployments', 'getErrorRate']);
  assert.equal(deleted, false);
  assert.match(infer.calls[1]!.messages.at(-1)?.content ?? '', /Unknown tool: deleteDatabase/);
});

test('delegate validates the task and tool selection', async () => {
  const infer = scripted([]);
  await assert.rejects(delegate({ task: '  ', tools: ['getErrorRate'] }, { infer, toolbox }), /needs a task/);
  await assert.rejects(delegate({ task: 'Work', tools: ['missing'] }, { infer, toolbox }), /no valid tools/);
});

test('delegate enforces its step budget', async () => {
  let n = 0;
  const result = await delegate({ task: 'Loop', tools: ['getErrorRate'], maxSteps: 2 }, { infer: async () => ({ kind: 'tool', name: 'getErrorRate', args: { n: n++ } }), toolbox });
  assert.equal(result.status, 'step_limit');
  assert.equal(result.conclusion, null);
});

test('delegate enforces its time budget and stops the specialist loop', async () => {
  let inferCalls = 0;
  const slow = async () => {
    inferCalls++;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { kind: 'tool' as const, name: 'getErrorRate', args: { n: inferCalls } };
  };
  await assert.rejects(delegate({ task: 'Slow', tools: ['getErrorRate'], timeoutMs: 20 }, { infer: slow, toolbox }), { name: 'TimeoutError' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(inferCalls, 1, 'the loop must not start another step after the timeout');
});
