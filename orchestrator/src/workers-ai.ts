// Workers AI inference adapter: translate the agent loop's messages and tool
// schemas into a Workers AI request, and normalize the reply.

import type { ChatMessage, Infer, InferResult, ToolSchema } from './agent.ts';

export interface WorkersAi {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/** OpenAI-style chat messages: tool calls and their results are linked by ID. */
export function toAiMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map(({ role, content, toolCall, toolCallId, name }) => {
    if (toolCall) {
      const { id, name: fn, args } = toolCall;
      return { role, content, tool_calls: [{ id, type: 'function', function: { name: fn, arguments: JSON.stringify(args ?? {}) } }] };
    }
    if (role === 'tool') return { role, content, tool_call_id: toolCallId, name };
    return { role, content };
  });
}

// Workers AI's default reply length is short enough to cut a finding off mid-line.
const MAX_TOKENS = 1024;

export function workersAiInference(ai: WorkersAi, model: string): Infer {
  return async (messages: ChatMessage[], tools: ToolSchema[]) => {
    const input: Record<string, unknown> = { messages: toAiMessages(messages), max_tokens: MAX_TOKENS };
    if (tools.length) input.tools = tools.map((schema) => ({ type: 'function', function: schema }));
    return parseAiReply(await ai.run(model, input));
  };
}

interface RawToolCall { id?: unknown; name?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } }
interface RawReply {
  response?: unknown;
  tool_calls?: RawToolCall[];
  choices?: Array<{ message?: { content?: unknown; tool_calls?: RawToolCall[] } }>;
}

// Some models return arguments as a (possibly double-encoded) JSON string.
function parseArgs(raw: unknown): unknown {
  let value = raw;
  for (let attempt = 0; attempt < 3 && typeof value === 'string'; attempt++) {
    try { value = JSON.parse(value); } catch { break; }
  }
  return value ?? {};
}

/** Accepts both Workers AI reply shapes: { response, tool_calls } and OpenAI-style { choices }. */
export function parseAiReply(raw: unknown): InferResult {
  const reply = (raw ?? {}) as RawReply;
  const message = reply.choices?.[0]?.message;
  const call = (message?.tool_calls ?? reply.tool_calls ?? [])[0];
  const name = call?.function?.name ?? call?.name;
  if (typeof name === 'string') {
    const args = parseArgs(call?.function?.arguments ?? call?.arguments);
    return typeof call?.id === 'string' && call.id ? { kind: 'tool', name, args, id: call.id } : { kind: 'tool', name, args };
  }
  const content = message?.content ?? reply.response;
  return { kind: 'answer', text: typeof content === 'string' ? content : '(the model returned no text)' };
}
