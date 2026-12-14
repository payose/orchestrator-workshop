// The toolbox the orchestrator can grant to specialists. Every tool is read-only.
// The telemetry tools return request outcomes and times, never a release or
// version. listDeployments returns versions and times, never request outcomes.

import type { SqlDatabase } from '../../db/types.ts';
import type { AgentTool } from './agent.ts';
import { getErrorRate, getFailureWindow, listDeployments, queryQuoteEvents } from './evidence.ts';

function objectArgs(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

/** Models often send numbers as strings ("500"); accept those, reject anything else. */
function optionalNumber(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || Number.isNaN(number)) throw new Error(`${name} must be a number`);
  return number;
}

export function buildEvidenceTools(db: SqlDatabase): AgentTool[] {
  return [
    {
      schema: {
        name: 'getErrorRate',
        description: 'Count all quote requests and the share that returned HTTP 5xx.',
        parameters: { type: 'object', properties: {} },
      },
      run: () => getErrorRate(db),
    },
    {
      schema: {
        name: 'getFailureWindow',
        description:
          'Describe the failure pattern: requests and HTTP 5xx per order type, the first HTTP 5xx (firstFailure), ' +
          'and the last success of a failing order type before it (lastSuccess).',
        parameters: { type: 'object', properties: {} },
      },
      run: () => getFailureWindow(db),
    },
    {
      schema: {
        name: 'queryQuoteEvents',
        description: 'List recent quote requests, newest first. Optionally filter by order type or HTTP status.',
        parameters: {
          type: 'object',
          properties: {
            orderType: { type: 'string', enum: ['standard', 'priority'] },
            httpStatus: { type: 'number', description: 'e.g. 500' },
            limit: { type: 'number', description: '1-100, default 20' },
          },
        },
      },
      run: async (args) => {
        const { orderType, httpStatus, limit } = objectArgs(args);
        if (orderType !== undefined && orderType !== 'standard' && orderType !== 'priority') throw new Error('orderType must be standard or priority');
        return queryQuoteEvents(db, { orderType, httpStatus: optionalNumber(httpStatus, 'httpStatus'), limit: optionalNumber(limit, 'limit') });
      },
    },
    {
      schema: {
        name: 'listDeployments',
        description: 'List quote API deployments from oldest to newest: version ID, release, and when it was deployed.',
        parameters: { type: 'object', properties: {} },
      },
      run: () => listDeployments(db),
    },
  ];
}
