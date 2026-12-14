-- The evidence. The quote API writes it; the orchestrator only reads it.
-- The same schema runs on D1 (live mode) and in-memory SQLite (local mode).
--
-- The two tables share nothing but time. A request does not record which
-- deployment served it, so telemetry alone cannot name a cause and the
-- deployment history alone cannot show a failure. Each deployment takes 100%
-- of traffic from its deployed_at until the next one.

CREATE TABLE IF NOT EXISTS deployments (
  version_id TEXT PRIMARY KEY,           -- Cloudflare Worker version ID
  release TEXT NOT NULL,                 -- human label, e.g. v1
  deployed_at TEXT NOT NULL              -- ISO 8601, UTC
);

CREATE TABLE IF NOT EXISTS quote_events (
  id TEXT PRIMARY KEY,                   -- request ID, returned in x-request-id
  time TEXT NOT NULL,                    -- ISO 8601, UTC
  order_type TEXT NOT NULL CHECK (order_type IN ('standard', 'priority')),
  quantity INTEGER NOT NULL,
  http_status INTEGER NOT NULL,
  error TEXT
);

CREATE INDEX IF NOT EXISTS quote_events_by_time ON quote_events (time);
