// The subset of Cloudflare's D1Database that this project uses.
// The quote API's D1 binding and the orchestrator's D1 REST client (orchestrator/src/cloudflare.ts)
// satisfy it in live mode; db/local.ts satisfies it in local mode and tests.

export type SqlValue = string | number | null;

export interface SqlStatement {
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface SqlDatabase {
  prepare(query: string): { bind(...params: SqlValue[]): SqlStatement };
}
