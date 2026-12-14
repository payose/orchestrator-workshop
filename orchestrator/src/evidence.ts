// Read-only evidence queries over the tables the quote API writes.
// Used by the specialists' tools, the verifier, and rollback planning.
//
// Telemetry queries see request outcomes and times, never deployments.
// The deployment query sees versions and times, never request outcomes.

import type { SqlDatabase, SqlValue } from '../../db/types.ts';

export interface QuoteEvent {
  id: string;
  time: string;
  order_type: 'standard' | 'priority';
  quantity: number;
  http_status: number;
  error: string | null;
}

export interface Deployment {
  version_id: string;
  release: string;
  deployed_at: string;
}

export interface ErrorRate {
  total: number;
  http5xx: number;
  errorRate: number | null;
}

export interface FailureWindow {
  byOrderType: Array<{ orderType: string; requests: number; http5xx: number }>;
  failingOrderTypes: string[];
  lastSuccess: string | null; // last success of a failing order type before the first failure
  firstFailure: string | null; // first HTTP 5xx
}

export async function queryQuoteEvents(
  db: SqlDatabase,
  filter: { orderType?: string; httpStatus?: number; limit?: number } = {},
): Promise<QuoteEvent[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (filter.orderType) { where.push('order_type = ?'); params.push(filter.orderType); }
  if (filter.httpStatus !== undefined) { where.push('http_status = ?'); params.push(filter.httpStatus); }
  params.push(Math.min(Math.max(Math.floor(filter.limit ?? 20), 1), 100));
  const { results } = await db
    .prepare(`SELECT * FROM quote_events${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY time DESC LIMIT ?`)
    .bind(...params)
    .all<QuoteEvent>();
  return results;
}

/** Requests and HTTP 5xx, overall or within [from, to). */
export async function getErrorRate(db: SqlDatabase, window: { from?: string; to?: string } = {}): Promise<ErrorRate> {
  const { results } = await db
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(http_status >= 500), 0) AS http5xx FROM quote_events WHERE time >= ? AND time < ?')
    .bind(window.from ?? '', window.to ?? '￿')
    .all<{ total: number; http5xx: number }>();
  const { total, http5xx } = results[0] ?? { total: 0, http5xx: 0 };
  return { total, http5xx, errorRate: total ? http5xx / total : null };
}

/** The failure pattern: which order types fail, and the window in which failures began. */
export async function getFailureWindow(db: SqlDatabase): Promise<FailureWindow> {
  const { results } = await db
    .prepare(
      `SELECT order_type AS orderType, COUNT(*) AS requests, COALESCE(SUM(http_status >= 500), 0) AS http5xx,
              MIN(CASE WHEN http_status >= 500 THEN time END) AS firstFailure
       FROM quote_events GROUP BY order_type ORDER BY order_type`,
    )
    .bind()
    .all<{ orderType: string; requests: number; http5xx: number; firstFailure: string | null }>();
  const failing = results.filter((row) => row.http5xx > 0);
  const firstFailure = failing.map((row) => row.firstFailure!).sort()[0] ?? null;
  let lastSuccess: string | null = null;
  if (firstFailure) {
    const { results: [row] } = await db
      .prepare(`SELECT MAX(time) AS time FROM quote_events WHERE http_status < 500 AND time < ? AND order_type IN (${failing.map(() => '?').join(', ')})`)
      .bind(firstFailure, ...failing.map((row) => row.orderType))
      .all<{ time: string | null }>();
    lastSuccess = row?.time ?? null;
  }
  return {
    byOrderType: results.map(({ orderType, requests, http5xx }) => ({ orderType, requests, http5xx })),
    failingOrderTypes: failing.map((row) => row.orderType),
    lastSuccess,
    firstFailure,
  };
}

/** Deployments from oldest to newest. */
export async function listDeployments(db: SqlDatabase): Promise<Deployment[]> {
  const { results } = await db.prepare('SELECT version_id, release, deployed_at FROM deployments ORDER BY deployed_at ASC').bind().all<Deployment>();
  return results;
}

export async function findQuoteEvent(db: SqlDatabase, id: string): Promise<QuoteEvent | null> {
  const { results } = await db.prepare('SELECT * FROM quote_events WHERE id = ?').bind(id).all<QuoteEvent>();
  return results[0] ?? null;
}

export async function findDeployment(db: SqlDatabase, versionId: string): Promise<Deployment | null> {
  const { results } = await db.prepare('SELECT version_id, release, deployed_at FROM deployments WHERE version_id = ?').bind(versionId).all<Deployment>();
  return results[0] ?? null;
}
