// Stage 4. Mechanical verification of specialist conclusions against the evidence.
// Specialists are told to cite exact IDs and times; every cited ID, figure, and
// time is looked up, and anything the evidence does not back is flagged.

import type { SqlDatabase } from '../../db/types.ts';
import { dehyphen, readTime, TIME, toIso, UUID } from './correlate.ts';
import { findDeployment, findQuoteEvent, getErrorRate, getFailureWindow, listDeployments, type Deployment, type QuoteEvent } from './evidence.ts';
import type { Finding, Investigation, InvestigationStatus } from './orchestrate.ts';

export type VerdictStatus = 'verified' | 'contradicted' | 'not_found';
export type ClaimKind = 'request' | 'deployment' | 'aggregate' | 'timing';

export interface ClaimVerdict {
  subject: string; // the request ID, version ID, metric, or moment the claim is about
  claim: string;
  kind: ClaimKind;
  status: VerdictStatus;
  detail: string;
}

const TIME_TOLERANCE_MS = 1000; // models sometimes drop the milliseconds

const sameTime = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && Math.abs(Date.parse(a) - Date.parse(b)) < TIME_TOLERANCE_MS);

/** The text that follows an ID, up to the next ID, newline, or 120 characters. */
function textAfter(text: string, id: string): string {
  const start = text.indexOf(id) + id.length;
  const rest = text.slice(start, start + 120);
  const stop = rest.search(new RegExp(`\\n|${UUID.source}`, 'i'));
  return stop === -1 ? rest : rest.slice(0, stop);
}

function firstMatch(text: string, candidates: string[]): string | null {
  let best: { value: string; at: number } | null = null;
  for (const value of candidates) {
    const at = text.search(new RegExp(`\\b${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
    if (at !== -1 && (!best || at < best.at)) best = { value, at };
  }
  return best?.value ?? null;
}

function checkRequest(row: QuoteEvent, claimed: string): ClaimVerdict {
  const subject = row.id;
  const short = subject.slice(0, 8);
  const actual = `${row.order_type}, HTTP ${row.http_status} at ${row.time}`;
  const order = firstMatch(claimed, ['standard', 'priority']);
  if (order && order !== row.order_type) {
    return { subject, claim: `request ${short} is ${order}`, kind: 'request', status: 'contradicted', detail: `Evidence says ${actual}.` };
  }
  const status = claimed.match(/\b([2-5]\d{2})\b/)?.[1];
  if (status && Number(status) !== row.http_status) {
    return { subject, claim: `request ${short} returned ${status}`, kind: 'request', status: 'contradicted', detail: `Evidence says ${actual}.` };
  }
  if (/fail|error/.test(claimed) && row.http_status < 500) {
    return { subject, claim: `request ${short} failed`, kind: 'request', status: 'contradicted', detail: `Evidence says ${actual}.` };
  }
  return { subject, claim: `request ${short} is ${row.order_type} ${row.http_status}`, kind: 'request', status: 'verified', detail: `Evidence row: ${actual}.` };
}

function checkDeployment(row: Deployment, claimed: string, labels: string[]): ClaimVerdict {
  const subject = row.version_id;
  const short = subject.slice(0, 8);
  const detail = `Evidence: release ${row.release}, deployed ${row.deployed_at}.`;
  const label = firstMatch(claimed, labels);
  if (label && label !== row.release.toLowerCase()) {
    return { subject, claim: `version ${short} is ${label}`, kind: 'deployment', status: 'contradicted', detail };
  }
  const cited = claimed.match(TIME)?.[0];
  const time = cited === undefined ? null : toIso(cited);
  if (cited !== undefined && !sameTime(time, row.deployed_at)) {
    return { subject, claim: `version ${short} deployed ${time ?? cited}`, kind: 'deployment', status: 'contradicted', detail };
  }
  const when = cited === undefined ? '' : `, deployed ${row.deployed_at}`;
  return { subject, claim: `version ${short} is ${row.release}${when}`, kind: 'deployment', status: 'verified', detail };
}

function numberAfter(text: string, patterns: RegExp[]): { value: number; percent: boolean } | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return { value: Number(match[1]), percent: match[2] === '%' };
  }
  return null;
}

/** Figures, the failing order types, and when failures began. */
async function checkTelemetry(db: SqlDatabase, text: string): Promise<ClaimVerdict[]> {
  const actual = await getErrorRate(db);
  const verdicts: ClaimVerdict[] = [];
  const compare = (kind: ClaimKind, subject: string, claimed: unknown, expected: unknown, matches: boolean) => verdicts.push({
    subject,
    claim: `${subject} = ${claimed}`,
    kind,
    status: matches ? 'verified' : 'contradicted',
    detail: `Evidence: ${expected}.`,
  });

  const total = numberAfter(text, [/total requests\W{0,6}(\d+)/, /(\d+)\s+total requests/]);
  if (total) compare('aggregate', 'total requests', total.value, actual.total, total.value === actual.total);

  const http5xx = numberAfter(text, [/5xx(?:\s+errors|\s+responses)?\W{0,6}(\d+)/, /(\d+)\s+(?:http\s*)?5xx/]);
  if (http5xx) compare('aggregate', 'HTTP 5xx', http5xx.value, actual.http5xx, http5xx.value === actual.http5xx);

  const rate = numberAfter(text, [/error rate\W{0,6}(\d+(?:\.\d+)?)\s*(%)?/, /(\d+(?:\.\d+)?)\s*(%)\s+error rate/]);
  if (rate && actual.errorRate !== null) {
    const fraction = rate.percent || rate.value > 1 ? rate.value / 100 : rate.value;
    compare('aggregate', 'error rate', rate.value, Number(actual.errorRate.toFixed(3)), Math.abs(fraction - actual.errorRate) <= 0.02);
  }

  const window = await getFailureWindow(db);
  const types = text.match(/failing order types?\W{0,6}([^\n]*)/)?.[1];
  if (types !== undefined) {
    const claimed = ['priority', 'standard'].filter((type) => new RegExp(`\\b${type}\\b`).test(types)).join(', ') || 'none';
    const expected = window.failingOrderTypes.join(', ') || 'none';
    compare('aggregate', 'failing order types', claimed, expected, claimed === expected);
  }
  for (const [subject, expected] of [['last success', window.lastSuccess], ['first failure', window.firstFailure]] as const) {
    const claimed = readTime(text, subject);
    if (claimed !== undefined) compare('timing', subject, claimed ?? 'none', expected ?? 'none', sameTime(claimed, expected));
  }
  return verdicts;
}

export async function verifyClaims(db: SqlDatabase, conclusion: string): Promise<ClaimVerdict[]> {
  const text = dehyphen(conclusion).toLowerCase();
  const ids = [...new Set(text.match(new RegExp(UUID.source, 'gi')) ?? [])];
  const labels = (await listDeployments(db)).map((row) => row.release.toLowerCase());
  const verdicts: ClaimVerdict[] = [];
  for (const id of ids) {
    const request = await findQuoteEvent(db, id);
    if (request) { verdicts.push(checkRequest(request, textAfter(text, id))); continue; }
    const deployment = await findDeployment(db, id);
    if (deployment) { verdicts.push(checkDeployment(deployment, textAfter(text, id), labels)); continue; }
    verdicts.push({ subject: id, claim: `${id.slice(0, 8)} exists`, kind: 'request', status: 'not_found', detail: 'No request or deployment has this ID.' });
  }
  // A failing-request line whose ID is not even a request ID, e.g. "12345 priority 500", is invented.
  for (const [, id] of text.matchAll(/^[\s\-*]*([\w-]+)\s+(?:standard|priority)\s+[2-5]\d{2}\b/gm)) {
    if (!UUID.test(id!)) verdicts.push({ subject: id!, claim: `request ${id} exists`, kind: 'request', status: 'not_found', detail: 'Request IDs are UUIDs; no request has this ID.' });
  }
  verdicts.push(...await checkTelemetry(db, text));
  return verdicts;
}

/** Share of checked claims the evidence supports; null when nothing was checkable. */
export function confidenceOf(verdicts: ClaimVerdict[]): number | null {
  if (!verdicts.length) return null;
  return verdicts.filter((verdict) => verdict.status === 'verified').length / verdicts.length;
}

export interface Assessment {
  known: string[];
  uncertain: string[];
  next: string[];
}

/** Verified claims become known facts; everything else is labelled uncertain. */
export function buildAssessment(findings: Array<{ key: string; verdicts: ClaimVerdict[] }>): Assessment {
  const known: string[] = [];
  const uncertain: string[] = [];
  for (const { key, verdicts } of findings) {
    for (const verdict of verdicts) {
      if (verdict.status === 'verified') known.push(`[${key}] ${verdict.claim}`);
      else uncertain.push(`[${key}] ${verdict.claim} (${verdict.status}): ${verdict.detail}`);
    }
  }
  const next: string[] = [];
  if (uncertain.length) next.push(`Treat ${uncertain.length} unsupported claim${uncertain.length === 1 ? '' : 's'} as unknown and re-query the evidence before acting.`);
  if (!known.length && !uncertain.length) next.push('No claims were checkable; inspect the evidence manually.');
  return { known, uncertain, next };
}

export interface VerifiedFinding extends Finding {
  verdicts: ClaimVerdict[];
}

export interface VerifiedInvestigation {
  status: InvestigationStatus; // the worse of "did the specialists finish?" and "does the evidence back them?"
  confidence: number | null;
  findings: VerifiedFinding[];
  assessment: Assessment;
}

const RANK: Record<InvestigationStatus, number> = { failed: 0, partial: 1, succeeded: 2 };

/** Check every finding of a stage-3 investigation and grade the whole investigation. */
export async function verifyInvestigation(db: SqlDatabase, investigation: Investigation): Promise<VerifiedInvestigation> {
  const findings: VerifiedFinding[] = [];
  for (const finding of investigation.findings) {
    findings.push({ ...finding, verdicts: finding.conclusion ? await verifyClaims(db, finding.conclusion) : [] });
  }
  const confidence = confidenceOf(findings.flatMap((finding) => finding.verdicts));
  // A specialist that finished without one checkable claim leaves its part unverified.
  const unchecked = findings.filter((finding) => finding.status === 'succeeded' && !finding.verdicts.length).map((finding) => finding.key);
  const evidence: InvestigationStatus =
    confidence === null || (confidence === 1 && unchecked.length) ? 'partial' : confidence === 1 ? 'succeeded' : confidence >= 0.5 ? 'partial' : 'failed';
  const status = RANK[evidence] < RANK[investigation.status] ? evidence : investigation.status;
  const assessment = buildAssessment(findings);
  if (unchecked.length && confidence !== null) assessment.next.push(`${unchecked.join(', ')} finished without a checkable claim; treat that part of the investigation as unverified.`);
  return { status, confidence, findings, assessment };
}
