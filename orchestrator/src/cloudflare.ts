// Live mode: Workers AI and D1 over the Cloudflare REST API, behind the same
// interfaces local mode implements (WorkersAi and SqlDatabase).

import type { SqlDatabase, SqlValue } from '../../db/types.ts';
import type { WorkersAi } from './workers-ai.ts';

export interface CloudflareAccount {
  accountId: string;
  apiToken: string;
  fetch?: typeof fetch; // injectable for tests
}

interface ApiResponse<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

async function post<T>(account: CloudflareAccount, path: string, body: unknown): Promise<T> {
  const response = await (account.fetch ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${account.accountId}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${account.apiToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as ApiResponse<T>;
  if (!response.ok || !payload.success) {
    const detail = payload.errors?.map((error) => `${error.message} (${error.code})`).join('; ') || 'no details';
    throw new Error(`Cloudflare API returned HTTP ${response.status} for ${path}: ${detail}`);
  }
  return payload.result as T;
}

/** POST /accounts/:id/ai/run/:model */
export function workersAiRest(account: CloudflareAccount): WorkersAi {
  return { run: (model, input) => post(account, `/ai/run/${model}`, input) };
}

/** POST /accounts/:id/d1/database/:db/query */
export function d1Rest(account: CloudflareAccount, databaseId: string): SqlDatabase {
  const query = <T>(sql: string, params: SqlValue[]) =>
    post<Array<{ results?: T[] }>>(account, `/d1/database/${databaseId}/query`, { sql, params });
  return {
    prepare: (sql) => ({
      bind: (...params) => ({
        all: async <T>() => ({ results: (await query<T>(sql, params))[0]?.results ?? [] }),
        run: () => query(sql, params),
      }),
    }),
  };
}
