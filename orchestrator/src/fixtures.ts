// Local mode: seeded evidence and a scripted stand-in for the model.
//
// The scripted model follows one deterministic policy at every stage:
//   - no tools offered (stage 1): reply to the prompt;
//   - otherwise call each offered tool once, then report what the tools
//     returned in the format the agents are asked for.
// So the real agent loop, delegation, verifier, and approval flow all run.

import type { SqlDatabase } from '../../db/types.ts';
import type { ChatMessage, Infer, InferResult } from './agent.ts';
import type { Deployment, ErrorRate, FailureWindow, QuoteEvent } from './evidence.ts';

export const HEALTHY_VERSION = '11111111-1111-4111-8111-111111111111';
export const BROKEN_VERSION = '22222222-2222-4222-8222-222222222222';
export const PRIORITY_FAILURE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const PRIORITY_FAILURE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// v1 serves from 08:00, v2 from 09:30. Requests do not record which one served them.
const DEPLOYMENTS = [
  [HEALTHY_VERSION, 'v1', '2026-11-04T08:00:00.000Z'],
  [BROKEN_VERSION, 'v2', '2026-11-04T09:30:00.000Z'],
] as const;

// id, time, order_type, quantity, http_status, error
const QUOTE_EVENTS = [
  ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '2026-11-04T09:00:00.000Z', 'standard', 1, 200, null],
  ['ffffffff-ffff-4fff-8fff-ffffffffffff', '2026-11-04T09:01:00.000Z', 'priority', 2, 200, null],
  ['12121212-1212-4121-8121-121212121212', '2026-11-04T09:02:00.000Z', 'standard', 2, 200, null],
  [PRIORITY_FAILURE_A, '2026-11-04T10:00:00.000Z', 'priority', 2, 500, 'missing shipping rule for priority'],
  [PRIORITY_FAILURE_B, '2026-11-04T10:01:00.000Z', 'priority', 1, 500, 'missing shipping rule for priority'],
  ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', '2026-11-04T10:02:00.000Z', 'standard', 3, 200, null],
  ['dddddddd-dddd-4ddd-8ddd-dddddddddddd', '2026-11-04T10:03:00.000Z', 'standard', 1, 200, null],
] as const;

export async function seedFixtures(db: SqlDatabase): Promise<void> {
  for (const row of DEPLOYMENTS) {
    await db.prepare('INSERT INTO deployments (version_id, release, deployed_at) VALUES (?, ?, ?)').bind(...row).run();
  }
  for (const row of QUOTE_EVENTS) {
    await db.prepare('INSERT INTO quote_events (id, time, order_type, quantity, http_status, error) VALUES (?, ?, ?, ?, ?, ?)').bind(...row).run();
  }
}

/**
 * healthy             every agent reports accurately
 * specialist-failure  inference fails for any agent given listDeployments (the deployment specialist)
 * hallucination       the first failing request is mislabelled as a standard order
 */
export const SCENARIOS = ['healthy', 'specialist-failure', 'hallucination'] as const;
export type Scenario = (typeof SCENARIOS)[number];

const TOOL_ARGS: Record<string, unknown> = { queryQuoteEvents: { httpStatus: 500 } };

/** Tool outputs the agent has observed so far, by tool name. */
function observations(messages: ChatMessage[]): Map<string, unknown> {
  const seen = new Map<string, unknown>();
  for (const message of messages) {
    if (message.role !== 'tool' || !message.name) continue;
    const result = JSON.parse(message.content) as { ok: boolean; output?: unknown };
    if (result.ok) seen.set(message.name, result.output);
  }
  return seen;
}

function report(seen: Map<string, unknown>, scenario: Scenario): string {
  const lines: string[] = [];
  const rate = seen.get('getErrorRate') as ErrorRate | undefined;
  if (rate) lines.push(`Total requests: ${rate.total}`, `HTTP 5xx: ${rate.http5xx}`, `Error rate: ${((rate.errorRate ?? 0) * 100).toFixed(1)}%`);
  const window = seen.get('getFailureWindow') as FailureWindow | undefined;
  if (window) {
    lines.push(
      `Failing order types: ${window.failingOrderTypes.join(', ') || 'none'}`,
      `Last success: ${window.lastSuccess ?? 'none'}`,
      `First failure: ${window.firstFailure ?? 'none'}`,
    );
  }
  const failures = (seen.get('queryQuoteEvents') ?? []) as QuoteEvent[];
  for (const [index, event] of failures.entries()) {
    const orderType = scenario === 'hallucination' && index === 0 ? 'standard' : event.order_type;
    lines.push(`${event.id} ${orderType} ${event.http_status}`);
  }
  const deployments = (seen.get('listDeployments') ?? []) as Deployment[];
  for (const deployment of deployments) lines.push(`${deployment.version_id} ${deployment.release} ${deployment.deployed_at}`);
  return lines.join('\n') || 'The tools returned no evidence.';
}

export function scriptedModel(scenario: Scenario = 'healthy'): Infer {
  return async (messages, tools): Promise<InferResult> => {
    if (!tools.length) {
      const prompt = messages.findLast((message) => message.role === 'user')?.content ?? '';
      return { kind: 'answer', text: `(scripted reply) You asked: "${prompt}". Add --live to ask a real model.` };
    }
    if (scenario === 'specialist-failure' && tools.some((tool) => tool.name === 'listDeployments')) {
      throw new Error('Inference failed: model overloaded (scripted failure)');
    }
    const seen = observations(messages);
    const next = tools.find((tool) => !seen.has(tool.name));
    if (next) return { kind: 'tool', name: next.name, args: TOOL_ARGS[next.name] ?? {} };
    return { kind: 'answer', text: report(seen, scenario) };
  };
}
