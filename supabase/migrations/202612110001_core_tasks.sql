-- Core task registry and durable queue for TikTok Content Farm.
-- Apply only to the dedicated Supabase project after reviewing this migration.

create extension if not exists pgmq;

create table if not exists public.task_runs (
  id uuid primary key default gen_random_uuid(),
  task_type text not null check (length(task_type) between 2 and 80),
  niche text check (niche is null or niche in ('girls', 'animals')),
  idempotency_key text not null unique check (length(idempotency_key) between 8 and 200),
  status text not null default 'queued'
    check (status in ('queued', 'leased', 'running', 'succeeded', 'failed', 'cancelled')),
  priority integer not null default 100,
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  attempt_count smallint not null default 0 check (attempt_count >= 0),
  max_attempts smallint not null default 2 check (max_attempts between 1 and 10),
  available_at timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  estimated_cost_usd numeric(12, 6) check (estimated_cost_usd is null or estimated_cost_usd >= 0),
  actual_cost_usd numeric(12, 6) check (actual_cost_usd is null or actual_cost_usd >= 0),
  error_code text,
  error_message text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);

create index if not exists task_runs_ready_idx
  on public.task_runs (priority asc, available_at asc, created_at asc)
  where status = 'queued';

create index if not exists task_runs_expired_lease_idx
  on public.task_runs (lease_expires_at)
  where status in ('leased', 'running');

create index if not exists task_runs_niche_created_idx
  on public.task_runs (niche, created_at desc);

create table if not exists public.task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.task_runs(id) on delete cascade,
  event_type text not null check (length(event_type) between 2 and 80),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists task_events_task_created_idx
  on public.task_events (task_id, created_at asc);

create table if not exists public.budget_reservations (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null unique references public.task_runs(id) on delete cascade,
  provider_id text not null,
  idempotency_key text not null unique,
  reserved_amount_usd numeric(12, 6) not null check (reserved_amount_usd > 0),
  actual_amount_usd numeric(12, 6) check (actual_amount_usd is null or actual_amount_usd >= 0),
  status text not null default 'reserved'
    check (status in ('reserved', 'settled', 'released')),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  niche text check (niche is null or niche in ('girls', 'animals')),
  asset_kind text not null check (asset_kind in ('image', 'video', 'audio', 'subtitle', 'thumbnail', 'other')),
  storage_bucket text not null,
  object_key text not null,
  mime_type text not null,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  sha256 text,
  source_provider text,
  source_task_id uuid references public.task_runs(id) on delete set null,
  rights_metadata jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (storage_bucket, object_key)
);

create index if not exists media_assets_niche_created_idx
  on public.media_assets (niche, created_at desc);

create or replace function public.tcf_set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists task_runs_set_updated_at on public.task_runs;
create trigger task_runs_set_updated_at
  before update on public.task_runs
  for each row execute function public.tcf_set_updated_at();

-- The registry row and pgmq message are inserted in the same PostgreSQL transaction.
-- Repeating the same idempotency key returns the existing task without enqueueing twice.
create or replace function public.tcf_enqueue_task(
  p_task_type text,
  p_idempotency_key text,
  p_payload jsonb default '{}'::jsonb,
  p_niche text default null,
  p_priority integer default 100,
  p_max_attempts smallint default 2,
  p_created_by uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_task_id uuid;
begin
  insert into public.task_runs (
    task_type,
    niche,
    idempotency_key,
    priority,
    payload,
    max_attempts,
    created_by
  )
  values (
    p_task_type,
    p_niche,
    p_idempotency_key,
    p_priority,
    coalesce(p_payload, '{}'::jsonb),
    p_max_attempts,
    p_created_by
  )
  on conflict (idempotency_key) do nothing
  returning id into v_task_id;

  if v_task_id is null then
    select id
      into v_task_id
      from public.task_runs
     where idempotency_key = p_idempotency_key;
    return v_task_id;
  end if;

  perform pgmq.send(
    'tcf_tasks',
    jsonb_build_object('task_id', v_task_id)
  );

  insert into public.task_events (task_id, event_type, details)
  values (v_task_id, 'queued', jsonb_build_object('source', 'tcf_enqueue_task'));

  return v_task_id;
end;
$$;

select pgmq.create('tcf_tasks');

-- Internal operational tables are accessed by trusted Edge Functions/workers only.
-- Add narrowly scoped admin read policies later when the dashboard authorization model is defined.
alter table public.task_runs enable row level security;
alter table public.task_events enable row level security;
alter table public.budget_reservations enable row level security;
alter table public.media_assets enable row level security;

revoke all on public.task_runs from anon, authenticated;
revoke all on public.task_events from anon, authenticated;
revoke all on public.budget_reservations from anon, authenticated;
revoke all on public.media_assets from anon, authenticated;

grant all on public.task_runs to service_role;
grant all on public.task_events to service_role;
grant all on public.budget_reservations to service_role;
grant all on public.media_assets to service_role;
grant usage, select on sequence public.task_events_id_seq to service_role;

revoke all on function public.tcf_enqueue_task(text, text, jsonb, text, integer, smallint, uuid)
  from public, anon, authenticated;
grant execute on function public.tcf_enqueue_task(text, text, jsonb, text, integer, smallint, uuid)
  to service_role;

comment on table public.task_runs is 'Durable application task registry; PostgreSQL is the source of truth.';
comment on table public.task_events is 'Append-only lifecycle events for task observability.';
comment on table public.budget_reservations is 'Pre-authorized spend reservations; paid work must reserve budget first.';
comment on table public.media_assets is 'Metadata and object-store references; binary media is never stored in PostgreSQL.';
