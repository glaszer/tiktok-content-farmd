-- Durable, concurrency-safe Workers AI project budget and reservation ledger.
-- The daily key is UTC because Workers AI free allocation resets at 00:00 UTC.

CREATE TABLE IF NOT EXISTS ai_daily_budgets (
  budget_date TEXT PRIMARY KEY CHECK (length(budget_date) = 10),
  used_neurons INTEGER NOT NULL DEFAULT 0 CHECK (used_neurons >= 0),
  reserved_neurons INTEGER NOT NULL DEFAULT 0 CHECK (reserved_neurons >= 0),
  daily_limit_neurons INTEGER NOT NULL CHECK (daily_limit_neurons BETWEEN 0 AND 2500),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_generation_reservations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  budget_date TEXT NOT NULL REFERENCES ai_daily_budgets(budget_date),
  neuron_amount INTEGER NOT NULL CHECK (neuron_amount BETWEEN 1 AND 2500),
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'unknown', 'consumed', 'released')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finalized_at TEXT
);

CREATE INDEX IF NOT EXISTS ai_generation_reservations_date_status_idx
  ON ai_generation_reservations(budget_date, status, created_at);
