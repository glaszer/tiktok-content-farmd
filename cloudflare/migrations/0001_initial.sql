-- TikTok Content Farm — Cloudflare D1 schema.
-- SQLite-compatible. Apply with Wrangler only to the dedicated D1 database.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL CHECK (length(task_type) BETWEEN 2 AND 80),
  niche TEXT CHECK (niche IS NULL OR niche IN ('girls', 'animals')),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'running', 'succeeded', 'failed', 'cancelled')),
  priority INTEGER NOT NULL DEFAULT 100,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 10),
  available_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS task_runs_ready_idx
  ON task_runs(priority ASC, available_at ASC, created_at ASC)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS task_runs_expired_lease_idx
  ON task_runs(lease_expires_at)
  WHERE status IN ('leased', 'running');

CREATE INDEX IF NOT EXISTS task_runs_niche_created_idx
  ON task_runs(niche, created_at DESC);

CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 2 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS task_events_task_created_idx
  ON task_events(task_id, created_at ASC);

-- Transactional outbox: D1 task insert + outbox insert happen in one db.batch().
-- The dispatcher may enqueue a duplicate message after a crash; consumers must be idempotent.
CREATE TABLE IF NOT EXISTS task_outbox (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'dispatched', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TEXT NOT NULL,
  dispatched_at TEXT,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS task_outbox_pending_idx
  ON task_outbox(created_at ASC)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  niche TEXT CHECK (niche IS NULL OR niche IN ('girls', 'animals')),
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('image', 'video', 'audio', 'subtitle', 'thumbnail', 'other')),
  bucket TEXT NOT NULL,
  object_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes >= 0),
  sha256 TEXT,
  source_provider TEXT,
  source_task_id TEXT REFERENCES task_runs(id) ON DELETE SET NULL,
  rights_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(bucket, object_key)
);

CREATE INDEX IF NOT EXISTS media_assets_niche_created_idx
  ON media_assets(niche, created_at DESC);

CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY,
  niche TEXT NOT NULL CHECK (niche IN ('girls', 'animals')),
  title TEXT NOT NULL,
  concept_json TEXT NOT NULL,
  score REAL CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'approved', 'queued', 'used', 'rejected')),
  source_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ideas_queue_idx
  ON ideas(niche, status, score DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS scripts (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  script_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'rendered', 'rejected')),
  created_at TEXT NOT NULL,
  UNIQUE(idea_id, version)
);

CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  script_id TEXT REFERENCES scripts(id) ON DELETE SET NULL,
  niche TEXT NOT NULL CHECK (niche IN ('girls', 'animals')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'rendering', 'quality_review', 'ready', 'approved', 'rejected', 'published')),
  object_key TEXT,
  duration_seconds REAL,
  width INTEGER,
  height INTEGER,
  fps REAL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS publication_jobs (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'uploading', 'publish_unknown', 'published', 'failed')),
  platform_post_id TEXT,
  caption TEXT,
  scheduled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, video_id)
);

CREATE INDEX IF NOT EXISTS publication_jobs_due_idx
  ON publication_jobs(status, scheduled_at);

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES publication_jobs(id) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  shares INTEGER,
  raw_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(publication_id, captured_at)
);
