// delegate(): hand one bounded task to a specialist agent.
//
// The specialist gets
//   - a fresh history: only its system prompt, task, and context, never the parent's messages;
//   - restricted tools: only the named tools from the parent's toolbox;
//   - a step budget and a wall-clock budget.
// The parent gets back only the conclusion, never the specialist's transcript.

import { runAgent, type AgentStatus, type AgentTool, type Infer, type ToolResultEvent } from './agent.ts';

export interface DelegateTask {
  task: string;
  context?: string;
  system?: string;
  tools: string[];
  maxSteps?: number;
  timeoutMs?: number;
}

export interface DelegateRuntime {
  infer: Infer;
  toolbox: AgentTool[];
  onToolResult?: (event: ToolResultEvent) => void | Promise<void>;
}

export interface DelegateResult {
  status: AgentStatus;
  stepsUsed: number;
  conclusion: string | null;
}

export async function delegate(spec: DelegateTask, runtime: DelegateRuntime): Promise<DelegateResult> {
  if (typeof spec.task !== 'string' || !spec.task.trim()) throw new Error('delegate needs a task');
  const tools = runtime.toolbox.filter((tool) => spec.tools.includes(tool.schema.name));
  if (!tools.length) throw new Error('delegate: no valid tools selected');

  const signal = AbortSignal.timeout(spec.timeoutMs ?? 60_000);
  const report = await Promise.race([
    runAgent({
      system: spec.system,
      objective: spec.task,
      context: spec.context,
      tools,
      maxSteps: spec.maxSteps ?? 6,
      infer: runtime.infer,
      onToolResult: runtime.onToolResult,
      signal, // stops the loop at the next step once the budget is spent
    }),
    new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ]);
  return { status: report.status, stepsUsed: report.stepsUsed, conclusion: report.finalAnswer };
}
