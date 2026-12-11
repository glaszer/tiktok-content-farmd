-- A unique D1 idempotency key arbitrates concurrent uploads. Each attempt
-- writes to a distinct R2 object, so a losing request can safely clean up.
ALTER TABLE media_assets ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS media_assets_idempotency_key_idx
  ON media_assets(idempotency_key)
  WHERE idempotency_key IS NOT NULL;
