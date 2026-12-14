// Terminal output shared by the examples. Presentation only: every decision
// is made in orchestrator/src.

import type { ToolResultEvent } from '../orchestrator/src/agent.ts';
import type { Correlation } from '../orchestrator/src/correlate.ts';
import type { Finding, OrchestratorEvent } from '../orchestrator/src/orchestrate.ts';
import type { Proposal } from '../orchestrator/src/remediation.ts';
import type { VerifiedInvestigation } from '../orchestrator/src/verify.ts';

// Print a clean one-line error instead of a stack trace, e.g. when live mode is not configured.
process.on('uncaughtException', (error) => {
  // A network failure surfaces as "fetch failed"; the reason (DNS, TLS, refused...) is in error.cause.
  const cause = error.cause instanceof Error ? ` (${(error.cause as Error & { code?: string }).code ?? error.cause.message})` : '';
  console.error(`\nError: ${error.message}${cause}`);
  process.exit(1);
});

export const indent = (text: string, prefix = '  ') => text.split('\n').map((line) => `${prefix}${line}`).join('\n');

export function printToolResult(result: ToolResultEvent, label = 'agent'): void {
  const outcome = result.ok ? `ok, ${JSON.stringify(result.output).length} bytes` : `error: ${result.error}`;
  console.log(`[${label}] step ${result.step}: ${result.tool}(${JSON.stringify(result.args ?? {})}) -> ${outcome}`);
}

function describe(finding: Finding): string {
  return finding.stepsUsed ? `${finding.status} in ${finding.stepsUsed} steps` : `${finding.status}: ${finding.error}`;
}

export function printEvent(event: OrchestratorEvent): void {
  if (event.type === 'started') console.log(`[${event.key}] started with tools: ${event.tools.join(', ')}`);
  if (event.type === 'tool') printToolResult(event.result, event.key);
  if (event.type === 'finished') console.log(`[${event.key}] ${describe(event.finding)}`);
}

export function printCorrelation(correlation: Correlation): void {
  const { lastSuccess, firstFailure, deployments, suspect, summary } = correlation;
  console.log('\n[correlate] failure window (telemetry) against deployment times (deployment)');
  console.log(`  last success   ${lastSuccess ?? '(none reported)'}`);
  console.log(`  first failure  ${firstFailure ?? '(not reported)'}`);
  for (const { versionId, release, deployedAt } of deployments) {
    console.log(`  ${release.padEnd(14)} ${deployedAt}${versionId === suspect?.versionId ? '  <- deployed inside the window' : ''}`);
  }
  console.log(indent(summary.join('\n')));
}

export function printVerification(verified: VerifiedInvestigation): void {
  for (const finding of verified.findings) {
    console.log(`\n[verify] ${finding.key}: ${finding.verdicts.length} claims checked`);
    for (const verdict of finding.verdicts) console.log(`  ${verdict.status.toUpperCase().padEnd(12)} ${verdict.claim} - ${verdict.detail}`);
  }
  const confidence = verified.confidence === null ? 'n/a' : `${Math.round(verified.confidence * 100)}%`;
  const { known, uncertain, next } = verified.assessment;
  console.log(`\n[verify] investigation ${verified.status}, confidence ${confidence} (${known.length} known, ${uncertain.length} uncertain)`);
  for (const line of [...uncertain, ...next]) console.log(`  - ${line}`);
}

export function printProposal(proposal: Proposal): void {
  console.log('\n[proposal] rollback (simulated)');
  console.log(`  target:   ${proposal.target.release} (${proposal.target.versionId})`);
  console.log(`  reason:   ${proposal.reason}`);
  console.log('  evidence:');
  console.log(indent(proposal.evidence.map((line) => `- ${line}`).join('\n'), '    '));
}
