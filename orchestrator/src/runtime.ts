// Where the model and the evidence come from. Every example runs the same
// orchestrator code in one of two explicit modes:
//
//   local (default)  scripted model + seeded in-memory SQLite. Deterministic, no network.
//   --live           Workers AI + D1, over the Cloudflare REST API.
//
// Live mode fails fast when it is not configured and never falls back to fixtures.

import { parseArgs } from 'node:util';
import { createLocalDatabase } from '../../db/local.ts';
import type { SqlDatabase } from '../../db/types.ts';
import type { Infer } from './agent.ts';
import { d1Rest, workersAiRest, type CloudflareAccount } from './cloudflare.ts';
import { SCENARIOS, scriptedModel, seedFixtures, type Scenario } from './fixtures.ts';
import { workersAiInference } from './workers-ai.ts';

export const DEFAULT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export interface Options {
  live: boolean;
  scenario: Scenario;
  positionals: string[];
}

export function parseOptions(argv = process.argv.slice(2)): Options {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { live: { type: 'boolean', default: false }, scenario: { type: 'string', default: 'healthy' } },
  });
  const scenario = values.scenario as Scenario;
  if (!SCENARIOS.includes(scenario)) throw new Error(`--scenario must be one of: ${SCENARIOS.join(', ')}`);
  if (values.live && scenario !== 'healthy') throw new Error('--scenario only applies to local mode');
  return { live: values.live, scenario, positionals };
}

type Env = Record<string, string | undefined>;

function required(env: Env, names: string[]): string[] {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Live mode needs ${missing.join(', ')}. See README.md, "Live mode".`);
  // A pasted value can pick up invisible characters (escape codes, backspaces), which fetch rejects as "fetch failed".
  const garbled = names.filter((name) => /[^\x21-\x7e]/.test(env[name]!.trim()));
  if (garbled.length) throw new Error(`${garbled.join(', ')} contains invisible or non-ASCII characters; set it again.`);
  return names.map((name) => env[name]!.trim());
}

function account(env: Env, fetchImpl?: typeof fetch): CloudflareAccount {
  const [accountId, apiToken] = required(env, ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
  return { accountId: accountId!, apiToken: apiToken!, fetch: fetchImpl };
}

/** Stage 1: the model. */
export function connectModel(options: Options, env: Env = process.env, fetchImpl?: typeof fetch): Infer {
  if (!options.live) {
    console.log(`[local] model: scripted (scenario ${options.scenario})`);
    return scriptedModel(options.scenario);
  }
  const model = env.WORKERS_AI_MODEL || DEFAULT_MODEL;
  const infer = workersAiInference(workersAiRest(account(env, fetchImpl)), model);
  console.log(`[live] model: Workers AI ${model}`);
  return infer;
}

/** Stage 2 onward: the evidence the agents' tools read. */
export async function connectEvidence(options: Options, env: Env = process.env, fetchImpl?: typeof fetch): Promise<SqlDatabase> {
  if (!options.live) {
    const db = createLocalDatabase();
    await seedFixtures(db);
    console.log('[local] evidence: seeded in-memory SQLite');
    return db;
  }
  const [databaseId] = required(env, ['D1_DATABASE_ID']);
  console.log(`[live] evidence: D1 database ${databaseId}`);
  return d1Rest(account(env, fetchImpl), databaseId!);
}

/** Parse the command line and connect both. Used by examples 02-05. */
export async function connect(argv = process.argv.slice(2)): Promise<{ options: Options; infer: Infer; db: SqlDatabase }> {
  const options = parseOptions(argv);
  const infer = connectModel(options);
  const db = await connectEvidence(options);
  console.log();
  return { options, infer, db };
}
