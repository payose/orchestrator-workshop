// The agent loop. Inference proposes either an answer or a tool call; the
// runtime executes only tools it was given and feeds the observation back.
// Inference is injected, so the same loop runs on Workers AI or a scripted model.

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCall?: ToolCall; // assistant: the call the model requested
  toolCallId?: string; // tool: which call this observation answers
  name?: string; // tool: which tool produced it
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentTool {
  schema: ToolSchema;
  run: (args: unknown) => Promise<unknown>;
}

export type InferResult =
  | { kind: 'answer'; text: string }
  | { kind: 'tool'; name: string; args: unknown; id?: string };

export type Infer = (messages: ChatMessage[], tools: ToolSchema[]) => Promise<InferResult>;

export type AgentStatus = 'answered' | 'step_limit' | 'repeated_tool_call';

export interface AgentReport {
  status: AgentStatus;
  stepsUsed: number;
  finalAnswer: string | null;
  messages: ChatMessage[];
}

export interface ToolResultEvent {
  step: number;
  tool: string;
  args: unknown;
  ok: boolean;
  output?: unknown;
  error?: string;
}

export interface RunAgentOptions {
  system?: string;
  objective: string;
  context?: string;
  tools: AgentTool[];
  infer: Infer;
  maxSteps?: number;
  signal?: AbortSignal;
  onToolResult?: (event: ToolResultEvent) => void | Promise<void>;
}

export async function runAgent(options: RunAgentOptions): Promise<AgentReport> {
  const { system, objective, context, tools, infer, signal } = options;
  const maxSteps = options.maxSteps ?? 8;
  const byName = new Map(tools.map((tool) => [tool.schema.name, tool]));
  const schemas = tools.map((tool) => tool.schema);
  const messages: ChatMessage[] = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: context ? `${objective}\n\nContext:\n${context}` : objective });
  let lastCall: string | null = null;
  let repeats = 0;

  for (let step = 1; step <= maxSteps; step++) {
    signal?.throwIfAborted();
    const decision = await infer(messages, schemas);
    if (decision.kind === 'answer') {
      messages.push({ role: 'assistant', content: decision.text });
      return { status: 'answered', stepsUsed: step, finalAnswer: decision.text, messages };
    }

    // Some models repeat a call they already have the result of. Point that out
    // once; a model that repeats it again is stuck, so stop instead of burning steps.
    const call = `${decision.name}:${JSON.stringify(decision.args ?? null)}`;
    repeats = call === lastCall ? repeats + 1 : 0;
    lastCall = call;
    if (repeats > 1) return { status: 'repeated_tool_call', stepsUsed: step, finalAnswer: null, messages };
    const toolCall = { id: decision.id ?? `call_${step}`, name: decision.name, args: decision.args };
    messages.push({ role: 'assistant', content: '', toolCall });
    const observe = (result: object) =>
      messages.push({ role: 'tool', toolCallId: toolCall.id, name: toolCall.name, content: JSON.stringify(result) });
    if (repeats) {
      observe({ ok: false, error: `You already called ${decision.name} with these arguments; its result is above. Do not call it again: reply with your finding in the requested format.` });
      continue;
    }

    const tool = byName.get(decision.name);
    if (!tool) {
      observe({ ok: false, error: `Unknown tool: ${decision.name}. Available: ${[...byName.keys()].join(', ')}` });
      continue;
    }

    try {
      const output = await tool.run(decision.args);
      observe({ ok: true, output });
      await options.onToolResult?.({ step, tool: decision.name, args: decision.args, ok: true, output });
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : String(failure);
      observe({ ok: false, error });
      await options.onToolResult?.({ step, tool: decision.name, args: decision.args, ok: false, error });
    }
  }

  return { status: 'step_limit', stepsUsed: maxSteps, finalAnswer: null, messages };
}
