// Quote API: the service the orchestrator investigates.
//
// POST /quote { orderType: 'standard' | 'priority', quantity: number }
//
// Release v2 is deployed with PRIORITY_BUG=true, which drops the priority
// shipping rule, so every priority quote fails with HTTP 500.
//
// Two separate records go to D1. Each request outcome goes to quote_events,
// with no release or version. Each Worker version goes to deployments, once.
// Only time links the two.

import type { SqlDatabase } from '../../db/types.ts';

export interface Env {
  DB: SqlDatabase;
  RELEASE: string;
  PRIORITY_BUG?: string;
  CF_VERSION_METADATA: { id: string; timestamp: string };
}

type OrderType = 'standard' | 'priority';

const UNIT_PRICE = 12;
const SHIPPING: Record<OrderType, number> = { standard: 5, priority: 15 };

function shippingRules(env: Env): Partial<Record<OrderType, number>> {
  if (env.PRIORITY_BUG !== 'true') return SHIPPING;
  const { priority: _dropped, ...rest } = SHIPPING; // the v2 regression
  return rest;
}

function priceQuote(orderType: OrderType, quantity: number, env: Env) {
  const shipping = shippingRules(env)[orderType];
  if (shipping === undefined) throw new Error(`missing shipping rule for ${orderType}`);
  const subtotal = quantity * UNIT_PRICE;
  return { subtotal, shipping, total: subtotal + shipping };
}

async function parseOrder(request: Request): Promise<{ orderType: OrderType; quantity: number } | null> {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null) return null;
  const { orderType, quantity } = body as Record<string, unknown>;
  if (orderType !== 'standard' && orderType !== 'priority') return null;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) return null;
  return { orderType, quantity };
}

// Record this Worker version in the deployment history. Idempotent per version.
async function recordDeployment(env: Env): Promise<void> {
  const { id, timestamp } = env.CF_VERSION_METADATA;
  await env.DB.prepare('INSERT OR IGNORE INTO deployments (version_id, release, deployed_at) VALUES (?, ?, ?)')
    .bind(id, env.RELEASE, new Date(timestamp).toISOString())
    .run();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/health') {
      return Response.json({ status: 'ok', release: env.RELEASE, versionId: env.CF_VERSION_METADATA.id });
    }
    if (request.method !== 'POST' || pathname !== '/quote') {
      return Response.json({ error: 'Use POST /quote' }, { status: 404 });
    }

    const order = await parseOrder(request);
    if (!order) {
      return Response.json({ error: 'Expected { orderType: "standard" | "priority", quantity: 1-100 }' }, { status: 400 });
    }

    await recordDeployment(env);
    const requestId = crypto.randomUUID();
    let status = 200;
    let body: Record<string, unknown>;
    let error: string | null = null;
    try {
      body = { requestId, release: env.RELEASE, ...order, ...priceQuote(order.orderType, order.quantity, env) };
    } catch (failure) {
      status = 500;
      error = failure instanceof Error ? failure.message : String(failure);
      body = { requestId, release: env.RELEASE, error };
    }

    await env.DB.prepare('INSERT INTO quote_events (id, time, order_type, quantity, http_status, error) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(requestId, new Date().toISOString(), order.orderType, order.quantity, status, error)
      .run();

    return Response.json(body, { status, headers: { 'x-request-id': requestId } });
  },
};
