import { createLocalDatabase } from '../db/local.ts';
import type { SqlDatabase } from '../db/types.ts';
import type { ChatMessage, Infer, InferResult, ToolSchema } from '../orchestrator/src/agent.ts';
import { scriptedModel, seedFixtures } from '../orchestrator/src/fixtures.ts';
import quoteApi, { type Env } from '../quote-api/src/index.ts';

/** A model that replays a fixed script and records what it was shown. */
export function scripted(script: InferResult[]): Infer & { calls: Array<{ messages: ChatMessage[]; tools: ToolSchema[] }> } {
  const calls: Array<{ messages: ChatMessage[]; tools: ToolSchema[] }> = [];
  let index = 0;
  const infer = async (messages: ChatMessage[], tools: ToolSchema[]) => {
    calls.push({ messages: structuredClone(messages), tools });
    return script[index++] ?? script.at(-1)!;
  };
  return Object.assign(infer, { calls });
}

export async function seeded(): Promise<SqlDatabase> {
  const db = createLocalDatabase();
  await seedFixtures(db);
  return db;
}

/** Quote API environment for one release, as if deployed with that version. */
export function quoteEnv(db: SqlDatabase, release: 'v1' | 'v2', versionId: string, timestamp: string): Env {
  return { DB: db, RELEASE: release, PRIORITY_BUG: release === 'v2' ? 'true' : 'false', CF_VERSION_METADATA: { id: versionId, timestamp } };
}

export function quote(env: Env, orderType: string, quantity = 1): Promise<Response> {
  return quoteApi.fetch(new Request('https://quote.test/quote', { method: 'POST', body: JSON.stringify({ orderType, quantity }) }), env);
}

/**
 * The Cloudflare REST API without the network: D1 queries run against `db`,
 * Workers AI runs the scripted model and answers in the Workers AI wire format.
 */
export function fakeCloudflare(db: SqlDatabase, apiToken = 'token') {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const model = scriptedModel();
  const ok = (result: unknown) => Response.json({ success: true, errors: [], result });
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace('/client/v4/accounts/acct', '');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ path, body });
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${apiToken}`) {
      return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 });
    }
    if (path.startsWith('/d1/database/')) {
      const { results } = await db.prepare(body.sql as string).bind(...(body.params as [])).all();
      return ok([{ results, success: true }]);
    }
    if (path.startsWith('/ai/run/')) {
      // Wire-format tool results carry role, name, and content: all the scripted model reads.
      const messages = body.messages as ChatMessage[];
      const tools = ((body.tools ?? []) as Array<{ function: ToolSchema }>).map((tool) => tool.function);
      const decision = await model(messages, tools);
      return ok(decision.kind === 'answer' ? { response: decision.text } : { tool_calls: [{ name: decision.name, arguments: decision.args }] });
    }
    return Response.json({ success: false, errors: [{ code: 7003, message: 'No route' }] }, { status: 404 });
  };
  return { fetch: fetchImpl as typeof fetch, requests };
}
