// Stage 3. investigate(): fork specialists concurrently, then merge their findings.
// Nothing here checks whether the findings are true; that is stage 4 (verify.ts).

import type { AgentTool, Infer, ToolResultEvent } from './agent.ts';
import { delegate, type DelegateResult, type DelegateTask } from './delegate.ts';

export interface Specialist extends DelegateTask {
  key: string;
}

export type FindingStatus = 'succeeded' | 'failed' | 'timed_out';
export type InvestigationStatus = 'succeeded' | 'partial' | 'failed';

export interface Finding {
  key: string;
  status: FindingStatus;
  stepsUsed: number | null;
  conclusion: string | null;
  error: string | null;
}

export interface Investigation {
  status: InvestigationStatus; // did the specialists finish?
  findings: Finding[];
  merged: string[]; // every finding, one line each, labelled with its specialist
  elapsedMs: number;
}

export type OrchestratorEvent =
  | { type: 'started'; key: string; tools: string[] }
  | { type: 'tool'; key: string; result: ToolResultEvent }
  | { type: 'finished'; key: string; finding: Finding };

export interface InvestigateOptions {
  infer: Infer;
  toolbox: AgentTool[];
  objective: string;
  specialists: Specialist[];
  system?: string;
  onEvent?: (event: OrchestratorEvent) => void;
}

function toFinding(key: string, result: DelegateResult): Finding {
  const { status, stepsUsed, conclusion } = result;
  if (status === 'answered') return { key, status: 'succeeded', stepsUsed, conclusion, error: null };
  return { key, status: 'failed', stepsUsed, conclusion: null, error: `Specialist stopped: ${status}` };
}

function toFailure(key: string, reason: unknown): Finding {
  const { name, message } = (reason ?? {}) as { name?: string; message?: string };
  return { key, status: name === 'TimeoutError' ? 'timed_out' : 'failed', stepsUsed: null, conclusion: null, error: message ?? String(reason) };
}

/** Merge: one report from many specialists. Failures stay visible instead of disappearing. */
export function merge(findings: Finding[]): Pick<Investigation, 'status' | 'merged'> {
  const merged = findings.flatMap(({ key, conclusion, status, error }) =>
    conclusion ? conclusion.split('\n').map((line) => `[${key}] ${line}`) : [`[${key}] ${status}: ${error}`],
  );
  const succeeded = findings.filter((finding) => finding.status === 'succeeded').length;
  const status = succeeded === findings.length ? 'succeeded' : succeeded ? 'partial' : 'failed';
  return { status, merged };
}

export async function investigate(options: InvestigateOptions): Promise<Investigation> {
  const { infer, toolbox, objective, specialists, system, onEvent } = options;
  const startedAt = Date.now();

  // Fork: every specialist starts at once. Each failure is caught and becomes a
  // finding, so one failed or timed-out specialist never discards the others.
  const findings = await Promise.all(
    specialists.map(async (specialist) => {
      const { key } = specialist;
      onEvent?.({ type: 'started', key, tools: specialist.tools });
      const finding = await delegate(
        { ...specialist, system: specialist.system ?? system, context: specialist.context ?? objective },
        { infer, toolbox, onToolResult: (result) => onEvent?.({ type: 'tool', key, result }) },
      ).then((result) => toFinding(key, result), (reason) => toFailure(key, reason));
      onEvent?.({ type: 'finished', key, finding });
      return finding;
    }),
  );

  return { ...merge(findings), findings, elapsedMs: Date.now() - startedAt };
}
