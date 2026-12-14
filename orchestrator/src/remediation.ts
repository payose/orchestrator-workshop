// Stage 5. Human-in-the-loop remediation, in three separate steps:
//
//   1. proposeRemediation()  propose a rollback, from verified evidence only
//   2. askApproval()         a human answers "Approve? (y/N)" at the terminal
//   3. executeRemediation()  runs only with an approval; the rollback is simulated
//
// Nothing here changes a real deployment.

import { createInterface } from 'node:readline';
import type { SqlDatabase } from '../../db/types.ts';
import type { Correlation } from './correlate.ts';
import { getErrorRate, listDeployments } from './evidence.ts';
import type { ClaimKind, VerifiedInvestigation } from './verify.ts';

export interface Proposal {
  action: 'rollback';
  target: { release: string; versionId: string };
  reason: string;
  evidence: string[];
}

export type Decision = 'approved' | 'rejected';

/**
 * Step 1. Propose rolling back the suspected deployment only when
 *   (1) the orchestrator's time correlation named a suspect,
 *   (2) every claim that correlation rests on was verified in stage 4, and
 *   (3) the evidence agrees: the suspect is still the current deployment, and
 *       the deployment before it served traffic without errors (each deployment
 *       takes 100% of traffic until the next one).
 */
export async function proposeRemediation(
  db: SqlDatabase,
  investigation: VerifiedInvestigation,
  correlation: Correlation,
): Promise<Proposal | { skipped: string }> {
  const { suspect, previous, lastSuccess, firstFailure } = correlation;
  if (!suspect) return { skipped: correlation.summary.join(' ') };

  const verifiedBy = (kind: ClaimKind, subject: string) =>
    investigation.findings.find(({ verdicts }) => verdicts.some((v) => v.kind === kind && v.subject === subject && v.status === 'verified'))?.key;
  const required: Array<[string, string | undefined]> = [
    ['the first failure time', verifiedBy('timing', 'first failure')],
    ['the last success time', lastSuccess ? verifiedBy('timing', 'last success') : 'n/a'],
    [`when ${suspect.release} was deployed`, verifiedBy('deployment', suspect.versionId)],
    [`when ${previous?.release} was deployed`, previous ? verifiedBy('deployment', previous.versionId) : 'n/a'],
  ];
  const unverified = required.filter(([, key]) => !key).map(([claim]) => claim);
  if (unverified.length) return { skipped: `The correlation rests on claims stage 4 did not verify: ${unverified.join('; ')}.` };
  if (!previous) return { skipped: `There is no deployment before ${suspect.release} to roll back to.` };

  if ((await listDeployments(db)).at(-1)?.version_id !== suspect.versionId) {
    return { skipped: `${suspect.release} is no longer the current deployment.` };
  }
  const before = await getErrorRate(db, { from: previous.deployedAt, to: suspect.deployedAt });
  if (!before.total || before.http5xx) return { skipped: `${previous.release} did not serve traffic without errors, so it is not a safe target.` };
  const after = await getErrorRate(db, { from: suspect.deployedAt });

  const short = (versionId: string) => versionId.slice(0, 8);
  return {
    action: 'rollback',
    target: { release: previous.release, versionId: previous.versionId },
    reason: `${suspect.release} is the only deployment between the last success and the first failure. Suspected from timing, not proven to be the cause.`,
    evidence: [
      `[${required[0]![1]}] verified: failures began after ${lastSuccess ?? 'the start of the data'} and by ${firstFailure}`,
      `[${required[2]![1]}] verified: ${suspect.release} (${short(suspect.versionId)}) deployed ${suspect.deployedAt}`,
      `while ${previous.release} (${short(previous.versionId)}) served: ${before.total} requests, no HTTP 5xx`,
      `since ${suspect.release} was deployed: ${after.http5xx} of ${after.total} requests returned HTTP 5xx`,
    ],
  };
}

/** Only an explicit "y" or "yes" approves. Enter, "n", or anything else rejects. */
export function parseApproval(answer: string): Decision {
  return /^(y|yes)$/i.test(answer.trim()) ? 'approved' : 'rejected';
}

/** Step 2. Ask at the terminal. Closed or empty input (e.g. in CI) rejects. */
export async function askApproval(question = 'Approve? (y/N) '): Promise<Decision> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    prompt.once('close', () => resolve(''));
    prompt.question(question, resolve);
  });
  prompt.close();
  if (!process.stdin.isTTY) console.log(answer); // echo piped input so the transcript reads naturally
  return parseApproval(answer);
}

/** Step 3. Refuses to run without an approval. Simulated: no deployment is changed. */
export function executeRemediation(proposal: Proposal, decision: Decision): string {
  if (decision !== 'approved') throw new Error('Remediation was not approved; refusing to execute.');
  return `Simulated ${proposal.action} to ${proposal.target.release} (${proposal.target.versionId}). No Cloudflare deployment was changed.`;
}
