// The incident every stage investigates, and the instructions the agents get.
// Agents are asked for a fixed output format so that stage 4 can check their claims.

import type { SqlDatabase } from '../../db/types.ts';
import type { Infer } from './agent.ts';
import { correlate, type Correlation } from './correlate.ts';
import { investigate, type Investigation, type OrchestratorEvent, type Specialist } from './orchestrate.ts';
import { buildEvidenceTools } from './tools.ts';

export const OBJECTIVE = 'Incident: priority quote requests are failing with HTTP 500 while standard quotes still succeed.';

export const SYSTEM_PROMPT = [
  'You are investigating a production incident.',
  'Use only the tools you are given. Every claim must come from tool output: copy IDs exactly and never invent data.',
  'When you have enough evidence, stop calling tools and reply with your finding in the requested format.',
].join(' ');

const TELEMETRY_FORMAT = [
  'Total requests: <n>',
  'HTTP 5xx: <n>',
  'Error rate: <percent>%',
  'Failing order types: <the order types with HTTP 5xx>',
  'Last success: <lastSuccess, or none>',
  'First failure: <firstFailure>',
  'then one line per failing request returned by queryQuoteEvents: <id> <order_type> <http_status>',
];
const DEPLOYMENT_FORMAT = 'one line per deployment, oldest first: <version_id> <release> <deployed_at>';

/** Stage 2: one agent, every tool, the whole investigation. */
export const INVESTIGATION = [
  OBJECTIVE,
  'Measure the error rate, describe the failure pattern and when failures began, and list the deployments.',
  'Finish with exactly these lines:',
  ...TELEMETRY_FORMAT,
  `and ${DEPLOYMENT_FORMAT}`,
].join('\n');

/**
 * Stages 3-5: the same work split between two specialists who each see half
 * of the evidence. Telemetry cannot see deployments; the deployment specialist
 * cannot see traffic. Neither can name a likely cause on its own.
 */
export const SPECIALISTS: Specialist[] = [
  {
    key: 'telemetry',
    task: [
      'Telemetry specialist: describe the failure pattern in quote API traffic: the error rate, which order types fail,',
      'and when failures began. You cannot see deployments, so do not speculate about causes.',
      'Finish with exactly these lines:',
      ...TELEMETRY_FORMAT,
    ].join('\n'),
    tools: ['getErrorRate', 'getFailureWindow', 'queryQuoteEvents'],
    maxSteps: 6,
    timeoutMs: 90_000,
  },
  {
    key: 'deployment',
    task: [
      'Deployment specialist: list the quote API deployments and when each was deployed.',
      'You cannot see traffic or errors, so do not speculate about which deployment is at fault.',
      `Finish with ${DEPLOYMENT_FORMAT}`,
    ].join('\n'),
    tools: ['listDeployments'],
    maxSteps: 4,
    timeoutMs: 90_000,
  },
];

export interface IncidentInvestigation extends Investigation {
  correlation: Correlation;
}

/** Stages 3-5: fork the specialists over the evidence tools, merge their findings, and correlate them by time. */
export async function investigateIncident(runtime: { infer: Infer; db: SqlDatabase; onEvent?: (event: OrchestratorEvent) => void }): Promise<IncidentInvestigation> {
  const investigation = await investigate({
    infer: runtime.infer,
    toolbox: buildEvidenceTools(runtime.db),
    objective: OBJECTIVE,
    specialists: SPECIALISTS,
    system: SYSTEM_PROMPT,
    onEvent: runtime.onEvent,
  });
  return { ...investigation, correlation: correlate(investigation.findings) };
}
