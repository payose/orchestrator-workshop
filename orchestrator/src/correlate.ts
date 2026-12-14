// Stage 3. correlate(): combine what the specialists found, by time.
//
// Telemetry reports when failures began: after the last success of the failing
// order types and at or before the first failure. The deployment specialist
// reports when each version was deployed. Neither knows the other's half.
// A deployment inside that window is the suspect, and that is all this says:
// the timing fits. It is a correlation, not proof that the deployment caused
// the failures.
//
// correlate() reads only the specialists' conclusions, never the evidence
// itself; stage 4 checks those conclusions against the evidence.

import type { Finding } from './orchestrate.ts';

export interface DeploymentClaim {
  versionId: string;
  release: string;
  deployedAt: string;
}

export interface Correlation {
  lastSuccess: string | null;
  firstFailure: string | null;
  deployments: DeploymentClaim[]; // as reported, oldest first
  suspect: DeploymentClaim | null;
  previous: DeploymentClaim | null; // the deployment before the suspect
  summary: string[];
}

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const TIME = /\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?z?/i;

/** Models sometimes emit typographic hyphens inside IDs and timestamps. */
export function dehyphen(text: string): string {
  return text.replace(/[‐‑−﹘﹣－]/g, '-');
}

/** A timestamp as canonical ISO 8601 UTC, or null if it is not one. */
export function toIso(text: string): string | null {
  let value = text.toUpperCase().replace(' ', 'T');
  if (!value.endsWith('Z')) value += 'Z';
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** "First failure: <time>" / "Last success: <time | none>". undefined: not stated. */
export function readTime(text: string, label: string): string | null | undefined {
  const match = dehyphen(text).match(new RegExp(`${label}\\W{0,6}(none|${TIME.source})`, 'i'));
  if (!match?.[1]) return undefined;
  return match[1].toLowerCase() === 'none' ? null : toIso(match[1]);
}

/** Lines of the form "<version_id> <release> <deployed_at>". */
export function readDeployments(text: string): DeploymentClaim[] {
  const line = new RegExp(`(${UUID.source})\\W+(\\S+)\\W+(${TIME.source})`, 'gi');
  const claims: DeploymentClaim[] = [];
  for (const [, versionId, release, time] of dehyphen(text).matchAll(line)) {
    const deployedAt = toIso(time!);
    if (deployedAt) claims.push({ versionId: versionId!.toLowerCase(), release: release!, deployedAt });
  }
  return claims;
}

const at = (iso: string) => Date.parse(iso);

export function correlate(findings: Finding[]): Correlation {
  const text = findings.map((finding) => finding.conclusion ?? '').join('\n');
  const firstFailure = readTime(text, 'first failure') ?? null;
  const lastSuccess = readTime(text, 'last success') ?? null;
  const deployments = readDeployments(text).sort((a, b) => at(a.deployedAt) - at(b.deployedAt));
  const result = { lastSuccess, firstFailure, deployments, suspect: null, previous: null };

  if (!firstFailure) return { ...result, summary: ['No suspect: no specialist reported when failures began.'] };
  if (!deployments.length) return { ...result, summary: ['No suspect: no specialist reported the deployment history.'] };

  const inWindow = deployments.filter(({ deployedAt }) => at(deployedAt) <= at(firstFailure) && (!lastSuccess || at(deployedAt) > at(lastSuccess)));
  if (inWindow.length !== 1) {
    const found = inWindow.length ? `${inWindow.length} deployments (${inWindow.map((d) => d.release).join(', ')}) fall` : 'no deployment falls';
    return { ...result, summary: [`No suspect: ${found} between the last success and the first failure.`] };
  }

  const suspect = inWindow[0]!;
  const previous = deployments[deployments.indexOf(suspect) - 1] ?? null;
  return {
    ...result,
    suspect,
    previous,
    summary: [
      `Suspected deployment: ${suspect.release} (${suspect.versionId}), the only one between the last success and the first failure.`,
      `This is a correlation in time, not proof that ${suspect.release} caused the failures.`,
    ],
  };
}
